import { describe, expect, it } from 'vitest';
import { deriveUniqueProviderCode } from './provider-code-helper';

describe('deriveUniqueProviderCode', () => {
  it('未冲突时直接返回基础短编码', () => {
    expect(deriveUniqueProviderCode('qianwen', 'llm', new Set(['deepseek']))).toBe('qianwen');
  });

  it('基础短编码被占用时按能力域派生后缀', () => {
    expect(deriveUniqueProviderCode('qianwen', 'embedding', new Set(['qianwen']))).toBe('qianwen_emb');
    expect(deriveUniqueProviderCode('qianwen', 'image_gen', new Set(['qianwen']))).toBe('qianwen_img');
  });

  it('能力域派生后仍冲突时追加递增序号', () => {
    expect(deriveUniqueProviderCode('qianwen', 'embedding', new Set(['qianwen', 'qianwen_emb']))).toBe('qianwen_emb_2');
    expect(
      deriveUniqueProviderCode('qianwen', 'embedding', new Set(['qianwen', 'qianwen_emb', 'qianwen_emb_2'])),
    ).toBe('qianwen_emb_3');
  });
});
