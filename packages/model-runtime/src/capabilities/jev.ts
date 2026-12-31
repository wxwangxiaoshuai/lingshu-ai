import { z } from 'zod';
import {
  AppError,
  type JevEngineTier,
  type JevModelConfig,
  type MeteringUsageInput,
  type TenantContext,
} from '@lingshu/shared';
import type {
  ChatMessage,
  JevChoiceOption,
  JevChoiceRequest,
  JevChoiceResult,
  JevNoulRequest,
  JevNoulResult,
  JevScoreRequest,
  JevScoreResult,
  ProtocolExecutor,
} from '../types.js';
import { createHttpJevDriver, type JevProtocolDriver } from '../protocols/jev-driver.js';
import { StructuredOutputRepairError } from '../domain/error-classifier.js';
import {
  calibrateFromLogprobs,
  calibrateFromRawScores,
  capUncalibratedConfidence,
} from '../domain/jev-calibrator.js';
import { parseStructuredWithRepair } from '../domain/json-repair.js';
import { addTokenUsage, type NormalizedTokenUsage } from '../domain/token-normalizer.js';
import { RUNTIME_HARD_CAPS } from '../domain/param-merger.js';
import { executeSyncWithGovernance, type PipelineDeps } from '../core/runtime-pipeline.js';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const DEFAULT_SCORE_CRITERIA: readonly JevChoiceOption[] = [
  { key: 'S1', label: '1分（极差 / 0%）' },
  { key: 'S2', label: '2分（较差 / 25%）' },
  { key: 'S3', label: '3分（一般 / 50%）' },
  { key: 'S4', label: '4分（良好 / 75%）' },
  { key: 'S5', label: '5分（极佳 / 100%）' },
];

/**
 * 构造 Jev 轻量决策引擎（jev.choice / jev.noul / jev.score）：
 * - 命中 jev 专用小模型：调用 vLLM /v1/score 或 Jina /v1/classify 驱动（engineTier: dedicated_model, calibrated: true）；
 * - 命中 llm 兜底大模型：强制关闭深度思考，优先 logprobs 单字符校准（llm_logprobs, calibrated: true），不支持时节点内降级结构化自评并封顶置信度 <= 8000 bps（llm_structured_fallback, calibrated: false）。
 */
export function createJevCapability(
  deps: PipelineDeps,
  executor: ProtocolExecutor,
  jevDriver: JevProtocolDriver = createHttpJevDriver(),
) {
  async function choice<K extends string>(
    ctx: TenantContext,
    req: JevChoiceRequest<K>,
  ): Promise<JevChoiceResult<K>> {
    if (req.options.length < 2 || req.options.length > 26) {
      throw AppError.validation({ options: ['Jev choice 选项数量必须在 2 ~ 26 之间'] });
    }

    const labelToLetter = new Map<string, string>();
    const optionLines = req.options.map((opt, idx) => {
      const letter = LETTERS[idx]!;
      labelToLetter.set(opt.key, letter);
      return `${letter}. [${opt.key}] ${opt.label}${opt.description ? ` — ${opt.description}` : ''}`;
    });

    const queryText = req.systemPrompt ? `${req.systemPrompt}\n\n${req.prompt}` : req.prompt;
    const candidateLabels = req.options.map((opt) =>
      opt.description ? `${opt.label}：${opt.description}` : opt.label,
    );

    const systemMsg =
      req.systemPrompt ??
      '你是一个严谨的分类裁决器。请仔细评估选项，只输出唯一最合适选项对应的单个大写字母（如 A、B）。';

    const messages: ChatMessage[] = [
      { role: 'system', content: systemMsg },
      {
        role: 'user',
        content: `${req.prompt}\n\n候选选项：\n${optionLines.join('\n')}\n\n请仅输出单个选项字母：`,
      },
    ];

    const fallbackSchema = z.object({
      winnerKey: z.string(),
      confidenceBps: z.number().min(0).max(10_000),
      reason: z.string().default('结构化降级自评'),
    });

    interface JevChoiceData {
      readonly winnerKey: K;
      readonly confidenceBps: number;
      readonly probabilities: Record<K, number>;
      readonly calibrated: boolean;
      readonly engineTier: JevEngineTier;
      readonly degradedReason?: string;
      readonly reason: string;
    }

    const { data, meta } = await executeSyncWithGovernance<JevChoiceData>(deps, {
      ctx,
      target: req.target,
      idempotencyKey: req.idempotencyKey,
      capabilityFamily: 'jev.choice',
      messages,
      callerOverrides: {
        maxOutputTokens: 256,
        temperature: req.temperature ?? 0,
        // BR-03：兜底大模型强制关闭深度思考，避免破坏首 Token 校准与拉高时延
        enableThinking: false,
      },
      guardMode: req.guardMode,
      agentTrace: req.agentTrace,
      signal: req.signal,
      beforeCandidate: (candidate) => {
        // BR-03：运行时兜底拦截 always_on 深度思考模型
        if (candidate.modelType === 'llm' && candidate.thinkingMode === 'always_on') {
          throw AppError.validation({
            target: ['始终开启深度思考的模型不可用于轻量裁决'],
          });
        }
        // BR-05：专用模型选项数超 maxLabelsPerCall 时顺延不计熔断
        if (candidate.modelType === 'jev') {
          const maxLabels = (candidate.configJson as Partial<JevModelConfig>)?.maxLabelsPerCall ?? 26;
          if (req.options.length > maxLabels) {
            return {
              skip: true,
              status: 'SKIPPED_CAPABILITY_LIMIT',
              reason: `候选选项数（${req.options.length}）超过模型上限（${maxLabels}），已顺延至下一候选`,
            };
          }
        }
        return null;
      },
      resolveBillingUsage: ({ meterMode, candidate, phase, outcome }): MeteringUsageInput => {
        if (meterMode === 'FLAT_UNIT') {
          return { mode: 'FLAT_UNIT', quantity: phase === 'actual' ? (outcome?.flatUnits ?? 1) : 1 };
        }
        if (phase === 'actual' && outcome) {
          return {
            mode: 'LLM_TOKEN',
            inputUncachedTokens: outcome.usage.inputUncachedTokens,
            inputCachedTokens: outcome.usage.inputCachedTokens,
            outputTokens: candidate.modelType === 'jev' ? 0 : outcome.usage.outputTokens,
          };
        }
        const estimatedInput = Math.max(
          1,
          Math.ceil((queryText.length + candidateLabels.reduce((acc, s) => acc + s.length, 0)) / 2),
        );
        return {
          mode: 'LLM_TOKEN',
          inputUncachedTokens: estimatedInput,
          inputCachedTokens: 0,
          outputTokens:
            candidate.modelType === 'jev'
              ? 0
              : Math.max(RUNTIME_HARD_CAPS.minOutputTokensForHoldFloor, candidate.mergedParams.maxOutputTokens),
        };
      },
      executeAttempt: async (candidate, attemptSignal) => {
        // 路径 A：专用轻量裁决小模型（vLLM /score 或 Jina /classify）
        if (candidate.modelType === 'jev') {
          const cfg = candidate.configJson as Partial<JevModelConfig>;
          const out = await jevDriver.scoreCandidates({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            queryText,
            candidateLabels,
            signal: attemptSignal,
          });
          const calibrated = calibrateFromRawScores(
            req.options.map((o) => o.key),
            out.scores,
            {
              normalization: cfg.scoreNormalization ?? 'auto',
              temperatureBps: cfg.calibrationTemperatureBps ?? 10_000,
            },
          );
          return {
            data: {
              winnerKey: calibrated.winnerKey as K,
              confidenceBps: calibrated.confidenceBps,
              probabilities: calibrated.probabilities as Record<K, number>,
              calibrated: true,
              engineTier: 'dedicated_model',
              reason: `基于专用轻量裁决模型概率校准（命中 ${calibrated.winnerKey}）`,
            },
            usage: {
              inputUncachedTokens: out.inputTokens,
              inputCachedTokens: 0,
              outputTokens: 0,
              reasoningTokens: 0,
            },
            flatUnits: 1,
            outputChars: 0,
            responseSummary: JSON.stringify(calibrated),
            jevCalibrated: true,
            jevEngineTier: 'dedicated_model',
          };
        }

        // 路径 B：LLM 兜底模型（节点内两级：logprobs 校准 -> 结构化自评降级）
        const supportsLogprobs = candidate.capabilities.includes('logprobs');
        let firstAttemptUsage: NormalizedTokenUsage | null = null;
        let firstAttemptChars = 0;

        // 1. 优先尝试 logprobs 单 Token 精确校准
        if (supportsLogprobs) {
          const out = await executor.generateText({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            messages,
            params: { ...candidate.mergedParams, maxOutputTokens: 2, temperature: 0 },
            requestLogprobs: true,
            signal: attemptSignal,
          });
          firstAttemptUsage = out.usage;
          firstAttemptChars = out.text.length;

          if (out.topLogprobs && out.topLogprobs.length > 0) {
            const calibrated = calibrateFromLogprobs(labelToLetter, out.topLogprobs, 1.0);
            if (calibrated) {
              return {
                data: {
                  winnerKey: calibrated.winnerKey as K,
                  confidenceBps: calibrated.confidenceBps,
                  probabilities: calibrated.probabilities as Record<K, number>,
                  calibrated: true,
                  engineTier: 'llm_logprobs',
                  reason: `基于首 Token logprobs 概率校准（命中 ${calibrated.winnerKey}）`,
                },
                usage: out.usage,
                outputChars: out.text.length,
                responseSummary: JSON.stringify(calibrated),
                jevCalibrated: true,
                jevEngineTier: 'llm_logprobs',
              };
            }
          }
        }

        // 2. 节点内降级路径：结构化自评 + 置信度封顶 <= 8000 bps + calibrated: false
        const degradedMessages: ChatMessage[] = [
          {
            role: 'system',
            content: `${systemMsg}\n请输出严格 JSON：{"winnerKey":"<选项key>","confidenceBps":0到8000之间的整数,"reason":"简短中文依据"}`,
          },
          {
            role: 'user',
            content: `${req.prompt}\n\n候选选项：\n${optionLines.join('\n')}`,
          },
        ];

        let out;
        try {
          out = await executor.generateText({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            messages: degradedMessages,
            params: candidate.mergedParams,
            signal: attemptSignal,
          });
        } catch (secondErr) {
          if (firstAttemptUsage) {
            throw new StructuredOutputRepairError({
              reason: `Jev 降级自评二次调用异常：${secondErr instanceof Error ? secondErr.message : String(secondErr)}`,
              outputChars: firstAttemptChars,
              accumulatedUsage: firstAttemptUsage,
            });
          }
          throw secondErr;
        }

        const parsed = parseStructuredWithRepair(out.text, fallbackSchema);
        const validKeys = new Set<string>(req.options.map((o) => o.key));
        let winnerKey: K = req.options[0]!.key;
        let confidenceBps = 6000;
        let reason = '模型不支持 logprobs，已降级为结构化自评';

        if (parsed.ok) {
          if (validKeys.has(parsed.data.winnerKey)) {
            winnerKey = parsed.data.winnerKey as K;
          }
          confidenceBps = capUncalibratedConfidence(parsed.data.confidenceBps);
          reason = parsed.data.reason ?? reason;
        } else {
          const upper = out.text.trim().toUpperCase();
          for (const [k, letter] of labelToLetter) {
            if (upper.startsWith(letter) || out.text.includes(k)) {
              winnerKey = k as K;
              break;
            }
          }
          confidenceBps = capUncalibratedConfidence(5500);
        }

        const probabilities = buildDegradedDistribution(req.options.map((o) => o.key), winnerKey, confidenceBps);
        const totalUsage = firstAttemptUsage ? addTokenUsage(firstAttemptUsage, out.usage) : out.usage;
        return {
          data: {
            winnerKey,
            confidenceBps,
            probabilities,
            calibrated: false,
            engineTier: 'llm_structured_fallback',
            degradedReason: supportsLogprobs
              ? '上游响应未返回有效 topLogprobs，已降级并封顶置信度'
              : '目标模型不支持 logprobs 能力，已降级为结构化自评并封顶置信度',
            reason,
          },
          usage: totalUsage,
          outputChars: firstAttemptChars + out.text.length,
          responseSummary: out.text,
          jevCalibrated: false,
          jevEngineTier: 'llm_structured_fallback',
        };
      },
    });

    return { ...data, meta };
  }

  async function noul(ctx: TenantContext, req: JevNoulRequest): Promise<JevNoulResult> {
    const res = await choice<'YES' | 'NO'>(ctx, {
      target: req.target,
      idempotencyKey: req.idempotencyKey,
      prompt: req.prompt,
      systemPrompt: req.systemPrompt ?? '请对以下判断给出明确的 YES 或 NO 结论。',
      options: [
        { key: 'YES', label: '是 / 通过' },
        { key: 'NO', label: '否 / 不通过' },
      ],
      guardMode: req.guardMode,
      agentTrace: req.agentTrace,
      signal: req.signal,
    });
    return {
      passed: res.winnerKey === 'YES',
      confidenceBps: res.confidenceBps,
      calibrated: res.calibrated,
      engineTier: res.engineTier,
      ...(res.degradedReason ? { degradedReason: res.degradedReason } : {}),
      reason: res.reason,
      meta: res.meta,
    };
  }

  async function score(ctx: TenantContext, req: JevScoreRequest): Promise<JevScoreResult> {
    const criteria = req.criteria && req.criteria.length > 0 ? req.criteria : DEFAULT_SCORE_CRITERIA;
    if (criteria.length < 2 || criteria.length > 26) {
      throw AppError.validation({ criteria: ['Jev score 评分标尺数量必须在 2 ~ 26 之间'] });
    }

    const res = await choice<string>(ctx, {
      target: req.target,
      idempotencyKey: req.idempotencyKey,
      prompt: req.prompt,
      systemPrompt: req.systemPrompt ?? '请按有序评分标尺客观评分，选择最符合的档位。',
      options: criteria,
      guardMode: req.guardMode,
      agentTrace: req.agentTrace,
      signal: req.signal,
    });

    // 以有序档位线性权重（0 .. 10000）计算概率加权期望连续得分
    const denom = criteria.length - 1;
    let weightedSum = 0;
    criteria.forEach((item, idx) => {
      const weightBps = Math.round((idx / denom) * 10_000);
      const probBps = res.probabilities[item.key] ?? 0;
      weightedSum += probBps * weightBps;
    });
    const expectedBps = Math.round(weightedSum / 10_000);

    return {
      scoreBps: Math.max(0, Math.min(10_000, expectedBps)),
      confidenceBps: res.confidenceBps,
      calibrated: res.calibrated,
      engineTier: res.engineTier,
      ...(res.degradedReason ? { degradedReason: res.degradedReason } : {}),
      reason: res.reason,
      meta: res.meta,
    };
  }

  return { choice, noul, score };
}

function buildDegradedDistribution<K extends string>(
  keys: readonly K[],
  winnerKey: K,
  winnerBps: number,
): Record<K, number> {
  const out = {} as Record<K, number>;
  const others = keys.filter((k) => k !== winnerKey);
  const rem = Math.max(0, 10_000 - winnerBps);
  const each = others.length > 0 ? Math.floor(rem / others.length) : 0;
  let assigned = winnerBps;
  out[winnerKey] = winnerBps;
  others.forEach((k, idx) => {
    const val = idx === others.length - 1 ? Math.max(0, 10_000 - assigned) : each;
    out[k] = val;
    assigned += val;
  });
  return out;
}
