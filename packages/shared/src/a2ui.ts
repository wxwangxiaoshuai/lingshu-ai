import { z } from 'zod';
import { SurfaceIdSchema } from './ids.js';

/**
 * A2UI v1.0 核心协议契约（SSOT）
 * 对齐声明式增量帧模型：createSurface / updateComponents / updateDataModel / deleteSurface
 * 以及防前端篡改的客户端回传动作 A2UIUserAction。
 */

export const A2UI_PROTOCOL_VERSION = '1.0' as const;

/** 固定 Catalog ID（严禁在 ID 中拼接版本号，版本号由 catalogVersion 独立演进） */
export const A2UI_CATALOG_IDS = ['lingshu.basic', 'lingshu.business'] as const;
export const A2UICatalogIdSchema = z.enum(A2UI_CATALOG_IDS);
export type A2UICatalogId = z.infer<typeof A2UICatalogIdSchema>;

export const A2UI_DEFAULT_CATALOG_VERSION = '1.0' as const;

/** 零紫色受控语义色值枚举（仅允许 5 种语义色，严禁紫粉系色值） */
export const A2UI_SEMANTIC_TONES = ['brand', 'neutral', 'success', 'warning', 'danger'] as const;
export const A2UISemanticToneSchema = z.enum(A2UI_SEMANTIC_TONES);
export type A2UISemanticTone = z.infer<typeof A2UISemanticToneSchema>;

/** JSON Pointer 数据绑定对象（RFC 6901：必须以 `/` 开头） */
export const A2UIDataBindingSchema = z.object({
  path: z.string().min(1).startsWith('/', 'JSON Pointer 路径必须以 / 开头'),
});
export type A2UIDataBinding = z.infer<typeof A2UIDataBindingSchema>;

/** 组件属性标量或 JSON Pointer 绑定值 */
export const A2UIBindableStringSchema = z.union([z.string(), A2UIDataBindingSchema]);
export const A2UIBindableNumberSchema = z.union([z.number(), A2UIDataBindingSchema]);
export const A2UIBindableBooleanSchema = z.union([z.boolean(), A2UIDataBindingSchema]);

/** 单个声明式组件节点（扁平邻接表结构，支持流式逐块追加） */
export const A2UIComponentNodeSchema = z.object({
  id: z.string().trim().min(1).max(64),
  component: z.string().trim().min(1).max(64),
  props: z.record(z.string(), z.unknown()).default({}),
  children: z.array(z.string().trim().min(1).max(64)).optional(),
});
export type A2UIComponentNode = z.infer<typeof A2UIComponentNodeSchema>;

/** 1. createSurface：声明并初始化一个新画布，前端收到即可原位呈现轻骨架 */
export const A2UICreateSurfaceMessageSchema = z.object({
  version: z.literal(A2UI_PROTOCOL_VERSION),
  createSurface: z.object({
    surfaceId: SurfaceIdSchema,
    catalogId: A2UICatalogIdSchema,
    catalogVersion: z.string().regex(/^\d+\.\d+$/, 'catalogVersion 必须为 major.minor 格式').default(A2UI_DEFAULT_CATALOG_VERSION),
    title: z.string().trim().max(120).optional(),
    rootComponentId: z.string().trim().min(1).max(64).optional(),
  }),
});
export type A2UICreateSurfaceMessage = z.infer<typeof A2UICreateSurfaceMessageSchema>;

/** 2. updateComponents：增量下发或更新组件节点 */
export const A2UIUpdateComponentsMessageSchema = z.object({
  version: z.literal(A2UI_PROTOCOL_VERSION),
  updateComponents: z.object({
    surfaceId: SurfaceIdSchema,
    rootComponentId: z.string().trim().min(1).max(64).optional(),
    components: z.array(A2UIComponentNodeSchema).min(1).max(60),
  }),
});
export type A2UIUpdateComponentsMessage = z.infer<typeof A2UIUpdateComponentsMessageSchema>;

/** 3. updateDataModel：按 JSON Pointer 更新数据模型 */
export const A2UIUpdateDataModelMessageSchema = z.object({
  version: z.literal(A2UI_PROTOCOL_VERSION),
  updateDataModel: z.object({
    surfaceId: SurfaceIdSchema,
    path: z.string().startsWith('/').default('/'),
    value: z.unknown(),
  }),
});
export type A2UIUpdateDataModelMessage = z.infer<typeof A2UIUpdateDataModelMessageSchema>;

/** 4. deleteSurface：销毁已完成的画布 */
export const A2UIDeleteSurfaceMessageSchema = z.object({
  version: z.literal(A2UI_PROTOCOL_VERSION),
  deleteSurface: z.object({
    surfaceId: SurfaceIdSchema,
    reason: z.string().trim().max(200).optional(),
  }),
});
export type A2UIDeleteSurfaceMessage = z.infer<typeof A2UIDeleteSurfaceMessageSchema>;

/** A2UI v1.0 增量消息联合 Schema */
export const A2UIV1MessageSchema = z.union([
  A2UICreateSurfaceMessageSchema,
  A2UIUpdateComponentsMessageSchema,
  A2UIUpdateDataModelMessageSchema,
  A2UIDeleteSurfaceMessageSchema,
]);
export type A2UIV1Message = z.infer<typeof A2UIV1MessageSchema>;

/** 客户端表单值允许的安全标量类型 */
export const A2UIFormValueSchema = z.union([
  z.string().max(4000),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(500)).max(100),
]);

/**
 * 客户端回传 A2UIUserAction（Tamper-Proof 防篡改契约）：
 * - 使用 strict() 拒绝未声明顶层字段（如伪造的 approved / amount / credits / role）；
 * - 仅承载用户意图、受控表单输入、服务端签发引用 ID 与必填幂等键；
 * - 服务端还必须通过 evaluateA2UIActionGuard 对 formValues 进行递归深度扫描。
 */
export const A2UIUserActionSchema = z
  .object({
    surfaceId: SurfaceIdSchema,
    componentId: z.string().trim().min(1).max(64),
    actionName: z.string().trim().min(1).max(128),
    idempotencyKey: z.string().trim().min(8).max(128),
    targetRefId: z.string().trim().min(2).max(128).optional(),
    formValues: z.record(z.string().min(1).max(64), A2UIFormValueSchema).optional(),
  })
  .strict();
export type A2UIUserAction = z.infer<typeof A2UIUserActionSchema>;
