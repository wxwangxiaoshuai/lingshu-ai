import { describe, expect, it } from 'vitest';
import { ICON_PREFIX, ICON_SIDE } from './asset-icon.js';
import { CreateKbBodySchema, CreatePlatformKbBodySchema, UpdateKbBodySchema } from './kb.js';

describe('两端知识库图标契约', () => {
  const pixels = ICON_PREFIX + 'A'.repeat(ICON_SIDE * ICON_SIDE * 4 / 3 * 4);
  for (const schema of [CreateKbBodySchema, CreatePlatformKbBodySchema, UpdateKbBodySchema]) {
    it('允许旧客户端省略、清空、选择预设或传入定长像素', () => {
      const name = '产品手册';
      expect(schema.parse({ name })).not.toHaveProperty('icon');
      for (const icon of [null, 'book', 'faq', 'price', 'product', pixels]) {
        expect(schema.parse({ name, icon }).icon).toBe(icon);
      }
    });
    it('拒绝外链、任意标识与不完整的图片', () => {
      for (const icon of ['https://example.invalid/icon.png', 'unknown', pixels.slice(1), pixels + 'A']) {
        expect(schema.safeParse({ name: '产品手册', icon }).success).toBe(false);
      }
    });
  }
});
