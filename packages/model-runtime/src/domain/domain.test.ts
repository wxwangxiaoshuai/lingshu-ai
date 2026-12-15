import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_AUTO_TIER_RULES } from '@lingshu/shared';
import { resolveComplexityTier } from './tier-router.js';
import { mergeAndPruneParams, RUNTIME_HARD_CAPS } from './param-merger.js';
import { addTokenUsage, normalizeTokenUsage } from './token-normalizer.js';
import {
  normalizeToolArguments,
  parseStructuredWithRepair,
  tryParsePartialObject,
} from './json-repair.js';
import { calibrateFromLogprobs, calibrateFromRawScores, capUncalibratedConfidence } from './jev-calibrator.js';
import { redactPayload } from './redactor.js';
import { classifyProviderError, StructuredOutputRepairError } from './error-classifier.js';
import { decryptApiKey, encryptApiKey, maskApiKey } from '../security/credential-cipher.js';

describe('packages/model-runtime 纯领域层与安全加密', () => {
  it('tier-router: 2 档智能分级按 显式Hint -> 规则引擎 -> 扩展路由 -> fast 顺序判定', async () => {
    const r1 = await resolveComplexityTier(
      { explicitHint: 'pro', totalInputChars: 10, hasVisionContent: false, toolCount: 0, hasReasoningEffort: false },
      DEFAULT_AUTO_TIER_RULES,
    );
    expect(r1.tier).toBe('pro');
    expect(r1.source).toBe('explicit_hint');

    const r2 = await resolveComplexityTier(
      { totalInputChars: 100, hasVisionContent: true, toolCount: 0, hasReasoningEffort: false },
      DEFAULT_AUTO_TIER_RULES,
    );
    expect(r2.tier).toBe('pro');
    expect(r2.source).toBe('rule_engine');

    const r3 = await resolveComplexityTier(
      { totalInputChars: 5000, hasVisionContent: false, toolCount: 0, hasReasoningEffort: false },
      DEFAULT_AUTO_TIER_RULES,
    );
    expect(r3.tier).toBe('pro');

    const r4 = await resolveComplexityTier(
      { totalInputChars: 100, hasVisionContent: false, toolCount: 1, hasReasoningEffort: false },
      { ...DEFAULT_AUTO_TIER_RULES, enableJevRouter: true },
      { classify: async () => 'pro' },
    );
    expect(r4.tier).toBe('pro');
    expect(r4.source).toBe('custom_router');

    const r5 = await resolveComplexityTier(
      { totalInputChars: 100, hasVisionContent: false, toolCount: 1, hasReasoningEffort: false },
      DEFAULT_AUTO_TIER_RULES,
    );
    expect(r5.tier).toBe('fast');
    expect(r5.source).toBe('rule_engine');
  });

  it('param-merger: 三层合并受硬顶约束并静默裁剪协议/推理模型不兼容参数', () => {

    const reasoningMerged = mergeAndPruneParams({
      protocol: 'openai_chat',
      capabilities: ['chat', 'reasoning'],
      thinkingMode: 'always_on' as const,
      profileDefaults: { maxOutputTokens: 4096, attemptTimeoutMs: 45_000, totalTimeoutMs: 90_000 },
      callerOverrides: { maxOutputTokens: 99_999, timeoutMs: 200_000, temperature: 0.7, topP: 0.9, reasoningEffort: 'high' },
      modelMaxOutputTokens: 16_384,
    });
    expect(reasoningMerged.maxOutputTokens).toBe(16_384);
    expect(reasoningMerged.attemptTimeoutMs).toBe(45_000);
    expect(reasoningMerged.temperature).toBeUndefined();
    expect(reasoningMerged.topP).toBeUndefined();
    expect(reasoningMerged.reasoningEffort).toBe('high');
    expect(reasoningMerged.prunedParams).toEqual(['temperature', 'topP']);

    const anthropicMerged = mergeAndPruneParams({
      protocol: 'anthropic_messages',
      capabilities: ['chat'],
      thinkingMode: 'none' as const,
      profileDefaults: { maxOutputTokens: 4096, attemptTimeoutMs: 30_000, totalTimeoutMs: 60_000 },
      callerOverrides: { temperature: 0.5, topP: 0.8, reasoningEffort: 'medium' },
      modelMaxOutputTokens: RUNTIME_HARD_CAPS.maxOutputTokens,
    });
    expect(anthropicMerged.temperature).toBe(0.5);
    expect(anthropicMerged.topP).toBeUndefined();
    expect(anthropicMerged.reasoningEffort).toBeUndefined();
    expect(anthropicMerged.prunedParams).toEqual(['topP', 'reasoningEffort']);
  });

  it('token-normalizer: 4 大协议四维 Token 归一化无双算且支持累加', () => {
    const openaiUsage = normalizeTokenUsage('openai_chat', {
      promptTokens: 1000,
      cachedInputTokens: 400,
      completionTokens: 500,
      reasoningTokens: 200,
      outputIncludesReasoning: true,
    });
    expect(openaiUsage).toEqual({
      inputUncachedTokens: 600,
      inputCachedTokens: 400,
      cacheWriteTokens: 0,
      outputTokens: 500,
      reasoningTokens: 200,
    });

    const anthropicUsage = normalizeTokenUsage('anthropic_messages', {
      inputTokens: 600,
      cachedInputTokens: 400,
      cacheCreationInputTokens: 300,
      outputTokens: 250,
    });
    expect(anthropicUsage).toEqual({
      inputUncachedTokens: 600,
      inputCachedTokens: 400,
      cacheWriteTokens: 300,
      outputTokens: 250,
      reasoningTokens: 0,
    });

    const sum = addTokenUsage(openaiUsage, anthropicUsage);
    expect(sum.inputUncachedTokens).toBe(1200);
    expect(sum.inputCachedTokens).toBe(800);
    expect(sum.cacheWriteTokens).toBe(300);
    expect(sum.outputTokens).toBe(750);
  });

  it('json-repair: 覆盖 NONE / L1 / L2 修复、流式 partial 与 Tool 参数归一化', () => {
    const schema = z.object({ title: z.string(), score: z.number(), active: z.boolean() });

    const r0 = parseStructuredWithRepair('{"title":"ok","score":95,"active":true}', schema);
    expect(r0.ok && r0.repairLevel).toBe('NONE');

    const r1 = parseStructuredWithRepair('好的，结果如下：\n```json\n{"title":"ok","score":90,"active":false}\n```\n请查收', schema);
    expect(r1.ok && r1.repairLevel).toBe('L1');

    const r2 = parseStructuredWithRepair("{ title: 'ok', score: 88, active: true, }", schema);
    expect(r2.ok && r2.repairLevel).toBe('L2');
    if (r2.ok) expect(r2.data).toEqual({ title: 'ok', score: 88, active: true });

    const partial = tryParsePartialObject<{ title: string; score: number }>('{"title":"流式生成中","score":7');
    expect(partial).toEqual({ title: '流式生成中', score: 7 });

    const toolRes = normalizeToolArguments(
      { title: '文案', score: '42', active: 'true', optionalEmpty: '' },
      z.object({ title: z.string(), score: z.number(), active: z.boolean(), optionalEmpty: z.string().optional() }),
    );
    expect(toolRes.ok).toBe(true);
    if (toolRes.ok) expect(toolRes.data).toEqual({ title: '文案', score: 42, active: true });
  });

  it('jev-calibrator: Logprobs softmax 归一化总和为 10000 bps，无 logprobs 封顶 8000 bps', () => {
    const map = new Map([
      ['incumbent', 'A'],
      ['candidate', 'B'],
      ['tie', 'C'],
    ]);
    const dist = calibrateFromLogprobs(map, [
      { token: 'B', logprob: -0.1 },
      { token: 'A', logprob: -2.0 },
      { token: 'C', logprob: -3.5 },
    ]);
    expect(dist).not.toBeNull();
    expect(dist!.winnerKey).toBe('candidate');
    expect(dist!.calibrated).toBe(true);
    const total = Object.values(dist!.probabilities).reduce((a, b) => a + b, 0);
    expect(total).toBe(10_000);

    expect(capUncalibratedConfidence(9800)).toBe(8000);
    expect(capUncalibratedConfidence(6500)).toBe(6500);

    // 959 calibrateFromRawScores: auto / sigmoid / probability + 温度缩放 + 26 选项基准 <= 5ms
    const probRes = calibrateFromRawScores(['a', 'b', 'c'], [0.15, 0.72, 0.13]);
    expect(probRes.winnerKey).toBe('b');
    expect(probRes.calibrated).toBe(true);
    expect(Object.values(probRes.probabilities).reduce((x, y) => x + y, 0)).toBe(10_000);

    const logitRes = calibrateFromRawScores(['yes', 'no'], [4.2, -1.8]);
    expect(logitRes.winnerKey).toBe('yes');
    expect(logitRes.confidenceBps).toBeGreaterThan(8_000);
    expect(Object.values(logitRes.probabilities).reduce((x, y) => x + y, 0)).toBe(10_000);

    const sharp = calibrateFromRawScores(['a', 'b'], [0.6, 0.4], { normalization: 'probability', temperatureBps: 5_000 });
    const flat = calibrateFromRawScores(['a', 'b'], [0.6, 0.4], { normalization: 'probability', temperatureBps: 20_000 });
    expect(sharp.confidenceBps).toBeGreaterThan(flat.confidenceBps);

    const zeroRes = calibrateFromRawScores(['a', 'b', 'c'], [0, 0, 0], { normalization: 'probability' });
    expect(Object.values(zeroRes.probabilities).reduce((x, y) => x + y, 0)).toBe(10_000);

    const keys26 = Array.from({ length: 26 }, (_, i) => `K${i}`);
    const scores26 = keys26.map((_, i) => (i - 13) * 0.35);
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) {
      const r = calibrateFromRawScores(keys26, scores26, { normalization: 'auto', temperatureBps: 8_000 });
      expect(Object.values(r.probabilities).reduce((x, y) => x + y, 0)).toBe(10_000);
    }
    expect((performance.now() - t0) / 100).toBeLessThan(5);
  });

  it('redactor: 强制清洗 API Key / Bearer / 手机号 / 身份证 / 邮箱 / Base64 图像', () => {
    const sample = JSON.stringify({
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456',
      apiKey: 'sk-1234567890abcdef123456',
      mobile: '请联系 13800138000 或 test.user@example.com，身份证 11010519900101123X',
      img: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk',
    });
    const out = redactPayload(sample);
    expect(out).not.toContain('sk-1234567890');
    expect(out).not.toContain('eyJhbGci');
    expect(out).not.toContain('13800138000');
    expect(out).not.toContain('test.user@example.com');
    expect(out).not.toContain('11010519900101123X');
    expect(out).toContain('[IMAGE_BASE64:png]');
    expect(out).toContain('[REDACTED]');
  });

  it('error-classifier & credential-cipher: 错误分类准确且 AES-256-GCM 往返安全', () => {
    const ac = new AbortController();
    ac.abort();
    const aborted = classifyProviderError(new Error('aborted'), ac.signal);
    expect(aborted.code).toBe('MODEL_ABORTED');
    expect(aborted.retryable).toBe(false);
    expect(aborted.countsAsCircuitFailure).toBe(false);

    const rateErr = classifyProviderError({ statusCode: 429, message: 'Too Many Requests' });
    expect(rateErr.retryable).toBe(true);
    expect(rateErr.countsAsCircuitFailure).toBe(true);

    const l3Err = classifyProviderError(
      new StructuredOutputRepairError({
        reason: 'missing field',
        outputChars: 20,
        accumulatedUsage: { inputUncachedTokens: 10, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 20, reasoningTokens: 0 },
      }),
    );
    expect(l3Err.code).toBe('MODEL_STRUCTURED_OUTPUT_FAILED');
    expect(l3Err.retryable).toBe(false);

    const secret = 'lingshu-test-secret-key-at-least-32-chars!!';
    const plain = 'sk-deepseek-live-9876543210abcdef';
    const cipher = encryptApiKey(plain, secret);
    expect(cipher.startsWith('v1:')).toBe(true);
    expect(decryptApiKey(cipher, secret)).toBe(plain);
    expect(maskApiKey(plain)).toBe('sk-****cdef');
  });
});
