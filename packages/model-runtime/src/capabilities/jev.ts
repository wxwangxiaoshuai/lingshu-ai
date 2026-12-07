import { z } from 'zod';
import { AppError, type TenantContext } from '@lingshu/shared';
import type {
  ChatMessage,
  JevChoiceRequest,
  JevChoiceResult,
  JevNoulRequest,
  JevNoulResult,
  JevScoreRequest,
  JevScoreResult,
  ProtocolExecutor,
} from '../types.js';
import {
  calibrateFromLogprobs,
  capUncalibratedConfidence,
} from '../domain/jev-calibrator.js';
import { parseStructuredWithRepair } from '../domain/json-repair.js';
import { addTokenUsage, type NormalizedTokenUsage } from '../domain/token-normalizer.js';
import { executeSyncWithGovernance, type PipelineDeps } from '../core/runtime-pipeline.js';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * 构造 Jev 轻量决策引擎（jev.choice / jev.noul / jev.score）：
 * 优先走 logprobs 单字符校准概率（calibrated: true），不支持时自动降级为结构化输出并封顶置信度 <= 8000 bps（calibrated: false）。
 */
export function createJevCapability(deps: PipelineDeps, executor: ProtocolExecutor) {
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
      },
      guardMode: req.guardMode,
      signal: req.signal,
      executeAttempt: async (candidate, attemptSignal) => {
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
                  reason: `基于首 Token logprobs 概率校准（命中 ${calibrated.winnerKey}）`,
                },
                usage: out.usage,
                outputChars: out.text.length,
                responseSummary: JSON.stringify(calibrated),
                jevCalibrated: true,
              };
            }
          }
        }

        // 2. 降级路径：结构化自评 + 置信度封顶 <= 8000 bps + calibrated: false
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

        const out = await executor.generateText({
          provider: candidate.provider,
          providerModelId: candidate.providerModelId,
          messages: degradedMessages,
          params: candidate.mergedParams,
          signal: attemptSignal,
        });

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
          // 尝试直接匹配文本中的字母或 key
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
            degradedReason: supportsLogprobs
              ? '上游响应未返回有效 topLogprobs，已降级并封顶置信度'
              : '目标模型不支持 logprobs 能力，已降级为结构化自评并封顶置信度',
            reason,
          },
          usage: totalUsage,
          outputChars: firstAttemptChars + out.text.length,
          responseSummary: out.text,
          jevCalibrated: false,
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
      signal: req.signal,
    });
    return {
      passed: res.winnerKey === 'YES',
      confidenceBps: res.confidenceBps,
      calibrated: res.calibrated,
      ...(res.degradedReason ? { degradedReason: res.degradedReason } : {}),
      reason: res.reason,
      meta: res.meta,
    };
  }

  async function score(ctx: TenantContext, req: JevScoreRequest): Promise<JevScoreResult> {
    const res = await choice<'S1' | 'S2' | 'S3' | 'S4' | 'S5'>(ctx, {
      target: req.target,
      idempotencyKey: req.idempotencyKey,
      prompt: req.prompt,
      systemPrompt: req.systemPrompt ?? '请按 1~5 分制客观评分（S1 最差 0%，S3 中等 50%，S5 极佳 100%）。',
      options: [
        { key: 'S1', label: '1分（极差 / 0%）' },
        { key: 'S2', label: '2分（较差 / 25%）' },
        { key: 'S3', label: '3分（一般 / 50%）' },
        { key: 'S4', label: '4分（良好 / 75%）' },
        { key: 'S5', label: '5分（极佳 / 100%）' },
      ],
      guardMode: req.guardMode,
      signal: req.signal,
    });

    // 以概率加权期望计算连续万分比得分（0..10000）
    const weights: Record<'S1' | 'S2' | 'S3' | 'S4' | 'S5', number> = {
      S1: 0,
      S2: 2_500,
      S3: 5_000,
      S4: 7_500,
      S5: 10_000,
    };
    const expectedBps = Math.round(
      (res.probabilities.S1 * weights.S1 +
        res.probabilities.S2 * weights.S2 +
        res.probabilities.S3 * weights.S3 +
        res.probabilities.S4 * weights.S4 +
        res.probabilities.S5 * weights.S5) /
        10_000,
    );

    return {
      scoreBps: Math.max(0, Math.min(10_000, expectedBps)),
      confidenceBps: res.confidenceBps,
      calibrated: res.calibrated,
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
