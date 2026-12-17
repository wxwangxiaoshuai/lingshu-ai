import { expect, it } from 'vitest';
import { SkillPreparationSchema } from './skill-preparation.js';

it('档案允许只填一栏，拒绝旧执行选项', () => {
  expect(SkillPreparationSchema.parse({ userProvides: '  合同  ' })).toEqual({ userProvides: '合同' });
  expect(SkillPreparationSchema.safeParse({ inputs: [] }).success).toBe(false);
});
