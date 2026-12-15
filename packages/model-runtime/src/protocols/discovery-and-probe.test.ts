import { describe, expect, it, vi } from 'vitest';
import type { ModelProviderId, TraceId, UserId } from '@lingshu/shared';

const recorded: Array<Record<string, unknown>> = [];
vi.mock('../core/runtime-pipeline.js', () => ({
  recordObservationSafely: (_db: unknown, rec: Record<string, unknown>) => {
    recorded.push(rec);
  },
}));

import {
  classifyProbeError,
  evaluateThinkingToggleProbe,
  probeModelCapabilities,
  runBounded,
  buildFixtureWavBase64,
  type ProbeTarget,
} from './capability-probe.js';
import { getOpenCatalog, normalizeOpenCatalogModelId, normalizeOpenCatalogPayload } from './open-catalog.js';
import { discoverUnifiedProviderModels, mergeModelMetadata, parseNativeMetadata } from './unified-discovery.js';
import type { DecryptedProviderAccount, ProtocolExecutor } from '../types.js';

const provider = {
  id: 'mprv_1' as ModelProviderId,
  providerCode: 'qianwen',
  displayName: '千问',
  preset: 'aliyun_bailian' as const,
  protocol: 'openai_chat' as const,
  baseUrl: 'https://x/v1',
  apiKey: 'sk-test-key',
  customHeaders: {},
  defaultTimeoutMs: 60_000,
};

describe('963 L2 开放字典（AC-03）', () => {
  it('归一化模型 ID 并提取多模态能力', () => {
    expect(normalizeOpenCatalogModelId('openai/gpt-4o-2024-08-06')).toBe('gpt-4o');
    const entries = normalizeOpenCatalogPayload({
      v: { models: { 'qwen-omni': { reasoning: true, tool_call: true, modalities: { input: ['text', 'image', 'audio', 'video', 'pdf'] }, limit: { context: 65536, output: 8192 } } } },
    });
    expect(entries['qwen-omni']?.capabilities).toEqual(expect.arrayContaining(['vision', 'audio_in', 'video_in', 'file_in', 'tool_use', 'reasoning']));
    expect(entries['qwen-omni']?.thinkingMode).toBe('toggleable');
  });

  it('主源与镜像均失败时 ≤10s 内静默降级 DEGRADED', async () => {
    const start = Date.now();
    const res = await getOpenCatalog(null, {
      primaryUrl: 'https://primary.invalid',
      mirrorUrl: 'https://mirror.invalid',
      fetchImpl: (async () => new Response('x', { status: 503 })) as typeof fetch,
    });
    expect(res.state).toBe('DEGRADED');
    expect(res.snapshot).toBeNull();
    expect(Date.now() - start).toBeLessThan(10_000);
  });

  it('主源失败自动试镜像并写缓存', async () => {
    const store = new Map<string, string>();
    const redis = {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => (store.set(k, v), 'OK'),
    };
    let calls = 0;
    const res = await getOpenCatalog(redis as never, {
      primaryUrl: 'https://primary.invalid',
      mirrorUrl: 'https://mirror.invalid',
      fetchImpl: (async (url: string) => {
        calls += 1;
        if (String(url).includes('primary')) throw new Error('boom');
        return new Response(JSON.stringify({ v: { models: { m1: { tool_call: true } } } }), { status: 200 });
      }) as typeof fetch,
    });
    expect(res.state).toBe('SYNCED');
    expect(calls).toBe(2);
    expect(store.size).toBe(1);
    const cached = await getOpenCatalog(redis as never, { fetchImpl: (async () => { throw new Error('should not fetch'); }) as typeof fetch });
    expect(cached.state).toBe('SYNCED');
  });
});

describe('963 L1/L2/L4 元数据合并优先级', () => {
  it('vendor_native 覆盖 open_catalog 覆盖 heuristic', () => {
    const h = mergeModelMetadata({ providerModelId: 'foo-model', modelType: 'llm', protocol: 'openai_chat' });
    expect(h.capabilitySource).toBe('heuristic');
    const c = mergeModelMetadata({
      providerModelId: 'foo-model', modelType: 'llm', protocol: 'openai_chat',
      catalog: { capabilities: ['vision'], thinkingMode: 'toggleable' },
    });
    expect(c.capabilitySource).toBe('open_catalog');
    expect(c.capabilities).toEqual(expect.arrayContaining(['vision', 'reasoning']));
    const n = mergeModelMetadata({
      providerModelId: 'foo-model', modelType: 'llm', protocol: 'openai_chat',
      catalog: { capabilities: ['vision'], thinkingMode: 'none' },
      native: parseNativeMetadata({ architecture: { input_modalities: ['text', 'audio'] } }),
    });
    expect(n.capabilitySource).toBe('vendor_native');
    expect(n.capabilities).toEqual(expect.arrayContaining(['vision', 'audio_in']));
  });
});

describe('963 L3 微探针（AC-04）', () => {
  it('错误分类：401/429/5xx/超时 → error；400 → unsupported', () => {
    for (const code of [401, 403, 429, 500, 503]) {
      expect(classifyProbeError(Object.assign(new Error('x'), { statusCode: code })).status).toBe('error');
    }
    expect(classifyProbeError(new Error('fetch failed')).status).toBe('error');
    expect(classifyProbeError(Object.assign(new Error('bad'), { statusCode: 400 })).status).toBe('unsupported');
  });

  it('thinking_toggle 双探针真值表', () => {
    const ok = (r: boolean) => ({ outcome: 'ok' as const, hasReasoningOutput: r });
    expect(evaluateThinkingToggleProbe(ok(true), ok(false)).thinkingModeDetected).toBe('toggleable');
    expect(evaluateThinkingToggleProbe(ok(true), ok(true)).thinkingModeDetected).toBe('always_on');
    expect(evaluateThinkingToggleProbe(ok(false), ok(false)).thinkingModeDetected).toBe('none');
    expect(evaluateThinkingToggleProbe(ok(true), { outcome: 'error', hasReasoningOutput: false, errorReason: '429' }).status).toBe('error');
  });

  it('有界并发不超过上限', async () => {
    let running = 0;
    let peak = 0;
    await runBounded([1, 2, 3, 4, 5, 6, 7], 3, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
    });
    expect(peak).toBeLessThanOrEqual(3);
  });

  it('单批 >5 拒绝；探针结果隔离、写 COST_ONLY 平台日志、WAV 夹具合法', async () => {
    const executor = {
      generateText: async (input: { messages: Array<{ content: unknown }>; tools?: unknown; params: { effectiveThinking: string } }) => {
        const hasAudio = JSON.stringify(input.messages).includes('"audio"');
        if (hasAudio) throw Object.assign(new Error('rate limited'), { statusCode: 429 });
        if (input.tools) return { text: '', toolCalls: [{ toolCallId: '1', toolName: 'get_weather', args: { city: '北京' } }], usage: {} };
        return {
          text: '{"ok": true}',
          reasoningText: input.params.effectiveThinking === 'on' ? '思考中' : undefined,
          toolCalls: [],
          usage: {},
        };
      },
    } as unknown as ProtocolExecutor;
    const target: ProbeTarget = { provider, providerModelId: 'qwen-x', modelKeyForLog: 'llm.qianwen.qwen-x' };
    const deps = { db: {} as never, executor, operatorUserId: 'usr_1' as UserId, traceId: 'trc_1' as TraceId };

    await expect(probeModelCapabilities(deps, Array(6).fill(target))).rejects.toThrow(/最多 5/);

    recorded.length = 0;
    const [res] = await probeModelCapabilities(deps, [target]);
    expect(res!.results.tool_use?.status).toBe('supported');
    expect(res!.results.structured?.status).toBe('supported');
    expect(res!.results.thinking_toggle?.thinkingModeDetected).toBe('toggleable');
    expect(res!.results.audio_in?.status).toBe('error');
    expect(recorded.length).toBeGreaterThanOrEqual(6);
    expect(recorded.every((r) => r['tenantId'] === 'tn_platform' || typeof r['tenantId'] === 'string')).toBe(true);
    expect(recorded.every((r) => r['billingMode'] === 'COST_ONLY' && r['capabilityFamily'] === 'probe.capability')).toBe(true);
    // P2-1 回归：并发 thinking_toggle 双探针（on/off）的幂等键必须互异，杜绝同毫秒碰撞
    const idempKeys = recorded.map((r) => String(r['idempotencyKey']));
    expect(new Set(idempKeys).size).toBe(idempKeys.length);

    const wav = Buffer.from(buildFixtureWavBase64(), 'base64');
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(16_000);
  });

  it('P1-3 回归：custom 自定义渠道按 customProtocol 支持四层发现与协议过滤', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            { id: 'vllm-qwen-vl', architecture: { input_modalities: ['text', 'image'] } },
            { id: 'text-embedding-3-large' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    try {
      const customAccount: DecryptedProviderAccount = {
        id: 'mprv_custom' as ModelProviderId,
        providerCode: 'vllm_local',
        displayName: '自建 vLLM',
        preset: 'custom',
        customProtocol: 'openai_chat',
        customBaseUrl: 'https://vllm.local/v1',
        apiKey: 'sk-local',
        capabilityOverrides: {},
        customHeaders: {},
        defaultTimeoutMs: 60_000,
      };
      const res = await discoverUnifiedProviderModels(customAccount, {
        catalog: { state: 'DEGRADED', snapshot: null, modelCount: 0 },
      });
      expect(res.domains).toEqual([{ domain: 'llm', ok: true, checkStatus: 'OK', modelCount: 1 }]);
      expect(res.models).toHaveLength(1);
      expect(res.models[0]?.providerModelId).toBe('vllm-qwen-vl');
      expect(res.models[0]?.effectiveProtocol).toBe('openai_chat');
      expect(res.models[0]?.capabilities).toContain('vision');
      expect(res.models[0]?.capabilitySource).toBe('vendor_native');

      // 不支持发现的自定义协议应安全返回空列表且不发请求
      const noDiscoveryAccount: DecryptedProviderAccount = {
        ...customAccount,
        customProtocol: 'ocr_zhipu_layout',
      };
      const emptyRes = await discoverUnifiedProviderModels(noDiscoveryAccount, {
        catalog: { state: 'DEGRADED', snapshot: null, modelCount: 0 },
      });
      expect(emptyRes.models).toEqual([]);
      expect(emptyRes.domains).toEqual([]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
