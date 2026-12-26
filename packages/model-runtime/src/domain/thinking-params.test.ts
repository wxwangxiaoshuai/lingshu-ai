import { describe, expect, it } from 'vitest';
import type { ModelProviderId } from '@lingshu/shared';
import {
  buildOpenAiCompatThinkingBodyFields,
  buildVercelThinkingProviderOptions,
  resolveEffectiveThinkingIntent,
} from './thinking-params.js';
import { serializeCompatContentPart } from '../protocols/openai-compat-driver.js';
import { resolveEffectiveProviderEndpoint } from '../protocols/presets.js';
import type { DecryptedProviderAccount } from '../types.js';

const account = (over: Partial<DecryptedProviderAccount>): DecryptedProviderAccount => ({
  id: 'mprv_1' as ModelProviderId,
  providerCode: 'qianwen',
  displayName: '千问',
  preset: 'aliyun_bailian',
  customProtocol: null,
  customBaseUrl: null,
  apiKey: 'sk-primary-key',
  customHeaders: {},
  capabilityOverrides: {},
  defaultTimeoutMs: 60_000,
  ...over,
});

describe('963 思考参数精确透传（AC-02）', () => {
  it('三档策略解析最终思考意图', () => {
    expect(resolveEffectiveThinkingIntent({ thinkingPolicy: 'off', enableThinking: true })).toBe('off');
    expect(resolveEffectiveThinkingIntent({ thinkingPolicy: 'always_on', enableThinking: false })).toBe('on');
    expect(resolveEffectiveThinkingIntent({ thinkingPolicy: 'user_controlled', enableThinking: true })).toBe('on');
    expect(resolveEffectiveThinkingIntent({ thinkingPolicy: 'user_controlled' })).toBe('off');
    expect(resolveEffectiveThinkingIntent({ thinkingPolicy: 'user_controlled', reasoningEffort: 'high' })).toBe('on');
  });

  it('千问关闭思考注入 enable_thinking=false，智谱/方舟注入 thinking.disabled，none 模型零注入', () => {
    expect(
      buildOpenAiCompatThinkingBodyFields({ preset: 'aliyun_bailian', thinkingMode: 'toggleable', effectiveThinking: 'off' }),
    ).toEqual({ enable_thinking: false });
    expect(
      buildOpenAiCompatThinkingBodyFields({ preset: 'zhipu_glm', thinkingMode: 'toggleable', effectiveThinking: 'off' }),
    ).toEqual({ thinking: { type: 'disabled' } });
    expect(
      buildOpenAiCompatThinkingBodyFields({ preset: 'volcengine_ark', thinkingMode: 'toggleable', effectiveThinking: 'on', reasoningEffort: 'high' }),
    ).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    expect(
      buildOpenAiCompatThinkingBodyFields({ preset: 'deepseek', thinkingMode: 'none', effectiveThinking: 'off' }),
    ).toEqual({});
  });

  it('Vercel 驱动按协议映射思考选项', () => {
    expect(
      buildVercelThinkingProviderOptions({ protocol: 'anthropic_messages', thinkingMode: 'toggleable', effectiveThinking: 'off' }),
    ).toEqual({ anthropic: { thinking: { type: 'disabled' } } });
    expect(
      buildVercelThinkingProviderOptions({ protocol: 'google_gemini', thinkingMode: 'toggleable', effectiveThinking: 'off' }),
    ).toEqual({ google: { thinkingConfig: { thinkingBudget: 0 } } });
    expect(
      buildVercelThinkingProviderOptions({ protocol: 'openai_responses', thinkingMode: 'toggleable', effectiveThinking: 'on' }),
    ).toEqual({ openai: { reasoningEffort: 'medium' } });
    expect(
      buildVercelThinkingProviderOptions({ protocol: 'openai_chat', thinkingMode: 'none', effectiveThinking: 'on' }),
    ).toBeUndefined();

    // 926 BR-05：always_on 模型在 effectiveThinking='off'（如 PRO_NATIVE 升档 + 用户关思考）时严禁下发关闭思考参数
    expect(
      buildVercelThinkingProviderOptions({ protocol: 'anthropic_messages', thinkingMode: 'always_on', effectiveThinking: 'off' }),
    ).toBeUndefined();
    expect(
      buildVercelThinkingProviderOptions({ protocol: 'google_gemini', thinkingMode: 'always_on', effectiveThinking: 'off' }),
    ).toBeUndefined();
    expect(
      buildVercelThinkingProviderOptions({ protocol: 'openai_responses', thinkingMode: 'always_on', effectiveThinking: 'off' }),
    ).toBeUndefined();
    expect(
      buildOpenAiCompatThinkingBodyFields({ preset: 'aliyun_bailian', thinkingMode: 'always_on', effectiveThinking: 'off' }),
    ).toEqual({});
  });

  it('音频/视频/文件内容块序列化', () => {
    expect(serializeCompatContentPart({ type: 'audio', dataBase64: 'AAA', format: 'wav' })).toEqual({
      type: 'input_audio',
      input_audio: { data: 'AAA', format: 'wav' },
    });
    expect(serializeCompatContentPart({ type: 'video', videoUrl: 'https://a/b.mp4' })).toEqual({
      type: 'video_url',
      video_url: { url: 'https://a/b.mp4' },
    });
    expect(
      serializeCompatContentPart({ type: 'file', fileDataBase64: 'QQ==', fileName: 'a.pdf', mimeType: 'application/pdf' }),
    ).toEqual({ type: 'file', file: { file_data: 'data:application/pdf;base64,QQ==', filename: 'a.pdf' } });
  });
});

describe('963 统一厂商端点三级物化（AC-01）', () => {
  it('内置厂商默认端点与能力域覆写优先级', () => {
    const llm = resolveEffectiveProviderEndpoint(account({}), 'llm');
    expect(llm.protocol).toBe('openai_chat');
    expect(llm.baseUrl).toContain('maas.qianwenaiapi.com');
    expect(resolveEffectiveProviderEndpoint(account({}), 'llm', 'openai_responses').protocol).toBe('openai_responses');
    const ov = resolveEffectiveProviderEndpoint(
      account({ capabilityOverrides: { llm: { baseUrl: 'https://proxy.example/v1' } } }),
      'llm',
    );
    expect(ov.baseUrl).toBe('https://proxy.example/v1');
  });

  it('阿里云内容安全缺独立 AK/SK 时 Fail-Fast，不影响其他能力域', () => {
    expect(() => resolveEffectiveProviderEndpoint(account({}), 'moderation')).toThrow(/独立凭证/);
    const ok = resolveEffectiveProviderEndpoint(
      account({ capabilityOverrides: { moderation: { apiKey: 'ak:sk-secret' } } }),
      'moderation',
    );
    expect(ok.apiKey).toBe('ak:sk-secret');
    expect(resolveEffectiveProviderEndpoint(account({}), 'embedding').protocol).toBe('embedding_openai');
  });

  it('custom 单端点与未声明能力域报错', () => {
    const c = resolveEffectiveProviderEndpoint(
      account({ preset: 'custom', customProtocol: 'openai_chat', customBaseUrl: 'https://x/v1' }),
      'llm',
    );
    expect(c.baseUrl).toBe('https://x/v1');
    expect(() => resolveEffectiveProviderEndpoint(account({ preset: 'deepseek' }), 'image_gen')).toThrow(/未配置能力域/);
  });
});
