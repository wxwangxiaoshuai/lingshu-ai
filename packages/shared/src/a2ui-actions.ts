import {AssetIdSchema, FileIdSchema} from './ids.js';
import { z } from 'zod';

/**
 * 工作台五类前端交互组件 SSOT 契约与四层防漂移第一层护栏
 *
 * 严格遵循 a2ui-patterns.md §5：
 * - LOCAL_UI：纯前端状态（零网络请求）
 * - INSPECT_NAV：居中 Modal 检视与白名单站内路由导航（禁外链）
 * - AGENT_CONTINUE：意图续聊（经 sendMessage + a2uiAction）
 * - DIRECT_API：白名单直调业务接口（仅限服务端 lingshu.business）
 * - HITL_DECISION：强事务审批/授权裁决（仅限服务端 lingshu.business）
 *
 * 任何超出这 5 类的场景必须先与用户讨论确认，严禁私自扩展。
 */

export const LIQUID_ACTION_KINDS = [
  'LOCAL_UI',
  'INSPECT_NAV',
  'AGENT_CONTINUE',
  'DIRECT_API',
  'HITL_DECISION',
] as const;
export const LiquidActionKindSchema = z.enum(LIQUID_ACTION_KINDS);
export type LiquidActionKind = z.infer<typeof LiquidActionKindSchema>;

/** 白名单 DIRECT_API 动作键（新增直调动作须先在此登记评审，禁止组件私自 fetch） */
export const A2UI_DIRECT_API_KEYS = [
  'compliance.rewrite',
  'compliance.check',
  'connector.oauth_start',
  'connector.complete_key',
  'connector.auth_cancel',
  'turn.reconcile_decide',
  'delegation.retry',
  'delegation.cancel',
  'memory.undo_personal',
  'routine.pause',
  'routine.resume',
  'media.cancel_job',
  'media.download_url',
  'assets.save_from_media',
  'assets.trigger_understand',
  'lead.retry_handoff',
  'desktop.cancel_execution',
  'desktop.refresh_verify_media',
  'desktop.trigger_folder_sync',
  'geo.submit_backlink',
  'geo.save_variant_edit',
  'geo.regenerate_infocards',
  'viral.retry_publish',
  'viral.reconcile_publish',
  'viral.refresh_metrics',
  'team.copy_invite_link',
  'wecom.feedback.ignore',
  'comment_mining.ingest_lead',
  'comment_mining.mark_replied',
  'comment_mining.ignore_item',
  'comment_mining.recheck_reply',
  'comment_mining.prefill_reply',
  'comment_mining.update_reply_mode',
  'map.batch_import_leads',
  'billing.check_credits',
  'legal.export_docx',
  'legal.export_case_docx',
  'legal.export_lawyer_pack',
  'legal.company_refresh',
  'legal.marketing_push_words',
] as const;
export const A2UIDirectApiKeySchema = z.enum(A2UI_DIRECT_API_KEYS);
export type A2UIDirectApiKey = z.infer<typeof A2UIDirectApiKeySchema>;

/** 商家端站内白名单路由前缀（严禁外链与 javascript: 协议） */
export const ALLOWED_MERCHANT_ROUTE_PREFIXES = [
  '/workbench',
  '/approvals',
  '/settings',
  '/agents',
  '/knowledge',
  '/assets',
  '/crm',
  '/geo',
  '/viral',
  '/scrm',
  '/legal',
] as const;

/** 校验目标路径是否在商家端站内白名单内（拒绝协议注入、反斜杠与编码路径穿越） */
export function isAllowedMerchantPath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false;
  if (/[\r\n\0\\]/.test(trimmed)) return false;
  const rawPathname = trimmed.split(/[?#]/, 1)[0] ?? '';
  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(rawPathname);
  } catch {
    return false;
  }
  if (decodedPathname.includes('\\')) return false;
  const segments = decodedPathname.split('/');
  if (segments.some((seg) => seg === '.' || seg === '..')) return false;
  let normalizedPathname: string;
  try {
    const parsed = new URL(trimmed, 'https://merchant.invalid');
    if (parsed.origin !== 'https://merchant.invalid') return false;
    normalizedPathname = parsed.pathname;
  } catch {
    return false;
  }
  return ALLOWED_MERCHANT_ROUTE_PREFIXES.some(
    (prefix) => normalizedPathname === prefix || normalizedPathname.startsWith(`${prefix}/`),
  );
}

/** 居中 Modal 检视类型 */
export const LIQUID_INSPECT_MODAL_KINDS = [
  'approval_diff',
  'preference_highlight',
  'image',
  'subagent_result',
  'handoff_detail',
  'async_inbox_preview',
  'memory_manager',
  'media_preview',
  'geo_probe_evidence',
  'geo_anchor_preview',
  'geo_variant_editor',
  'geo_citation_evidence',
  'viral_storyboard_editor',
  'kb_citation_snippet',
  'plan_board_detail',
  'plan_board_cancel',
  'wecom_wakeup_detail',
  'wecom_moments_detail',
  'wecom_feedback_apply_confirm',
  'wecom_group_code_poster',
  'comment_prefill_risk_confirm',
  'map_route_planner',
  'legal_contract_review',
  'legal_company_risk',
  'legal_citation_detail',
  'legal_push_words_confirm',
] as const;
export const LiquidInspectModalKindSchema = z.enum(LIQUID_INSPECT_MODAL_KINDS);
export type LiquidInspectModalKind = z.infer<typeof LiquidInspectModalKindSchema>;

/** LOCAL_UI: 'draft_chat' 受控载荷 Schema（仅限 lingshu.business 轨道触发） */
export const DraftChatPayloadSchema = z
  .object({
    broadcastId: z.string().min(1).max(64),
    briefTitle: z.string().trim().min(1).max(160),
    briefSummary: z.string().trim().min(1).max(1000),
    routineId: z.string().min(1).max(64).optional(),
    /** 922 机会播报可选预填提示词，未传时兼容既有 briefSummary 模板回退 */
    draftPrompt: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();
export type DraftChatPayload = z.infer<typeof DraftChatPayloadSchema>;

export const LiquidActionSpecSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('LOCAL_UI'),
    op: z.enum(['copy', 'toggle', 'tab', 'anchor', 'sort', 'draft_chat']),
    payload: z.unknown().optional(),
  }),
  z.object({
    kind: z.literal('INSPECT_NAV'),
    target: z.union([
      z.object({
        modalKind: LiquidInspectModalKindSchema,
        refId: z.string().min(1),
      }).strict(),
      z.object({modalKind:z.literal('media_preview'),source:z.literal('asset'),refId:AssetIdSchema}).strict(),
      z.object({modalKind:z.literal('media_preview'),source:z.literal('generated'),refId:FileIdSchema}).strict(),
      z.object({
        routePath: z.string().min(1).refine(isAllowedMerchantPath, '目标路径不在允许的站内导航白名单中'),
      }),
    ]),
  }),
  z.object({
    kind: z.literal('AGENT_CONTINUE'),
    actionName: z.string().trim().min(1).max(128),
    readableIntent: z.string().trim().min(1).max(400),
    collectForm: z.boolean().optional(),
    formValues: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    kind: z.literal('DIRECT_API'),
    handlerKey: A2UIDirectApiKeySchema,
    payload: z.record(z.string(), z.unknown()),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  }),
  z.object({
    kind: z.literal('HITL_DECISION'),
    approvalId: z.string().min(1),
    decision: z.enum(['APPROVED', 'APPROVED_WITH_EDITS', 'REJECTED']),
    editedArgs: z.record(z.string(), z.unknown()).optional(),
    reason: z.string().trim().max(300).optional(),
    rememberPreference: z.boolean().optional(),
    preferenceSummary: z.string().trim().max(500).optional(),
    autoApproveFuture: z.boolean().optional(),
    idempotencyKey: z.string().trim().min(8).max(128),
  }),
]);

export type LiquidActionSpec = z.infer<typeof LiquidActionSpecSchema>;
