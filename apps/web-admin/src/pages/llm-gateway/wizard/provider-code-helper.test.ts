import { describe, expect, it } from 'vitest';
import { deriveUniqueProviderCode } from './provider-code-helper';

describe('deriveUniqueProviderCode', () => {
  it('未冲突时直接返回基础短编码', () => {
    expect(deriveUniqueProviderCode('bailian', 'llm', new Set(['deepseek']))).toBe('bailian');
  });

  it('基础短编码被占用时按能力域派生后缀', () => {
    expect(deriveUniqueProviderCode('bailian', 'embedding', new Set(['bailian']))).toBe('bailian_emb');
    expect(deriveUniqueProviderCode('bailian', 'image_gen', new Set(['bailian']))).toBe('bailian_img');
  });

  it('能力域派生后仍冲突时追加递增序号', () => {
    expect(deriveUniqueProviderCode('bailian', 'embedding', new Set(['bailian', 'bailian_emb']))).toBe('bailian_emb_2');
    expect(
      deriveUniqueProviderCode('bailian', 'embedding', new Set(['bailian', 'bailian_emb', 'bailian_emb_2'])),
    ).toBe('bailian_emb_3');
  });
});
