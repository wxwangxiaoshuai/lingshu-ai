import { describe, expect, it } from 'vitest';
import {
  buildSelectedModelContractHint,
  formatContractMismatch,
  markIneligibleChoiceLabel,
  prioritizeSelectedIneligibleModel,
} from './routing-profile-chain-hints';

describe('routing-profile-chain-hints', () => {
  it('所选达标模型的提示只谈当前模型，不引用其他未达标模型', () => {
    const hint = buildSelectedModelContractHint({
      selectedKey: 'llm.qianwen.qwen4-max',
      selectedDisplayName: 'qwen4-max',
    });
    expect(hint).toEqual({
      tone: 'muted',
      text: '当前所选「qwen4-max」满足当前策略契约，可加入链路。',
    });
    expect(hint?.text.includes('qwen3.8-omni-flash-realtime')).toBe(false);
  });

  it('所选未达标模型的提示使用该模型自己的原因', () => {
    const mismatch = formatContractMismatch(
      new Map([
        [
          'llm.qianwen.qwen3-8-omni-flash-realtime',
          ['策略强制开启深度思考，不允许不支持思考的模型「qwen3.8-omni-flash-realtime」'],
        ],
      ]),
      'llm.qianwen.qwen3-8-omni-flash-realtime',
    );
    const hint = buildSelectedModelContractHint({
      selectedKey: 'llm.qianwen.qwen3-8-omni-flash-realtime',
      selectedDisplayName: 'qwen3.8-omni-flash-realtime',
      mismatch,
    });
    expect(hint?.tone).toBe('danger');
    expect(hint?.text).toContain('当前所选「qwen3.8-omni-flash-realtime」');
    expect(hint?.text).toContain('qwen3.8-omni-flash-realtime');
    expect(hint?.text.includes('qwen4-max')).toBe(false);
  });

  it('未选择模型时不给出契约提示', () => {
    expect(buildSelectedModelContractHint({ selectedKey: '' })).toBeNull();
  });

  it('下拉标签给未达标模型加上标记', () => {
    expect(markIneligibleChoiceLabel('qwen4-max（千问 · 已生效）', false)).toBe(
      'qwen4-max（千问 · 已生效）',
    );
    expect(markIneligibleChoiceLabel('qwen3.8-omni-flash-realtime（千问 · 已生效）', true)).toBe(
      'qwen3.8-omni-flash-realtime（千问 · 已生效） · 未达标',
    );
  });

  it('当前所选未达标时排到目录最前', () => {
    const ordered = prioritizeSelectedIneligibleModel(
      [
        { modelKey: 'llm.qianwen.qwen3-8-omni-flash-realtime' },
        { modelKey: 'llm.qianwen.other-none' },
      ],
      'llm.qianwen.other-none',
    );
    expect(ordered.map((item) => item.modelKey)).toEqual([
      'llm.qianwen.other-none',
      'llm.qianwen.qwen3-8-omni-flash-realtime',
    ]);
  });
});
