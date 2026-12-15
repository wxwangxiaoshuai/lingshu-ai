import { describe, expect, it } from 'vitest';
import { evaluateDomainAssetDrifts } from './drift-detector.js';

describe('drift-detector (AC-03 / BR-06 / BR-07)', () => {
  it('上游返回空集合时绝不误报任何模型下线', () => {
    const res = evaluateDomainAssetDrifts({
      modelType: 'llm',
      localAssets: [
        {
          id: 'm1',
          modelKey: 'llm.ds.chat',
          providerModelId: 'deepseek-chat',
          capabilities: ['chat', 'tool_use'],
          contextWindowTokens: 64_000,
          lockedFields: [],
        },
      ],
      upstreamByProviderModelId: new Map(),
    });
    expect(res).toEqual([]);
  });

  it('准确识别 UPSTREAM_MISSING、CAPABILITY_DRIFT 确定性指纹与恢复 NORMAL 清除忽略', () => {
    const res = evaluateDomainAssetDrifts({
      modelType: 'llm',
      localAssets: [
        {
          id: 'm1',
          modelKey: 'llm.ds.old',
          providerModelId: 'deepseek-v2',
          capabilities: ['chat'],
          contextWindowTokens: 32_000,
          lockedFields: [],
        },
        {
          id: 'm2',
          modelKey: 'llm.ds.chat',
          providerModelId: 'deepseek-chat',
          capabilities: ['chat'],
          contextWindowTokens: 64_000,
          lockedFields: ['configJson'],
        },
        {
          id: 'm3',
          modelKey: 'llm.ds.ok',
          providerModelId: 'deepseek-reasoner',
          capabilities: ['chat', 'reasoning'],
          contextWindowTokens: 128_000,
          lockedFields: [],
        },
      ],
      upstreamByProviderModelId: new Map([
        ['deepseek-chat', { capabilities: ['chat', 'tool_use'], contextWindowTokens: 128_000 }],
        ['deepseek-reasoner', { capabilities: ['reasoning', 'chat'], contextWindowTokens: 128_000 }],
      ]),
    });

    expect(res).toHaveLength(3);
    expect(res[0]).toMatchObject({
      assetId: 'm1',
      driftStatus: 'UPSTREAM_MISSING',
      driftFingerprint: 'missing:deepseek-v2',
      shouldClearIgnore: false,
    });
    expect(res[1]).toMatchObject({
      assetId: 'm2',
      driftStatus: 'CAPABILITY_DRIFT',
      shouldClearIgnore: false,
    });
    expect(res[1]?.driftFingerprint).toMatch(/^cap:[0-9a-f]{16}$/);
    expect(res[1]?.diffs.find((d) => d.field === 'contextWindowTokens')?.lockedByManual).toBe(true);
    expect(res[2]).toMatchObject({
      assetId: 'm3',
      driftStatus: 'NORMAL',
      driftFingerprint: null,
      shouldClearIgnore: true,
    });
  });
});
