import { z } from 'zod';

/** 跨端安全随机字节（同时兼容 Node 24 与浏览器 Web Crypto，避免引入 node:crypto 破坏前端打包） */
function getRandomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

/** Branded ID 类型工具：在编译期防止不同业务主键互相混传（兼容 declaration emit） */
export interface BrandTag<B extends string> {
  readonly __brand: B;
}
export type Brand<T, B extends string> = T & BrandTag<B>;

export type TenantId = Brand<string, 'TenantId'>;
export type StoreId = Brand<string, 'StoreId'>;
export type UserId = Brand<string, 'UserId'>;
export type KybId = Brand<string, 'KybId'>;
export type KybAttemptId = Brand<string, 'KybAttemptId'>;
export type FileId = Brand<string, 'FileId'>;
export type FileParseCacheId = Brand<string, 'FileParseCacheId'>;
export type SubscriptionId = Brand<string, 'SubscriptionId'>;
export type SubscriptionCreditScheduleId = Brand<string, 'SubscriptionCreditScheduleId'>;
export type SubscriptionCreditCarryoverId = Brand<string, 'SubscriptionCreditCarryoverId'>;
export type SubscriptionRefundRecordId = Brand<string, 'SubscriptionRefundRecordId'>;
export type BucketId = Brand<string, 'BucketId'>;
export type LedgerId = Brand<string, 'LedgerId'>;
export type LedgerAllocationId = Brand<string, 'LedgerAllocationId'>;
export type HoldId = Brand<string, 'HoldId'>;
export type TraceId = Brand<string, 'TraceId'>;
export type TeamInviteId = Brand<string, 'TeamInviteId'>;
export type TeamJoinRequestId = Brand<string, 'TeamJoinRequestId'>;
export type OrderId = Brand<string, 'OrderId'>;
export type PaymentTransactionId = Brand<string, 'PaymentTransactionId'>;
export type RefundOrderId = Brand<string, 'RefundOrderId'>;
export type CatalogSkuId = Brand<string, 'CatalogSkuId'>;
export type CatalogSkuVersionId = Brand<string, 'CatalogSkuVersionId'>;
export type PricingMeterId = Brand<string, 'PricingMeterId'>;
export type PricingMeterVersionId = Brand<string, 'PricingMeterVersionId'>;
export type ComplianceDictId = Brand<string, 'ComplianceDictId'>;
export type ComplianceWordId = Brand<string, 'ComplianceWordId'>;
export type CompliancePolicyId = Brand<string, 'CompliancePolicyId'>;
export type RewriteCandidateId = Brand<string, 'RewriteCandidateId'>;
export type SurfaceId = Brand<string, 'SurfaceId'>;
export type HitlApprovalId = Brand<string, 'HitlApprovalId'>;
export type HandoffId = Brand<string, 'HandoffId'>;
export type SessionId = Brand<string, 'SessionId'>;
export type AgentThreadId = Brand<string, 'AgentThreadId'>;
export type AgentTurnId = Brand<string, 'AgentTurnId'>;
export type AgentDelegationId = Brand<string, 'AgentDelegationId'>;
export type AgentEventId = Brand<string, 'AgentEventId'>;
export type AgentLedgerEntryId = Brand<string, 'AgentLedgerEntryId'>;
export type AgentThreadStateId = Brand<string, 'AgentThreadStateId'>;
export type AgentRunId = Brand<string, 'AgentRunId'>;
export type AgentPresetId = Brand<string, 'AgentPresetId'>;
export type AgentPresetVersionId = Brand<string, 'AgentPresetVersionId'>;
export type AgentSkillId = Brand<string, 'AgentSkillId'>;
export type TenantAgentBindingId = Brand<string, 'TenantAgentBindingId'>;
export type TenantAgentMemoryId = Brand<string, 'TenantAgentMemoryId'>;
export type ModelProviderId = Brand<string, 'ModelProviderId'>;
export type ModelAssetId = Brand<string, 'ModelAssetId'>;
export type ModelRoutingProfileId = Brand<string, 'ModelRoutingProfileId'>;
export type ModelInvocationLogId = Brand<string, 'ModelInvocationLogId'>;
export type ModelAsyncJobId = Brand<string, 'ModelAsyncJobId'>;
export type KbId = Brand<string, 'KbId'>;
export type KbMountId = Brand<string, 'KbMountId'>;
export type KbDocumentId = Brand<string, 'KbDocumentId'>;
export type KbParentChunkId = Brand<string, 'KbParentChunkId'>;
export type KbChildChunkId = Brand<string, 'KbChildChunkId'>;
export type KbChunkVectorId = Brand<string, 'KbChunkVectorId'>;
export type AssetId = Brand<string, 'AssetId'>;
export type KbChunkAssetId = Brand<string, 'KbChunkAssetId'>;
export type KbReindexJobId = Brand<string, 'KbReindexJobId'>;
export type KbSearchLogId = Brand<string, 'KbSearchLogId'>;
export type ConnectorId = Brand<string, 'ConnectorId'>;
export type ConnectorInstallId = Brand<string, 'ConnectorInstallId'>;
export type ConnectorCredentialId = Brand<string, 'ConnectorCredentialId'>;
export type ConnectorAuthRequestId = Brand<string, 'ConnectorAuthRequestId'>;
export type ConnectorAuditId = Brand<string, 'ConnectorAuditId'>;
export type ProactiveRoutineId = Brand<string, 'ProactiveRoutineId'>;
export type ProactiveRoutineRunId = Brand<string, 'ProactiveRoutineRunId'>;
export type ProactiveBroadcastItemId = Brand<string, 'ProactiveBroadcastItemId'>;
export type ProactiveQuietAlertBufferId = Brand<string, 'ProactiveQuietAlertBufferId'>;
export type LeadId = Brand<string, 'LeadId'>;
export type LeadTouchpointId = Brand<string, 'LeadTouchpointId'>;
export type LeadActivityId = Brand<string, 'LeadActivityId'>;
export type LeadAttributionRuleId = Brand<string, 'LeadAttributionRuleId'>;
export type LeadRoutingConfigId = Brand<string, 'LeadRoutingConfigId'>;
export type DesktopDeviceId = Brand<string, 'DesktopDeviceId'>;
export type DesktopSlotId = Brand<string, 'DesktopSlotId'>;
export type DesktopExecutionId = Brand<string, 'DesktopExecutionId'>;
export type DesktopAssetFolderId = Brand<string, 'DesktopAssetFolderId'>;
export type DesktopAssetSyncBatchId = Brand<string, 'DesktopAssetSyncBatchId'>;
export type GeoMonthlyQuotaId = Brand<string, 'GeoMonthlyQuotaId'>;
export type GeoKeywordId = Brand<string, 'GeoKeywordId'>;
export type GeoProbeRunId = Brand<string, 'GeoProbeRunId'>;
export type GeoProbeResultId = Brand<string, 'GeoProbeResultId'>;
export type GeoAnchorPageId = Brand<string, 'GeoAnchorPageId'>;
export type GeoAnchorSlugRedirectId = Brand<string, 'GeoAnchorSlugRedirectId'>;
export type GeoSyndicateContentId = Brand<string, 'GeoSyndicateContentId'>;
export type GeoSyndicateBatchId = Brand<string, 'GeoSyndicateBatchId'>;
export type GeoPoiAuditId = Brand<string, 'GeoPoiAuditId'>;
export type GeoSourceAuthorityGraphId = Brand<string, 'GeoSourceAuthorityGraphId'>;
export type ViralMonitorId = Brand<string, 'ViralMonitorId'>;
export type ViralRadarItemId = Brand<string, 'ViralRadarItemId'>;
export type ViralGeneId = Brand<string, 'ViralGeneId'>;
export type ViralTaskId = Brand<string, 'ViralTaskId'>;
export type ViralDraftId = Brand<string, 'ViralDraftId'>;
export type ViralApprovalId = Brand<string, 'ViralApprovalId'>;
export type ViralAudioTrackId = Brand<string, 'ViralAudioTrackId'>;
export type ViralRenderJobId = Brand<string, 'ViralRenderJobId'>;
export type ViralPublishItemId = Brand<string, 'ViralPublishItemId'>;
export type ViralAssetReservationId = Brand<string, 'ViralAssetReservationId'>;
export type ViralTrialPublishLedgerId = Brand<string, 'ViralTrialPublishLedgerId'>;
export type ViralMetricsSnapshotId = Brand<string, 'ViralMetricsSnapshotId'>;
export type ViralMetricsSyncBaselineId = Brand<string, 'ViralMetricsSyncBaselineId'>;
export type ViralReconcileAuditId = Brand<string, 'ViralReconcileAuditId'>;
export type ViralWorkId = Brand<string, 'ViralWorkId'>;
export type WecomConnectionId = Brand<string, 'WecomConnectionId'>;
export type WecomKfAccountId = Brand<string, 'WecomKfAccountId'>;
export type WecomMemberId = Brand<string, 'WecomMemberId'>;
export type WecomCorpTagId = Brand<string, 'WecomCorpTagId'>;
export type WecomTagMappingId = Brand<string, 'WecomTagMappingId'>;
export type WecomChannelEntryId = Brand<string, 'WecomChannelEntryId'>;
export type WecomContactIdentityId = Brand<string, 'WecomContactIdentityId'>;
export type WecomSessionId = Brand<string, 'WecomSessionId'>;
export type WecomMessageId = Brand<string, 'WecomMessageId'>;
export type WecomActionJobId = Brand<string, 'WecomActionJobId'>;
export type WecomContactSyncRunId = Brand<string, 'WecomContactSyncRunId'>;
export type WecomWakeupCampaignId = Brand<string, 'WecomWakeupCampaignId'>;
export type WecomWakeupDispatchId = Brand<string, 'WecomWakeupDispatchId'>;
export type WecomWakeupRecipientId = Brand<string, 'WecomWakeupRecipientId'>;
export type WecomMomentsTaskId = Brand<string, 'WecomMomentsTaskId'>;
export type WecomFeedbackInsightId = Brand<string, 'WecomFeedbackInsightId'>;
export type WecomDomainVerificationId = Brand<string, 'WecomDomainVerificationId'>;
export type WecomSidebarAiUsageId = Brand<string, 'WecomSidebarAiUsageId'>;
export type WecomSidebarEventId = Brand<string, 'WecomSidebarEventId'>;
export type WecomGroupId = Brand<string, 'WecomGroupId'>;
export type WecomGroupMemberId = Brand<string, 'WecomGroupMemberId'>;
export type WecomGroupWelcomeTemplateId = Brand<string, 'WecomGroupWelcomeTemplateId'>;
export type WecomGroupBroadcastId = Brand<string, 'WecomGroupBroadcastId'>;
export type WecomGroupBroadcastDispatchId = Brand<string, 'WecomGroupBroadcastDispatchId'>;
export type WecomGroupBroadcastTargetId = Brand<string, 'WecomGroupBroadcastTargetId'>;
export type CommentScanBatchId = Brand<string, 'CommentScanBatchId'>;
export type CommentLeadItemId = Brand<string, 'CommentLeadItemId'>;
export type CommentMiningPrefId = Brand<string, 'CommentMiningPrefId'>;
export type MapQuotaLedgerId = Brand<string, 'MapQuotaLedgerId'>;
export type MapSearchBatchId = Brand<string, 'MapSearchBatchId'>;
export type MapPoiRadarSnapshotId = Brand<string, 'MapPoiRadarSnapshotId'>;
export type WecomGroupOwnerDailyStatId = Brand<string, 'WecomGroupOwnerDailyStatId'>;
export type DashboardPinId = Brand<string, 'DashboardPinId'>;
export type LegalContractReviewId = Brand<string, 'LegalContractReviewId'>;
export type LegalContractDiffId = Brand<string, 'LegalContractDiffId'>;
export type LegalCompanyCheckId = Brand<string, 'LegalCompanyCheckId'>;
export type LegalMarketingAuditId = Brand<string, 'LegalMarketingAuditId'>;
export type LegalDisputeCaseId = Brand<string, 'LegalDisputeCaseId'>;
export type LegalContractLedgerId = Brand<string, 'LegalContractLedgerId'>;
export type LegalLedgerNodeId = Brand<string, 'LegalLedgerNodeId'>;
export type LegalTemplateDraftId = Brand<string, 'LegalTemplateDraftId'>;
export type LegalPlaybookRuleId = Brand<string, 'LegalPlaybookRuleId'>;

/** 平台级合规审计与内部模型调用统一使用的平台租户 ID 常量 */
export const PLATFORM_TENANT_ID = 'tn_platform' as TenantId;

/** 无登录态系统支付/退款回调及定时关单任务专用审计操作人 ID */
export const SYSTEM_PAYMENT_ACTOR_ID = 'usr_system_payment' as UserId;

/** 独立积分中心后台守护扫表与对账自愈任务专用审计操作人 ID */
export const SYSTEM_CREDIT_ACTOR_ID = 'usr_system_credit' as UserId;

/** 订阅中心后台守护扫表与状态跃迁任务专用审计操作人 ID */
export const SYSTEM_SUBSCRIPTION_ACTOR_ID = 'usr_system_subscription' as UserId;

/** GEO 公开名片页留资系统入池专用审计操作人 ID */
export const SYSTEM_GEO_LEAD_USER_ID = 'usr_system_geo_lead' as UserId;

/**
 * 构造带前缀校验的 Zod Branded ID Schema：
 * 在入口校验阶段即完成类型收窄，杜绝业务层滥用 `as TenantId` 强转
 */
export function brandedIdSchema<T extends string>(
  prefix: string,
  label = '业务 ID',
): z.ZodType<T, z.ZodTypeDef, string> {
  return z
    .string()
    .trim()
    .min(prefix.length + 2, `${label}格式无效`)
    .startsWith(`${prefix}_`, `${label}必须以 ${prefix}_ 开头`)
    .transform((val) => val as T);
}

export const TenantIdSchema = brandedIdSchema<TenantId>('tn', '租户 ID');
export const StoreIdSchema = brandedIdSchema<StoreId>('st', '门店 ID');
export const UserIdSchema = brandedIdSchema<UserId>('usr', '用户 ID');
export const KybIdSchema = brandedIdSchema<KybId>('kyb', 'KYB 认证 ID');
export const KybAttemptIdSchema = brandedIdSchema<KybAttemptId>('kyba', 'KYB 尝试流水 ID');
export const FileIdSchema = brandedIdSchema<FileId>('file', '文件 ID');
export const FileParseCacheIdSchema = brandedIdSchema<FileParseCacheId>('fpc', '文件解析缓存 ID');
export const SubscriptionIdSchema = brandedIdSchema<SubscriptionId>('sub', '订阅 ID');
export const SubscriptionCreditScheduleIdSchema = brandedIdSchema<SubscriptionCreditScheduleId>('sgs', '按月发分计划 ID');
export const SubscriptionCreditCarryoverIdSchema = brandedIdSchema<SubscriptionCreditCarryoverId>('scr', '月赠积分结转记录 ID');
export const SubscriptionRefundRecordIdSchema = brandedIdSchema<SubscriptionRefundRecordId>('srf', '订阅退款记录 ID');
export const BucketIdSchema = brandedIdSchema<BucketId>('bkt', '积分桶 ID');
export const LedgerIdSchema = brandedIdSchema<LedgerId>('ldg', '流水 ID');
export const LedgerAllocationIdSchema = brandedIdSchema<LedgerAllocationId>('alc', '流水分摊明细 ID');
export const HoldIdSchema = brandedIdSchema<HoldId>('hld', '预冻结 ID');
export const TraceIdSchema = brandedIdSchema<TraceId>('trc', '链路追踪 ID');
export const TeamInviteIdSchema = brandedIdSchema<TeamInviteId>('inv', '邀请链接 ID');
export const TeamJoinRequestIdSchema = brandedIdSchema<TeamJoinRequestId>('req', '加入申请 ID');
/** 订单号格式正则：新格式 LS + 14位时间 + 6~12位防重码，同时向后兼容历史 ord_ 格式 */
const ORDER_ID_PATTERN = /^(?:LS\d{14}[A-Z0-9]{6,12}|ord_[a-zA-Z0-9_-]{2,64})$/;

export const OrderIdSchema: z.ZodType<OrderId, z.ZodTypeDef, string> = z
  .string()
  .trim()
  .refine((val) => ORDER_ID_PATTERN.test(val), '订单号格式无效')
  .transform((val) => val as OrderId);
export const PaymentTransactionIdSchema = brandedIdSchema<PaymentTransactionId>('pay', '支付交易 ID');
export const RefundOrderIdSchema = brandedIdSchema<RefundOrderId>('rfd', '退款单 ID');
export const CatalogSkuIdSchema = brandedIdSchema<CatalogSkuId>('sku', '商品 SKU ID');
export const CatalogSkuVersionIdSchema = brandedIdSchema<CatalogSkuVersionId>('skuv', '商品版本快照 ID');
export const PricingMeterIdSchema = brandedIdSchema<PricingMeterId>('mtr', '计量规则 ID');
export const PricingMeterVersionIdSchema = brandedIdSchema<PricingMeterVersionId>('mtrv', '计量规则快照 ID');
export const ComplianceDictIdSchema = brandedIdSchema<ComplianceDictId>('cdict', '合规词库 ID');
export const ComplianceWordIdSchema = brandedIdSchema<ComplianceWordId>('cword', '合规词条 ID');
export const CompliancePolicyIdSchema = brandedIdSchema<CompliancePolicyId>('cpol', '合规策略 ID');
export const RewriteCandidateIdSchema = brandedIdSchema<RewriteCandidateId>('crwc', '改写候选词 ID');
export const SurfaceIdSchema = brandedIdSchema<SurfaceId>('sfc', 'A2UI 画布 ID');
export const HitlApprovalIdSchema = brandedIdSchema<HitlApprovalId>('hitl', '人工审批单 ID');
export const HandoffIdSchema = brandedIdSchema<HandoffId>('hnd', '跨 Agent 交接单 ID');
export const SessionIdSchema = brandedIdSchema<SessionId>('ses', '会话 ID');
export const AgentThreadIdSchema = brandedIdSchema<AgentThreadId>('athr', 'Agent 对话分支 ID');
export const AgentTurnIdSchema = brandedIdSchema<AgentTurnId>('atrn', 'Agent 持久任务 Turn ID');
export const AgentDelegationIdSchema = brandedIdSchema<AgentDelegationId>('dlg', 'Agent 子任务委派 ID');
export const AgentEventIdSchema = brandedIdSchema<AgentEventId>('aevt', 'Agent 事实事件 ID');
export const AgentLedgerEntryIdSchema = brandedIdSchema<AgentLedgerEntryId>('aldg', 'Agent 执行账本 ID');
export const AgentThreadStateIdSchema = brandedIdSchema<AgentThreadStateId>('atst', 'Agent 业务白板 ID');
export const AgentRunIdSchema = brandedIdSchema<AgentRunId>('arun', 'Agent 运行 ID');
export const AgentPresetIdSchema = brandedIdSchema<AgentPresetId>('aprs', '数字员工 Preset ID');
export const AgentPresetVersionIdSchema = brandedIdSchema<AgentPresetVersionId>('aprsv', '数字员工版本 ID');
export const AgentSkillIdSchema = brandedIdSchema<AgentSkillId>('askl', '数字员工技能 ID');
export const TenantAgentBindingIdSchema = brandedIdSchema<TenantAgentBindingId>('abind', '租户员工能力绑定 ID');
export const TenantAgentMemoryIdSchema = brandedIdSchema<TenantAgentMemoryId>('amem', '租户偏好记忆 ID');
export const ModelProviderIdSchema = brandedIdSchema<ModelProviderId>('mprv', '模型渠道 ID');
export const ModelAssetIdSchema = brandedIdSchema<ModelAssetId>('mmod', '模型资产 ID');
export const ModelRoutingProfileIdSchema = brandedIdSchema<ModelRoutingProfileId>('mprf', '路由策略 ID');
export const ModelInvocationLogIdSchema = brandedIdSchema<ModelInvocationLogId>('minv', '模型调用日志 ID');
export const ModelAsyncJobIdSchema = brandedIdSchema<ModelAsyncJobId>('majob', '异步模型作业 ID');
export const KbIdSchema = brandedIdSchema<KbId>('kb', '知识库 ID');
export const KbMountIdSchema = brandedIdSchema<KbMountId>('kbm', '平台知识库挂载 ID');
export const KbDocumentIdSchema = brandedIdSchema<KbDocumentId>('kbd', '知识库文档 ID');
export const KbParentChunkIdSchema = brandedIdSchema<KbParentChunkId>('kbp', '知识库父切片 ID');
export const KbChildChunkIdSchema = brandedIdSchema<KbChildChunkId>('kbc', '知识库子切片 ID');
export const KbChunkVectorIdSchema = brandedIdSchema<KbChunkVectorId>('kbv', '知识库向量 ID');
export const AssetIdSchema = brandedIdSchema<AssetId>('ast', '素材 ID');
export const KbChunkAssetIdSchema = brandedIdSchema<KbChunkAssetId>('kba', '知识库媒体资产 ID');
export const KbReindexJobIdSchema = brandedIdSchema<KbReindexJobId>('kbr', '知识库重建任务 ID');
export const KbSearchLogIdSchema = brandedIdSchema<KbSearchLogId>('kbl', '知识库检索日志 ID');
export const ConnectorIdSchema = brandedIdSchema<ConnectorId>('conn', '连接器 ID');
export const ConnectorInstallIdSchema = brandedIdSchema<ConnectorInstallId>('cinst', '连接器安装记录 ID');
export const ConnectorCredentialIdSchema = brandedIdSchema<ConnectorCredentialId>('ccred', '连接器凭证 ID');
export const ConnectorAuthRequestIdSchema = brandedIdSchema<ConnectorAuthRequestId>('cauth', '连接器授权挂起请求 ID');
export const ConnectorAuditIdSchema = brandedIdSchema<ConnectorAuditId>('caud', '连接器调用审计 ID');
export const ProactiveRoutineIdSchema = brandedIdSchema<ProactiveRoutineId>('prtn', '主动托管任务 ID');
export const ProactiveRoutineRunIdSchema = brandedIdSchema<ProactiveRoutineRunId>('prun', '主动托管执行记录 ID');
export const ProactiveBroadcastItemIdSchema = brandedIdSchema<ProactiveBroadcastItemId>('pbc', '管家播报条目 ID');
export const ProactiveQuietAlertBufferIdSchema = brandedIdSchema<ProactiveQuietAlertBufferId>('pqbf', '静默异常暂存 ID');
export const LeadIdSchema = brandedIdSchema<LeadId>('ld', '线索 ID');
export const LeadTouchpointIdSchema = brandedIdSchema<LeadTouchpointId>('ltp', '线索触点 ID');
export const LeadActivityIdSchema = brandedIdSchema<LeadActivityId>('lac', '线索活动 ID');
export const LeadAttributionRuleIdSchema = brandedIdSchema<LeadAttributionRuleId>('lar', '归因规则 ID');
export const LeadRoutingConfigIdSchema = brandedIdSchema<LeadRoutingConfigId>('lrc', '线索路由配置 ID');
export const DesktopDeviceIdSchema = brandedIdSchema<DesktopDeviceId>('ddev', '桌面设备 ID');
export const DesktopSlotIdSchema = brandedIdSchema<DesktopSlotId>('dslot', '桌面槽位 ID');
export const DesktopExecutionIdSchema = brandedIdSchema<DesktopExecutionId>('dexec', '桌面端执行 ID');
export const DesktopAssetFolderIdSchema = brandedIdSchema<DesktopAssetFolderId>('dfld', '桌面授权目录 ID');
export const DesktopAssetSyncBatchIdSchema = brandedIdSchema<DesktopAssetSyncBatchId>('dsync', '桌面素材同步批次 ID');
export const GeoMonthlyQuotaIdSchema = brandedIdSchema<GeoMonthlyQuotaId>('gmq', 'GEO 月度配额 ID');
export const GeoKeywordIdSchema = brandedIdSchema<GeoKeywordId>('gkw', 'GEO 意图词 ID');
export const GeoProbeRunIdSchema = brandedIdSchema<GeoProbeRunId>('gpr', 'GEO 探针批次 ID');
export const GeoProbeResultIdSchema = brandedIdSchema<GeoProbeResultId>('gpres', 'GEO 探针结果 ID');
export const GeoAnchorPageIdSchema = brandedIdSchema<GeoAnchorPageId>('gap', 'GEO 托管名片页 ID');
export const GeoAnchorSlugRedirectIdSchema = brandedIdSchema<GeoAnchorSlugRedirectId>('gsr', 'GEO 路径重定向 ID');
export const GeoSyndicateContentIdSchema = brandedIdSchema<GeoSyndicateContentId>('gsc', 'GEO 寄生分发稿件 ID');
export const GeoSyndicateBatchIdSchema = brandedIdSchema<GeoSyndicateBatchId>('gbatch', 'GEO 一稿多态批次 ID');
export const GeoPoiAuditIdSchema = brandedIdSchema<GeoPoiAuditId>('gpia', 'GEO POI 核查 ID');
export const GeoSourceAuthorityGraphIdSchema = brandedIdSchema<GeoSourceAuthorityGraphId>('gsag', 'GEO 信源图谱 ID');
export const ViralMonitorIdSchema = brandedIdSchema<ViralMonitorId>('vmon', '追爆监控配置 ID');
export const ViralRadarItemIdSchema = brandedIdSchema<ViralRadarItemId>('vrad', '爆款雷达条目 ID');
export const ViralGeneIdSchema = brandedIdSchema<ViralGeneId>('vgen', '爆款基因 ID');
export const ViralTaskIdSchema = brandedIdSchema<ViralTaskId>('vtsk', '追爆任务 ID');
export const ViralDraftIdSchema = brandedIdSchema<ViralDraftId>('vdft', '追爆草稿 ID');
export const ViralApprovalIdSchema = brandedIdSchema<ViralApprovalId>('vapp', '追爆审批单 ID');
export const ViralAudioTrackIdSchema = brandedIdSchema<ViralAudioTrackId>('vaud', '追爆音轨缓存 ID');
export const ViralRenderJobIdSchema = brandedIdSchema<ViralRenderJobId>('vrnd', '追爆视频渲染任务 ID');
export const ViralPublishItemIdSchema = brandedIdSchema<ViralPublishItemId>('vpub', '追爆发布明细 ID');
export const ViralAssetReservationIdSchema = brandedIdSchema<ViralAssetReservationId>('vres', '追爆素材占位 ID');
export const ViralTrialPublishLedgerIdSchema = brandedIdSchema<ViralTrialPublishLedgerId>('vtpl', '体验版发布预占流水 ID');
export const ViralMetricsSnapshotIdSchema = brandedIdSchema<ViralMetricsSnapshotId>('vmts', '追爆互动快照 ID');
export const LegalContractReviewIdSchema = brandedIdSchema<LegalContractReviewId>('lcr', '合同审查 ID');
export const LegalContractDiffIdSchema = brandedIdSchema<LegalContractDiffId>('lcd', '防篡改比对 ID');
export const LegalCompanyCheckIdSchema = brandedIdSchema<LegalCompanyCheckId>('lcc', '合作方背调 ID');
export const LegalMarketingAuditIdSchema = brandedIdSchema<LegalMarketingAuditId>('lma', '营销合规留痕 ID');
export const LegalDisputeCaseIdSchema = brandedIdSchema<LegalDisputeCaseId>('ldc', '法务研判档案 ID');
export const LegalContractLedgerIdSchema = brandedIdSchema<LegalContractLedgerId>('lcl', '合同履约台账 ID');
export const LegalLedgerNodeIdSchema = brandedIdSchema<LegalLedgerNodeId>('lln', '合同履约节点 ID');
export const LegalTemplateDraftIdSchema = brandedIdSchema<LegalTemplateDraftId>('ltd', '模板起草档案 ID');
export const LegalPlaybookRuleIdSchema = brandedIdSchema<LegalPlaybookRuleId>('lpb', '企业法务底线 ID');
export const ViralMetricsSyncBaselineIdSchema = brandedIdSchema<ViralMetricsSyncBaselineId>('vmsb', '追爆指标冲正基线 ID');
export const ViralReconcileAuditIdSchema = brandedIdSchema<ViralReconcileAuditId>('vrec', '追爆核实审计 ID');
export const ViralWorkIdSchema = brandedIdSchema<ViralWorkId>('vwrk', '追爆归因作品 ID');
export const WecomConnectionIdSchema = brandedIdSchema<WecomConnectionId>('wconn', '企微连接 ID');
export const WecomKfAccountIdSchema = brandedIdSchema<WecomKfAccountId>('wkf', '微信客服账号 ID');
export const WecomMemberIdSchema = brandedIdSchema<WecomMemberId>('wmem', '企微成员 ID');
export const WecomCorpTagIdSchema = brandedIdSchema<WecomCorpTagId>('wtag', '企微企业标签 ID');
export const WecomTagMappingIdSchema = brandedIdSchema<WecomTagMappingId>('wtmap', '企微标签映射 ID');
export const WecomChannelEntryIdSchema = brandedIdSchema<WecomChannelEntryId>('wce', '企微活码或客服入口 ID');
export const WecomContactIdentityIdSchema = brandedIdSchema<WecomContactIdentityId>('wcid', '企微客户身份 ID');
export const WecomSessionIdSchema = brandedIdSchema<WecomSessionId>('wsess', '企微私域会话 ID');
export const WecomMessageIdSchema = brandedIdSchema<WecomMessageId>('wmsg', '企微私域消息 ID');
export const WecomActionJobIdSchema = brandedIdSchema<WecomActionJobId>('wajob', '企微持久任务 ID');
export const WecomContactSyncRunIdSchema = brandedIdSchema<WecomContactSyncRunId>('wcsync', '企微存量同步批次 ID');
export const WecomWakeupCampaignIdSchema = brandedIdSchema<WecomWakeupCampaignId>('wwcamp', '企微沉默唤醒方案 ID');
export const WecomWakeupDispatchIdSchema = brandedIdSchema<WecomWakeupDispatchId>('wwdisp', '企微沉默唤醒派发子任务 ID');
export const WecomWakeupRecipientIdSchema = brandedIdSchema<WecomWakeupRecipientId>('wwrcpt', '企微沉默唤醒接收人明细 ID');
export const WecomMomentsTaskIdSchema = brandedIdSchema<WecomMomentsTaskId>('wmom', '企微朋友圈任务 ID');
export const WecomFeedbackInsightIdSchema = brandedIdSchema<WecomFeedbackInsightId>('wfbk', '企微私域盲区洞察 ID');
export const WecomDomainVerificationIdSchema = brandedIdSchema<WecomDomainVerificationId>('wdv', '企微侧边栏域名校验文件 ID');
export const WecomSidebarAiUsageIdSchema = brandedIdSchema<WecomSidebarAiUsageId>('wsau', '企微侧边栏月度 AI 用量 ID');
export const WecomSidebarEventIdSchema = brandedIdSchema<WecomSidebarEventId>('wsev', '企微侧边栏助攻事件 ID');
export const WecomGroupIdSchema = brandedIdSchema<WecomGroupId>('wgrp', '企微客户群 ID');
export const WecomGroupMemberIdSchema = brandedIdSchema<WecomGroupMemberId>('wgmb', '企微客户群成员 ID');
export const WecomGroupWelcomeTemplateIdSchema = brandedIdSchema<WecomGroupWelcomeTemplateId>('wgwt', '企微入群欢迎语模板 ID');
export const WecomGroupBroadcastIdSchema = brandedIdSchema<WecomGroupBroadcastId>('wgb', '企微客户群群发主单 ID');
export const WecomGroupBroadcastDispatchIdSchema = brandedIdSchema<WecomGroupBroadcastDispatchId>('wgbd', '企微客户群群发派发单 ID');
export const WecomGroupBroadcastTargetIdSchema = brandedIdSchema<WecomGroupBroadcastTargetId>('wgbt', '企微客户群群发目标群回执 ID');
export const WecomGroupOwnerDailyStatIdSchema = brandedIdSchema<WecomGroupOwnerDailyStatId>('wgds', '企微客户群群主日统计 ID');
export const CommentScanBatchIdSchema = brandedIdSchema<CommentScanBatchId>('cmtb', '公域评论巡检批次 ID');
export const CommentLeadItemIdSchema = brandedIdSchema<CommentLeadItemId>('cmti', '公域评论线索明细 ID');
export const CommentMiningPrefIdSchema = brandedIdSchema<CommentMiningPrefId>('cmtp', '公域评论挖掘偏好 ID');
export const MapQuotaLedgerIdSchema = brandedIdSchema<MapQuotaLedgerId>('mmq', '地图拓客配额账本 ID');
export const MapSearchBatchIdSchema = brandedIdSchema<MapSearchBatchId>('msb', '地图找客批次 ID');
export const MapPoiRadarSnapshotIdSchema = brandedIdSchema<MapPoiRadarSnapshotId>('mpr', '门店 POI 竞品雷达快照 ID');
export const DashboardPinIdSchema = brandedIdSchema<DashboardPinId>('dpv', '驾驶舱固定视角 ID');

/**
 * 生成带业务前缀的全局唯一 ID（时间有序前缀 + 随机熵）
 * 禁止向外暴露数据库自增整型主键
 */
export function createPrefixedId<T extends string>(prefix: string): T {
  const ts = Date.now().toString(36);
  const rand = bytesToHex(getRandomBytes(8));
  return `${prefix}_${ts}${rand}` as T;
}

const ORDER_NONCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/**
 * 生成面向商业化对账的灵枢订单号：
 * LS（产品前缀）+ 14 位东八区格式化时间 YYYYMMDDHHmmss + 6 位高熵防重随机码（去除 0/O/1/I 易混淆字符）
 * 示例：LS20261204122706K8P4M9（总长 22 位，<= 32 字符兼容各支付渠道）
 */
export function createOrderNo(now: Date = new Date()): OrderId {
  const cst = new Date(now.getTime() + 8 * 60 * 60_000);
  const ts = [
    cst.getUTCFullYear(),
    String(cst.getUTCMonth() + 1).padStart(2, '0'),
    String(cst.getUTCDate()).padStart(2, '0'),
    String(cst.getUTCHours()).padStart(2, '0'),
    String(cst.getUTCMinutes()).padStart(2, '0'),
    String(cst.getUTCSeconds()).padStart(2, '0'),
  ].join('');
  const bytes = getRandomBytes(6);
  let nonce = '';
  for (let i = 0; i < 6; i++) {
    nonce += ORDER_NONCE_ALPHABET[bytes[i]! & 31]!;
  }
  return `LS${ts}${nonce}` as OrderId;
}

export const IdFactory = {
  tenant: () => createPrefixedId<TenantId>('tn'),
  store: () => createPrefixedId<StoreId>('st'),
  user: () => createPrefixedId<UserId>('usr'),
  kyb: () => createPrefixedId<KybId>('kyb'),
  kybAttempt: () => createPrefixedId<KybAttemptId>('kyba'),
  file: () => createPrefixedId<FileId>('file'),
  fileParseCache: () => createPrefixedId<FileParseCacheId>('fpc'),
  subscription: () => createPrefixedId<SubscriptionId>('sub'),
  subscriptionCreditSchedule: () => createPrefixedId<SubscriptionCreditScheduleId>('sgs'),
  subscriptionCreditCarryover: () => createPrefixedId<SubscriptionCreditCarryoverId>('scr'),
  subscriptionRefundRecord: () => createPrefixedId<SubscriptionRefundRecordId>('srf'),
  bucket: () => createPrefixedId<BucketId>('bkt'),
  ledger: () => createPrefixedId<LedgerId>('ldg'),
  ledgerAllocation: () => createPrefixedId<LedgerAllocationId>('alc'),
  hold: () => createPrefixedId<HoldId>('hld'),
  trace: () => createPrefixedId<TraceId>('trc'),
  teamInvite: () => createPrefixedId<TeamInviteId>('inv'),
  teamJoinRequest: () => createPrefixedId<TeamJoinRequestId>('req'),
  order: () => createOrderNo(),
  paymentTx: () => createPrefixedId<PaymentTransactionId>('pay'),
  refundOrder: () => createPrefixedId<RefundOrderId>('rfd'),
  catalogSku: () => createPrefixedId<CatalogSkuId>('sku'),
  catalogSkuVersion: () => createPrefixedId<CatalogSkuVersionId>('skuv'),
  pricingMeter: () => createPrefixedId<PricingMeterId>('mtr'),
  pricingMeterVersion: () => createPrefixedId<PricingMeterVersionId>('mtrv'),
  complianceDict: () => createPrefixedId<ComplianceDictId>('cdict'),
  complianceWord: () => createPrefixedId<ComplianceWordId>('cword'),
  compliancePolicy: () => createPrefixedId<CompliancePolicyId>('cpol'),
  rewriteCandidate: () => createPrefixedId<RewriteCandidateId>('crwc'),
  surface: () => createPrefixedId<SurfaceId>('sfc'),
  hitlApproval: () => createPrefixedId<HitlApprovalId>('hitl'),
  handoff: () => createPrefixedId<HandoffId>('hnd'),
  session: () => createPrefixedId<SessionId>('ses'),
  agentThread: () => createPrefixedId<AgentThreadId>('athr'),
  agentTurn: () => createPrefixedId<AgentTurnId>('atrn'),
  agentDelegation: () => createPrefixedId<AgentDelegationId>('dlg'),
  agentEvent: () => createPrefixedId<AgentEventId>('aevt'),
  agentLedgerEntry: () => createPrefixedId<AgentLedgerEntryId>('aldg'),
  agentThreadState: () => createPrefixedId<AgentThreadStateId>('atst'),
  agentRun: () => createPrefixedId<AgentRunId>('arun'),
  agentPreset: () => createPrefixedId<AgentPresetId>('aprs'),
  agentPresetVersion: () => createPrefixedId<AgentPresetVersionId>('aprsv'),
  agentSkill: () => createPrefixedId<AgentSkillId>('askl'),
  tenantAgentBinding: () => createPrefixedId<TenantAgentBindingId>('abind'),
  tenantAgentMemory: () => createPrefixedId<TenantAgentMemoryId>('amem'),
  modelProvider: () => createPrefixedId<ModelProviderId>('mprv'),
  modelAsset: () => createPrefixedId<ModelAssetId>('mmod'),
  modelRoutingProfile: () => createPrefixedId<ModelRoutingProfileId>('mprf'),
  modelInvocation: () => createPrefixedId<ModelInvocationLogId>('minv'),
  modelAsyncJob: () => createPrefixedId<ModelAsyncJobId>('majob'),
  kb: () => createPrefixedId<KbId>('kb'),
  kbMount: () => createPrefixedId<KbMountId>('kbm'),
  kbDocument: () => createPrefixedId<KbDocumentId>('kbd'),
  kbParentChunk: () => createPrefixedId<KbParentChunkId>('kbp'),
  kbChildChunk: () => createPrefixedId<KbChildChunkId>('kbc'),
  kbChunkVector: () => createPrefixedId<KbChunkVectorId>('kbv'),
  asset: () => createPrefixedId<AssetId>('ast'),
  kbChunkAsset: () => createPrefixedId<KbChunkAssetId>('kba'),
  kbReindexJob: () => createPrefixedId<KbReindexJobId>('kbr'),
  kbSearchLog: () => createPrefixedId<KbSearchLogId>('kbl'),
  connector: () => createPrefixedId<ConnectorId>('conn'),
  connectorInstall: () => createPrefixedId<ConnectorInstallId>('cinst'),
  connectorCredential: () => createPrefixedId<ConnectorCredentialId>('ccred'),
  connectorAuthRequest: () => createPrefixedId<ConnectorAuthRequestId>('cauth'),
  connectorAudit: () => createPrefixedId<ConnectorAuditId>('caud'),
  proactiveRoutine: () => createPrefixedId<ProactiveRoutineId>('prtn'),
  proactiveRoutineRun: () => createPrefixedId<ProactiveRoutineRunId>('prun'),
  proactiveBroadcastItem: () => createPrefixedId<ProactiveBroadcastItemId>('pbc'),
  proactiveQuietAlertBuffer: () => createPrefixedId<ProactiveQuietAlertBufferId>('pqbf'),
  lead: () => createPrefixedId<LeadId>('ld'),
  leadTouchpoint: () => createPrefixedId<LeadTouchpointId>('ltp'),
  leadActivity: () => createPrefixedId<LeadActivityId>('lac'),
  leadAttributionRule: () => createPrefixedId<LeadAttributionRuleId>('lar'),
  leadRoutingConfig: () => createPrefixedId<LeadRoutingConfigId>('lrc'),
  desktopDevice: () => createPrefixedId<DesktopDeviceId>('ddev'),
  desktopSlot: () => createPrefixedId<DesktopSlotId>('dslot'),
  desktopExecution: () => createPrefixedId<DesktopExecutionId>('dexec'),
  desktopAssetFolder: () => createPrefixedId<DesktopAssetFolderId>('dfld'),
  desktopAssetSyncBatch: () => createPrefixedId<DesktopAssetSyncBatchId>('dsync'),
  geoMonthlyQuota: () => createPrefixedId<GeoMonthlyQuotaId>('gmq'),
  geoKeyword: () => createPrefixedId<GeoKeywordId>('gkw'),
  geoProbeRun: () => createPrefixedId<GeoProbeRunId>('gpr'),
  geoProbeResult: () => createPrefixedId<GeoProbeResultId>('gpres'),
  geoAnchorPage: () => createPrefixedId<GeoAnchorPageId>('gap'),
  geoAnchorSlugRedirect: () => createPrefixedId<GeoAnchorSlugRedirectId>('gsr'),
  geoSyndicateContent: () => createPrefixedId<GeoSyndicateContentId>('gsc'),
  geoSyndicateBatch: () => createPrefixedId<GeoSyndicateBatchId>('gbatch'),
  geoPoiAudit: () => createPrefixedId<GeoPoiAuditId>('gpia'),
  geoSourceAuthorityGraph: () => createPrefixedId<GeoSourceAuthorityGraphId>('gsag'),
  viralMonitor: () => createPrefixedId<ViralMonitorId>('vmon'),
  viralRadarItem: () => createPrefixedId<ViralRadarItemId>('vrad'),
  viralGene: () => createPrefixedId<ViralGeneId>('vgen'),
  viralTask: () => createPrefixedId<ViralTaskId>('vtsk'),
  viralDraft: () => createPrefixedId<ViralDraftId>('vdft'),
  viralApproval: () => createPrefixedId<ViralApprovalId>('vapp'),
  viralAudioTrack: () => createPrefixedId<ViralAudioTrackId>('vaud'),
  viralRenderJob: () => createPrefixedId<ViralRenderJobId>('vrnd'),
  viralPublishItem: () => createPrefixedId<ViralPublishItemId>('vpub'),
  viralAssetReservation: () => createPrefixedId<ViralAssetReservationId>('vres'),
  viralTrialPublishLedger: () => createPrefixedId<ViralTrialPublishLedgerId>('vtpl'),
  viralMetricsSnapshot: () => createPrefixedId<ViralMetricsSnapshotId>('vmts'),
  viralMetricsSyncBaseline: () => createPrefixedId<ViralMetricsSyncBaselineId>('vmsb'),
  viralReconcileAudit: () => createPrefixedId<ViralReconcileAuditId>('vrec'),
  viralWork: () => createPrefixedId<ViralWorkId>('vwrk'),
  wecomConnection: () => createPrefixedId<WecomConnectionId>('wconn'),
  wecomKfAccount: () => createPrefixedId<WecomKfAccountId>('wkf'),
  wecomMember: () => createPrefixedId<WecomMemberId>('wmem'),
  wecomCorpTag: () => createPrefixedId<WecomCorpTagId>('wtag'),
  wecomTagMapping: () => createPrefixedId<WecomTagMappingId>('wtmap'),
  wecomChannelEntry: () => createPrefixedId<WecomChannelEntryId>('wce'),
  wecomContactIdentity: () => createPrefixedId<WecomContactIdentityId>('wcid'),
  wecomSession: () => createPrefixedId<WecomSessionId>('wsess'),
  wecomMessage: () => createPrefixedId<WecomMessageId>('wmsg'),
  wecomActionJob: () => createPrefixedId<WecomActionJobId>('wajob'),
  wecomContactSyncRun: () => createPrefixedId<WecomContactSyncRunId>('wcsync'),
  wecomWakeupCampaign: () => createPrefixedId<WecomWakeupCampaignId>('wwcamp'),
  wecomWakeupDispatch: () => createPrefixedId<WecomWakeupDispatchId>('wwdisp'),
  wecomWakeupRecipient: () => createPrefixedId<WecomWakeupRecipientId>('wwrcpt'),
  wecomMomentsTask: () => createPrefixedId<WecomMomentsTaskId>('wmom'),
  wecomFeedbackInsight: () => createPrefixedId<WecomFeedbackInsightId>('wfbk'),
  wecomDomainVerification: () => createPrefixedId<WecomDomainVerificationId>('wdv'),
  wecomSidebarAiUsage: () => createPrefixedId<WecomSidebarAiUsageId>('wsau'),
  wecomSidebarEvent: () => createPrefixedId<WecomSidebarEventId>('wsev'),
  wecomGroup: () => createPrefixedId<WecomGroupId>('wgrp'),
  wecomGroupMember: () => createPrefixedId<WecomGroupMemberId>('wgmb'),
  wecomGroupWelcomeTemplate: () => createPrefixedId<WecomGroupWelcomeTemplateId>('wgwt'),
  wecomGroupBroadcast: () => createPrefixedId<WecomGroupBroadcastId>('wgb'),
  wecomGroupBroadcastDispatch: () => createPrefixedId<WecomGroupBroadcastDispatchId>('wgbd'),
  wecomGroupBroadcastTarget: () => createPrefixedId<WecomGroupBroadcastTargetId>('wgbt'),
  wecomGroupOwnerDailyStat: () => createPrefixedId<WecomGroupOwnerDailyStatId>('wgds'),
  commentScanBatch: () => createPrefixedId<CommentScanBatchId>('cmtb'),
  commentLeadItem: () => createPrefixedId<CommentLeadItemId>('cmti'),
  commentMiningPref: () => createPrefixedId<CommentMiningPrefId>('cmtp'),
  mapQuotaLedger: () => createPrefixedId<MapQuotaLedgerId>('mmq'),
  mapSearchBatch: () => createPrefixedId<MapSearchBatchId>('msb'),
  mapPoiRadarSnapshot: () => createPrefixedId<MapPoiRadarSnapshotId>('mpr'),
  dashboardPin: () => createPrefixedId<DashboardPinId>('dpv'),
  legalContractReview: () => createPrefixedId<LegalContractReviewId>('lcr'),
  legalContractDiff: () => createPrefixedId<LegalContractDiffId>('lcd'),
  legalCompanyCheck: () => createPrefixedId<LegalCompanyCheckId>('lcc'),
  legalMarketingAudit: () => createPrefixedId<LegalMarketingAuditId>('lma'),
  legalDisputeCase: () => createPrefixedId<LegalDisputeCaseId>('ldc'),
  legalContractLedger: () => createPrefixedId<LegalContractLedgerId>('lcl'),
  legalLedgerNode: () => createPrefixedId<LegalLedgerNodeId>('lln'),
  legalTemplateDraft: () => createPrefixedId<LegalTemplateDraftId>('ltd'),
  legalPlaybookRule: () => createPrefixedId<LegalPlaybookRuleId>('lpb'),
} as const;
