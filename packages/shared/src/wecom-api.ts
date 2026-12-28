import { z } from 'zod';
import {
  StoreIdSchema,
  UserIdSchema,
  WecomKfAccountIdSchema,
} from './ids.js';
import {
  StandardWecomChannelEntryTypeSchema,
  WecomChannelEntryTypeSchema,
  WecomConnectModeSchema,
  WecomTagTriggerSchema,
} from './wecom.js';

/**
 * 商家端「私域中心」(/api/v1/scrm/*) REST API 入参校验 Schema（SSOT）
 */

/** 允许同 corpId 更新时留空沿用已存加密凭据；非空时保持严格长度校验 */
function optionalCredentialField(schema: z.ZodString) {
  return z
    .union([z.literal(''), schema])
    .optional()
    .transform((v) => (v === '' ? undefined : v));
}

export const WecomConnectionCredentialsInputSchema = z
  .object({
    connectMode: WecomConnectModeSchema.default('SELF_BUILT'),
    corpId: z.string().trim().min(4).max(64),
    corpName: z.string().trim().min(1).max(120),
    agentId: z.coerce.number().int().positive(),
    corpSecret: optionalCredentialField(z.string().trim().min(8).max(256)),
    kfSecret: optionalCredentialField(z.string().trim().min(8).max(256)),
    callbackToken: optionalCredentialField(z.string().trim().min(4).max(128)),
    encodingAesKey: optionalCredentialField(z.string().trim().length(43, 'EncodingAESKey 必须为 43 位字符')),
  })
  .strict();
export type WecomConnectionCredentialsInput = z.infer<typeof WecomConnectionCredentialsInputSchema>;

export const ProbeWecomConnectionBodySchema = WecomConnectionCredentialsInputSchema;
export type ProbeWecomConnectionBody = z.infer<typeof ProbeWecomConnectionBodySchema>;

export const SaveWecomConnectionBodySchema = WecomConnectionCredentialsInputSchema;
export type SaveWecomConnectionBody = z.infer<typeof SaveWecomConnectionBodySchema>;

export const ListScrmSessionsQuerySchema = z.object({
  filter: z
    .enum(['ALL', 'PENDING_HUMAN', 'AI_HOSTED', 'HUMAN_ACTIVE', 'CONTACT_WELCOME', 'WINDOW_LIMITED', 'CLOSED'])
    .default('ALL'),
  storeId: StoreIdSchema.optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListScrmSessionsQuery = z.infer<typeof ListScrmSessionsQuerySchema>;

export const ListScrmChannelEntriesQuerySchema = z.object({
  entryType: WecomChannelEntryTypeSchema.optional(),
  storeId: StoreIdSchema.optional(),
  enabledOnly: z.coerce.boolean().optional(),
});
export type ListScrmChannelEntriesQuery = z.infer<typeof ListScrmChannelEntriesQuerySchema>;

const SCENE_CODE_RE = /^[0-9a-zA-Z_-]{1,32}$/;

export const CreateStandardScrmChannelEntryBodySchema = z
  .object({
    entryType: StandardWecomChannelEntryTypeSchema,
    name: z.string().trim().min(1).max(60),
    storeId: StoreIdSchema,
    sourceChannel: z.string().trim().min(1).max(40),
    kfAccountId: WecomKfAccountIdSchema.nullable().optional(),
    servicerWecomUserIds: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
    stateCode: z.string().trim().min(1).max(30).optional(),
    sceneCode: z.string().trim().regex(SCENE_CODE_RE, 'scene 仅允许 1~32 位字母数字下划线或连字符').optional(),
    sceneParam: z.string().trim().max(128).optional(),
    intentTag: z.string().trim().max(60).nullable().optional(),
    promisedOffer: z.string().trim().max(120).nullable().optional(),
    secretCode: z.string().trim().min(2).max(32).nullable().optional(),
    idempotencyKey: z.string().trim().min(4).max(128).optional(),
  })
  .strict();
export type CreateStandardScrmChannelEntryBody = z.infer<typeof CreateStandardScrmChannelEntryBodySchema>;

export const CreateScrmChannelEntryBodySchema = z
  .object({
    entryType: WecomChannelEntryTypeSchema,
    name: z.string().trim().min(1).max(60),
    storeId: StoreIdSchema,
    sourceChannel: z.string().trim().min(1).max(40),
    kfAccountId: WecomKfAccountIdSchema.nullable().optional(),
    servicerWecomUserIds: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
    groupChatIds: z.array(z.string().trim().min(1).max(128)).min(1).max(5).optional(),
    autoCreateRoom: z.boolean().optional(),
    roomBaseName: z.string().trim().min(1).max(40).optional(),
    roomBaseId: z.coerce.number().int().min(1).max(9999).optional(),
    stateCode: z.string().trim().min(1).max(30).optional(),
    sceneCode: z.string().trim().regex(SCENE_CODE_RE, 'scene 仅允许 1~32 位字母数字下划线或连字符').optional(),
    sceneParam: z.string().trim().max(128).optional(),
    intentTag: z.string().trim().max(60).nullable().optional(),
    promisedOffer: z.string().trim().max(120).nullable().optional(),
    secretCode: z.string().trim().min(2).max(32).nullable().optional(),
    idempotencyKey: z.string().trim().min(4).max(128).optional(),
  })
  .strict();
export type CreateScrmChannelEntryBody = z.infer<typeof CreateScrmChannelEntryBodySchema>;

/** 活码/入口 PATCH（v1.4 §2.3.7：共用入口，未传保持不变，显式 null 或空白清空，上限 120 字） */
export const UpdateScrmChannelEntryBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    idempotencyKey: z.string().trim().min(4).max(128),
    name: z.string().trim().min(1).max(60).optional(),
    storeId: StoreIdSchema.optional(),
    sourceChannel: z.string().trim().min(1).max(40).optional(),
    servicerWecomUserIds: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
    intentTag: z.string().trim().max(60).nullable().optional(),
    promisedOffer: z
      .string()
      .transform((v) => v.trim() || null)
      .pipe(z.string().max(120).nullable())
      .nullable()
      .optional(),
    secretCode: z
      .string()
      .transform((v) => v.trim() || null)
      .pipe(z.string().min(2).max(32).nullable())
      .nullable()
      .optional(),
  })
  .strict();
export type UpdateScrmChannelEntryBody = z.infer<typeof UpdateScrmChannelEntryBodySchema>;

export const UpdateScrmKfAccountBodySchema = z
  .object({
    defaultStoreId: StoreIdSchema.nullable().optional(),
    defaultServicerWecomUserId: z.string().trim().max(64).nullable().optional(),
    isEnabled: z.boolean().optional(),
  })
  .strict();
export type UpdateScrmKfAccountBody = z.infer<typeof UpdateScrmKfAccountBodySchema>;

export const BindScrmMemberBodySchema = z
  .object({
    boundUserId: UserIdSchema.nullable().optional(),
    storeId: StoreIdSchema.nullable().optional(),
  })
  .strict();
export type BindScrmMemberBody = z.infer<typeof BindScrmMemberBodySchema>;

export const UpdateScrmWelcomeRuleBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    idempotencyKey: z.string().trim().min(4).max(128),
    welcomeTemplateText: z.string().max(600),
  })
  .strict();
export type UpdateScrmWelcomeRuleBody = z.infer<typeof UpdateScrmWelcomeRuleBodySchema>;

export const UpdateScrmHandoffKeywordsBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    idempotencyKey: z.string().trim().min(4).max(128),
    customKeywords: z.array(z.string().trim().min(1).max(32)).max(200),
  })
  .strict();
export type UpdateScrmHandoffKeywordsBody = z.infer<typeof UpdateScrmHandoffKeywordsBodySchema>;

export const ListScrmTagsQuerySchema = z.object({
  storeId: StoreIdSchema.optional(),
  q: z.string().trim().max(60).optional(),
  full: z.coerce.boolean().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListScrmTagsQuery = z.infer<typeof ListScrmTagsQuerySchema>;

export const UpdateScrmTagPolicyBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    idempotencyKey: z.string().trim().min(4).max(128),
    groupIds: z.array(z.string().trim().min(1).max(128)).max(200),
    exclusiveGroupId: z.string().trim().min(1).max(128).nullable(),
  })
  .strict();
export type UpdateScrmTagPolicyBody = z.infer<typeof UpdateScrmTagPolicyBodySchema>;

export const UpdateScrmTagMappingsBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    idempotencyKey: z.string().trim().min(4).max(128),
    scope: z.enum(['TENANT', 'STORE']),
    storeId: StoreIdSchema.optional(),
    trigger: WecomTagTriggerSchema,
    tagIds: z.array(z.string().trim().min(1).max(128)).max(50),
  })
  .strict();
export type UpdateScrmTagMappingsBody = z.infer<typeof UpdateScrmTagMappingsBodySchema>;
