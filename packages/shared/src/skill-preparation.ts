import { z } from 'zod';

// 仅用于档案展示，不作为工具授权、执行条件或模型指令。
const description = z.string().trim().max(1200);
export const SkillPreparationSchema = z.object({
  userProvides: description.optional(),
  dataScopeSummary: description.optional(),
  boundarySummary: description.optional(),
}).strict();
export type SkillPreparation = z.infer<typeof SkillPreparationSchema>;
export type PreparationGuide = SkillPreparation;
export const preparationLabels = {
  userProvides: '你需要提供',
  dataScopeSummary: '可参考的资料',
  boundarySummary: '安全与审批边界',
} as const;

export const SkillDeliveryFields = {
  preparation: SkillPreparationSchema.nullable().optional(),
  sampleOutputTitle: z.string().trim().max(120).nullable().optional(),
  sampleOutputContent: z.string().trim().max(4000).nullable().optional(),
};
export type SkillDelivery = z.infer<z.ZodObject<typeof SkillDeliveryFields>>;
