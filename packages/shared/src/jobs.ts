import { z } from 'zod';
import type { ErrorCode } from './errors.js';
import { TenantIdSchema, type TenantId, type TraceId } from './ids.js';

/**
 * BullMQ 业务物理队列名称（严格禁止含冒号 `:`，遵循 BullMQ 硬限制）
 */
export const JOB_QUEUES = {
  SYSTEM_MAINTENANCE: 'system_maintenance',
  ASYNC_WORKLOAD: 'async_workload',
  VIRAL_MEDIA_RENDER: 'viral_media_render',
  WECOM_REALTIME: 'wecom_realtime',
  WECOM_WELCOME: 'wecom_welcome',
} as const;

export type JobQueueName = (typeof JOB_QUEUES)[keyof typeof JOB_QUEUES];

export const JOB_QUEUE_VALUES: readonly [JobQueueName, ...JobQueueName[]] = [
  JOB_QUEUES.SYSTEM_MAINTENANCE,
  JOB_QUEUES.ASYNC_WORKLOAD,
  JOB_QUEUES.VIRAL_MEDIA_RENDER,
  JOB_QUEUES.WECOM_REALTIME,
  JOB_QUEUES.WECOM_WELCOME,
];

export const JobQueueNameSchema = z.enum(JOB_QUEUE_VALUES);

/**
 * 死信物理队列名称（无 Worker 消费，仅供控制面分页查看、安全重放与清理）
 */
export const JOB_DLQ_QUEUES = {
  SYSTEM_MAINTENANCE_DLQ: 'system_maintenance_dlq',
  ASYNC_WORKLOAD_DLQ: 'async_workload_dlq',
  VIRAL_MEDIA_RENDER_DLQ: 'viral_media_render_dlq',
  WECOM_REALTIME_DLQ: 'wecom_realtime_dlq',
  WECOM_WELCOME_DLQ: 'wecom_welcome_dlq',
} as const;

export type JobDlqQueueName = (typeof JOB_DLQ_QUEUES)[keyof typeof JOB_DLQ_QUEUES];

export const JOB_DLQ_QUEUE_VALUES: readonly [JobDlqQueueName, ...JobDlqQueueName[]] = [
  JOB_DLQ_QUEUES.SYSTEM_MAINTENANCE_DLQ,
  JOB_DLQ_QUEUES.ASYNC_WORKLOAD_DLQ,
  JOB_DLQ_QUEUES.VIRAL_MEDIA_RENDER_DLQ,
  JOB_DLQ_QUEUES.WECOM_REALTIME_DLQ,
  JOB_DLQ_QUEUES.WECOM_WELCOME_DLQ,
];

export const JobDlqQueueNameSchema = z.enum(JOB_DLQ_QUEUE_VALUES);

export const JOB_QUEUE_TO_DLQ: Record<JobQueueName, JobDlqQueueName> = {
  system_maintenance: 'system_maintenance_dlq',
  async_workload: 'async_workload_dlq',
  viral_media_render: 'viral_media_render_dlq',
  wecom_realtime: 'wecom_realtime_dlq',
  wecom_welcome: 'wecom_welcome_dlq',
};

export const JOB_DLQ_TO_QUEUE: Record<JobDlqQueueName, JobQueueName> = {
  system_maintenance_dlq: 'system_maintenance',
  async_workload_dlq: 'async_workload',
  viral_media_render_dlq: 'viral_media_render',
  wecom_realtime_dlq: 'wecom_realtime',
  wecom_welcome_dlq: 'wecom_welcome',
};

export const JOB_QUEUE_DESCRIPTIONS: Record<JobQueueName, string> = {
  system_maintenance: '平台周期守护任务（订单超时、积分维护、订阅生命周期、孤儿存储清理）',
  async_workload: '租户级异步重负载队列（向量化、AI 简报与探针等后续扩展）',
  viral_media_render: '追爆轻量短视频 FFmpeg 自动成片独立并发队列',
  wecom_realtime: '企微微信客服消息同步与 3 秒防抖实时回复独立队列',
  wecom_welcome: '企微新好友 20 秒硬窗欢迎语专属隔离队列',
};

/**
 * Wave 1 全部 9 个周期守护任务名（SSOT）
 */
export const MAINTENANCE_JOB_NAMES = {
  ORDER_TIMEOUT_SWEEP: 'order.timeout-sweep',
  CREDIT_HOLD_EXPIRY: 'credit.hold-expiry',
  CREDIT_BUCKET_EXPIRY: 'credit.bucket-expiry',
  CREDIT_RECONCILIATION: 'credit.reconciliation',
  SUBSCRIPTION_MONTHLY_GRANT: 'subscription.monthly-grant',
  SUBSCRIPTION_CREDIT_CARRYOVER: 'subscription.credit-carryover',
  SUBSCRIPTION_DOWNGRADE_SWITCH: 'subscription.downgrade-switch',
  SUBSCRIPTION_LIFECYCLE_EXPIRY: 'subscription.lifecycle-expiry',
  STORAGE_ORPHAN_SWEEP: 'storage.orphan-sweep',
  ASSET_ATTEMPT_SWEEP: 'assets.attempt-sweep',
  MODEL_INVOCATION_BODY_PURGE: 'model.invocation-body-purge',
  MODEL_ASYNC_RECONCILE: 'model-runtime.reconcile-stale-async-jobs',
  MODEL_DRIFT_SWEEP: 'model.drift.sweep',
  KB_VECTOR_SWEEP: 'kb.vector-sweep',
  KB_SEARCH_LOG_PURGE: 'kb.search-log-purge',
  AGENT_ZOMBIE_RUN_SWEEP: 'agent.zombie-run-sweep',
  AGENT_COLD_ARCHIVE: 'agent.cold-archive',
  AGENT_WAIT_DEADLINE_SWEEP: 'agent.wait-deadline-sweep',
  RECOVERY_RECONCILE_SCAN: 'recovery.reconcile-scan',
  PROACTIVE_ROUTINE_SWEEP: 'proactive.routine-sweep',
  PROACTIVE_THRESHOLD_PROBE: 'proactive.threshold-probe',
  PROACTIVE_MORNING_FLUSH: 'proactive.morning-flush',
  LEAD_SLA_FOLLOWUP_SWEEP: 'lead.sla-followup-sweep',
  DESKTOP_OFFLINE_QUEUE_SWEEP: 'desktop.offline-queue-sweep',
  DESKTOP_RUNNING_TIMEOUT_SWEEP: 'desktop.running-timeout-sweep',
  GEO_LIFECYCLE_SWEEP: 'geo.lifecycle-sweep',
  GEO_SOURCE_GRAPH_REBUILD: 'geo.source-graph-rebuild',
  GEO_CRAWLER_STATS_FLUSH: 'geo.crawler-stats-flush',
  GEO_SYNDICATE_SCHEDULE_SWEEP: 'geo.syndicate-schedule-sweep',
  VIRAL_SETTLEMENT_RECOVERY: 'viral.settlement-recovery',
  VIRAL_METRICS_SWEEP: 'viral.metrics-sweep',
  VIRAL_PUBLISH_SCHEDULE_SWEEP: 'viral.publish-schedule-sweep',
  VIRAL_PUBLISH_TIMEOUT_SWEEP: 'viral.publish-timeout-sweep',
  VIRAL_ATTRIBUTION_RETRY_SWEEP: 'viral.attribution-retry-sweep',
  WECOM_MUTE_EXPIRY_SWEEP: 'wecom.mute_expiry_sweep',
  WECOM_ACTION_JOB_SWEEP: 'wecom.action_job_sweep',
  WECOM_NURTURE_RECEIPT_POLL: 'wecom.nurture_receipt_poll',
  WECOM_CONTACT_SYNC_DAILY: 'wecom.contact_sync_daily',
  WECOM_GROUP_RECEIPT_POLL: 'wecom.group_receipt_poll',
  WECOM_MEMBER_STATUS_RECONCILE: 'wecom.member_status_reconcile',
  LEGAL_LEDGER_ALERT_SWEEP: 'legal.ledger-alert-sweep',
  OPS_HEALTH_WATCHDOG: 'ops.health-watchdog',
} as const;

/** 企微实时客服队列任务名（SSOT） */
export const WECOM_REALTIME_JOB_NAMES = {
  KF_SYNC_MSG: 'wecom.kf_sync_msg',
  KF_DEBOUNCE_REPLY: 'wecom.kf_debounce_reply',
} as const;
export type WecomRealtimeJobName =
  (typeof WECOM_REALTIME_JOB_NAMES)[keyof typeof WECOM_REALTIME_JOB_NAMES];

export const WECOM_REALTIME_JOB_NAME_VALUES: readonly [WecomRealtimeJobName, ...WecomRealtimeJobName[]] = [
  WECOM_REALTIME_JOB_NAMES.KF_SYNC_MSG,
  WECOM_REALTIME_JOB_NAMES.KF_DEBOUNCE_REPLY,
];

/** 企微欢迎语专属队列任务名（SSOT） */
export const WECOM_WELCOME_JOB_NAMES = {
  CONTACT_WELCOME: 'wecom.contact_welcome',
} as const;
export type WecomWelcomeJobName =
  (typeof WECOM_WELCOME_JOB_NAMES)[keyof typeof WECOM_WELCOME_JOB_NAMES];

export const WECOM_WELCOME_JOB_NAME_VALUES: readonly [WecomWelcomeJobName, ...WecomWelcomeJobName[]] = [
  WECOM_WELCOME_JOB_NAMES.CONTACT_WELCOME,
];

/** 异步重负载队列任务名（SSOT） */
export const ASYNC_WORKLOAD_JOB_NAMES = {
  MODEL_ASYNC_POLL: 'model-runtime.poll-async-job',
  ASSET_UNDERSTAND: 'assets.understand',
  KB_INGEST_DOCUMENT: 'kb.ingest-document',
  KB_REINDEX: 'kb.reindex',
  KB_CLEANUP_DELETED: 'kb.cleanup-deleted',
  PROACTIVE_ROUTINE_EXECUTE: 'proactive.routine-execute',
  GEO_LIFECYCLE_RECONCILE: 'geo.lifecycle-reconcile',
  GEO_ANCHOR_FRESHNESS_CHECK: 'geo.anchor-freshness-check',
  GEO_DESKTOP_EXEC_SETTLED: 'geo.desktop-exec-settled',
  GEO_SYNDICATE_DELAYED_DISPATCH: 'geo.syndicate-delayed-dispatch',
  GEO_SYNDICATE_BACKFILL_URL: 'geo.syndicate-backfill-url',
  VIRAL_VIDEO_RENDER: 'viral.video-render',
  VIRAL_DESKTOP_EXEC_SETTLED: 'viral.desktop-exec-settled',
  VIRAL_LEAD_ATTRIBUTION_RECALC: 'viral.lead-attribution-recalc',
  WECOM_INGEST: 'wecom.ingest',
  WECOM_TAG: 'wecom.tag',
  WECOM_LEAD_ENRICH_AND_TAG: 'wecom.lead_enrich_and_tag',
  WECOM_SERVICE_STATE_RETRY: 'wecom.service_state_retry',
  WECOM_CONTACT_SYNC_STEP: 'wecom.contact_sync_step',
  WECOM_WELCOME_MEMORY_PREPARE: 'wecom.welcome_memory_prepare',
  WECOM_ENTITLEMENT_RECONCILE: 'wecom.entitlement_reconcile',
  WECOM_GROUP_CHAT_SYNC: 'wecom.group_chat_sync',
  WECOM_FOLLOWUP_REMINDER_PUSH: 'wecom.followup_reminder_push',
  WECOM_PLG_BOSS_NOTIFY: 'wecom.plg_boss_notify',
  COMMENT_SCAN_SETTLED: 'comment.scan-settled',
  MAP_POI_REVIEWS_SETTLED: 'map.poi-reviews-settled',
  DESKTOP_ASSET_SYNC_OPPORTUNITY: 'desktop.asset-sync-opportunity',
  LEGAL_CONTRACT_REVIEW: 'legal.contract-review',
  LEGAL_CONTRACT_DIFF: 'legal.contract-diff',
  LEGAL_FILE_PURGE: 'legal.file-purge',
  LEGAL_AWAITING_CONFIRM_TIMEOUT: 'legal.awaiting-confirm-timeout',
} as const;

export type AsyncWorkloadJobName =
  (typeof ASYNC_WORKLOAD_JOB_NAMES)[keyof typeof ASYNC_WORKLOAD_JOB_NAMES];

export const ASYNC_WORKLOAD_JOB_NAME_VALUES: readonly [AsyncWorkloadJobName, ...AsyncWorkloadJobName[]] = [
  ASYNC_WORKLOAD_JOB_NAMES.MODEL_ASYNC_POLL,
  ASYNC_WORKLOAD_JOB_NAMES.ASSET_UNDERSTAND,
  ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT,
  ASYNC_WORKLOAD_JOB_NAMES.KB_REINDEX,
  ASYNC_WORKLOAD_JOB_NAMES.KB_CLEANUP_DELETED,
  ASYNC_WORKLOAD_JOB_NAMES.PROACTIVE_ROUTINE_EXECUTE,
  ASYNC_WORKLOAD_JOB_NAMES.GEO_LIFECYCLE_RECONCILE,
  ASYNC_WORKLOAD_JOB_NAMES.GEO_ANCHOR_FRESHNESS_CHECK,
  ASYNC_WORKLOAD_JOB_NAMES.GEO_DESKTOP_EXEC_SETTLED,
  ASYNC_WORKLOAD_JOB_NAMES.GEO_SYNDICATE_DELAYED_DISPATCH,
  ASYNC_WORKLOAD_JOB_NAMES.GEO_SYNDICATE_BACKFILL_URL,
  ASYNC_WORKLOAD_JOB_NAMES.VIRAL_VIDEO_RENDER,
  ASYNC_WORKLOAD_JOB_NAMES.VIRAL_DESKTOP_EXEC_SETTLED,
  ASYNC_WORKLOAD_JOB_NAMES.VIRAL_LEAD_ATTRIBUTION_RECALC,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_INGEST,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_TAG,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_LEAD_ENRICH_AND_TAG,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_SERVICE_STATE_RETRY,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_CONTACT_SYNC_STEP,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_WELCOME_MEMORY_PREPARE,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_ENTITLEMENT_RECONCILE,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_GROUP_CHAT_SYNC,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_FOLLOWUP_REMINDER_PUSH,
  ASYNC_WORKLOAD_JOB_NAMES.WECOM_PLG_BOSS_NOTIFY,
  ASYNC_WORKLOAD_JOB_NAMES.COMMENT_SCAN_SETTLED,
  ASYNC_WORKLOAD_JOB_NAMES.MAP_POI_REVIEWS_SETTLED,
  ASYNC_WORKLOAD_JOB_NAMES.DESKTOP_ASSET_SYNC_OPPORTUNITY,
  ASYNC_WORKLOAD_JOB_NAMES.LEGAL_CONTRACT_REVIEW,
  ASYNC_WORKLOAD_JOB_NAMES.LEGAL_CONTRACT_DIFF,
  ASYNC_WORKLOAD_JOB_NAMES.LEGAL_FILE_PURGE,
  ASYNC_WORKLOAD_JOB_NAMES.LEGAL_AWAITING_CONFIRM_TIMEOUT,
];

export type MaintenanceJobName =
  (typeof MAINTENANCE_JOB_NAMES)[keyof typeof MAINTENANCE_JOB_NAMES];

export const MAINTENANCE_JOB_NAME_VALUES: readonly [MaintenanceJobName, ...MaintenanceJobName[]] = [
  MAINTENANCE_JOB_NAMES.ORDER_TIMEOUT_SWEEP,
  MAINTENANCE_JOB_NAMES.CREDIT_HOLD_EXPIRY,
  MAINTENANCE_JOB_NAMES.CREDIT_BUCKET_EXPIRY,
  MAINTENANCE_JOB_NAMES.CREDIT_RECONCILIATION,
  MAINTENANCE_JOB_NAMES.SUBSCRIPTION_MONTHLY_GRANT,
  MAINTENANCE_JOB_NAMES.SUBSCRIPTION_CREDIT_CARRYOVER,
  MAINTENANCE_JOB_NAMES.SUBSCRIPTION_DOWNGRADE_SWITCH,
  MAINTENANCE_JOB_NAMES.SUBSCRIPTION_LIFECYCLE_EXPIRY,
  MAINTENANCE_JOB_NAMES.STORAGE_ORPHAN_SWEEP,
  MAINTENANCE_JOB_NAMES.ASSET_ATTEMPT_SWEEP,
  MAINTENANCE_JOB_NAMES.MODEL_INVOCATION_BODY_PURGE,
  MAINTENANCE_JOB_NAMES.MODEL_ASYNC_RECONCILE,
  MAINTENANCE_JOB_NAMES.MODEL_DRIFT_SWEEP,
  MAINTENANCE_JOB_NAMES.KB_VECTOR_SWEEP,
  MAINTENANCE_JOB_NAMES.KB_SEARCH_LOG_PURGE,
  MAINTENANCE_JOB_NAMES.AGENT_ZOMBIE_RUN_SWEEP,
  MAINTENANCE_JOB_NAMES.AGENT_COLD_ARCHIVE,
  MAINTENANCE_JOB_NAMES.AGENT_WAIT_DEADLINE_SWEEP,
  MAINTENANCE_JOB_NAMES.RECOVERY_RECONCILE_SCAN,
  MAINTENANCE_JOB_NAMES.PROACTIVE_ROUTINE_SWEEP,
  MAINTENANCE_JOB_NAMES.PROACTIVE_THRESHOLD_PROBE,
  MAINTENANCE_JOB_NAMES.PROACTIVE_MORNING_FLUSH,
  MAINTENANCE_JOB_NAMES.LEAD_SLA_FOLLOWUP_SWEEP,
  MAINTENANCE_JOB_NAMES.DESKTOP_OFFLINE_QUEUE_SWEEP,
  MAINTENANCE_JOB_NAMES.DESKTOP_RUNNING_TIMEOUT_SWEEP,
  MAINTENANCE_JOB_NAMES.GEO_LIFECYCLE_SWEEP,
  MAINTENANCE_JOB_NAMES.GEO_SOURCE_GRAPH_REBUILD,
  MAINTENANCE_JOB_NAMES.GEO_CRAWLER_STATS_FLUSH,
  MAINTENANCE_JOB_NAMES.GEO_SYNDICATE_SCHEDULE_SWEEP,
  MAINTENANCE_JOB_NAMES.VIRAL_SETTLEMENT_RECOVERY,
  MAINTENANCE_JOB_NAMES.VIRAL_METRICS_SWEEP,
  MAINTENANCE_JOB_NAMES.VIRAL_PUBLISH_SCHEDULE_SWEEP,
  MAINTENANCE_JOB_NAMES.VIRAL_PUBLISH_TIMEOUT_SWEEP,
  MAINTENANCE_JOB_NAMES.VIRAL_ATTRIBUTION_RETRY_SWEEP,
  MAINTENANCE_JOB_NAMES.WECOM_MUTE_EXPIRY_SWEEP,
  MAINTENANCE_JOB_NAMES.WECOM_ACTION_JOB_SWEEP,
  MAINTENANCE_JOB_NAMES.WECOM_NURTURE_RECEIPT_POLL,
  MAINTENANCE_JOB_NAMES.WECOM_CONTACT_SYNC_DAILY,
  MAINTENANCE_JOB_NAMES.WECOM_GROUP_RECEIPT_POLL,
  MAINTENANCE_JOB_NAMES.WECOM_MEMBER_STATUS_RECONCILE,
  MAINTENANCE_JOB_NAMES.LEGAL_LEDGER_ALERT_SWEEP,
  MAINTENANCE_JOB_NAMES.OPS_HEALTH_WATCHDOG,
];

export const MaintenanceJobNameSchema = z.enum(MAINTENANCE_JOB_NAME_VALUES);

/**
 * 各物理队列必须注册的任务处理器（SSOT）。
 * viral.video-render 虽列在异步任务名中，实际由独立成片队列消费。
 */
export const REQUIRED_QUEUE_JOB_HANDLERS: Readonly<Record<JobQueueName, readonly string[]>> = {
  system_maintenance: MAINTENANCE_JOB_NAME_VALUES,
  async_workload: ASYNC_WORKLOAD_JOB_NAME_VALUES.filter(
    (name) => name !== ASYNC_WORKLOAD_JOB_NAMES.VIRAL_VIDEO_RENDER,
  ),
  viral_media_render: [ASYNC_WORKLOAD_JOB_NAMES.VIRAL_VIDEO_RENDER],
  wecom_realtime: WECOM_REALTIME_JOB_NAME_VALUES,
  wecom_welcome: WECOM_WELCOME_JOB_NAME_VALUES,
};

export interface MaintenanceJobDefinition {
  readonly schedulerId: string;
  readonly jobName: MaintenanceJobName;
  readonly queueName: JobQueueName;
  readonly defaultCron: string;
  readonly tz: 'Asia/Shanghai';
  readonly description: string;
}

/**
 * 9 项周期守护任务元数据单一事实来源：
 * - apps/job-worker 启动时据此处幂等注册东八区 Cron Scheduler；
 * - apps/api 控制面展示与手动触发白名单校验均复用此定义。
 */
export const MAINTENANCE_JOB_DEFINITIONS: readonly MaintenanceJobDefinition[] = [
  {
    schedulerId: 'sched_order_timeout_sweep',
    jobName: MAINTENANCE_JOB_NAMES.ORDER_TIMEOUT_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/1 * * * *',
    tz: 'Asia/Shanghai',
    description: '超时未支付订单自动关单与渠道补单核验',
  },
  {
    schedulerId: 'sched_credit_hold_expiry',
    jobName: MAINTENANCE_JOB_NAMES.CREDIT_HOLD_EXPIRY,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/2 * * * *',
    tz: 'Asia/Shanghai',
    description: '回收超时僵尸 HELD 积分冻结单',
  },
  {
    schedulerId: 'sched_subscription_monthly_grant',
    jobName: MAINTENANCE_JOB_NAMES.SUBSCRIPTION_MONTHLY_GRANT,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/10 * * * *',
    tz: 'Asia/Shanghai',
    description: '按月及提前续费到期自动发放套餐积分',
  },
  {
    schedulerId: 'sched_subscription_downgrade_switch',
    jobName: MAINTENANCE_JOB_NAMES.SUBSCRIPTION_DOWNGRADE_SWITCH,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/10 * * * *',
    tz: 'Asia/Shanghai',
    description: '预约降级到期无损切换与租户权益快照同步',
  },
  {
    schedulerId: 'sched_subscription_lifecycle_expiry',
    jobName: MAINTENANCE_JOB_NAMES.SUBSCRIPTION_LIFECYCLE_EXPIRY,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/15 * * * *',
    tz: 'Asia/Shanghai',
    description: '订阅到期宽限期、冻结与归档状态机跃迁',
  },
  {
    schedulerId: 'sched_subscription_credit_carryover',
    jobName: MAINTENANCE_JOB_NAMES.SUBSCRIPTION_CREDIT_CARRYOVER,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '0 * * * *',
    tz: 'Asia/Shanghai',
    description: '月赠积分 50% 单周期自动结转',
  },
  {
    schedulerId: 'sched_credit_bucket_expiry',
    jobName: MAINTENANCE_JOB_NAMES.CREDIT_BUCKET_EXPIRY,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/30 * * * *',
    tz: 'Asia/Shanghai',
    description: '到期 ACTIVE 积分桶自动核销',
  },
  {
    schedulerId: 'sched_storage_orphan_sweep',
    jobName: MAINTENANCE_JOB_NAMES.STORAGE_ORPHAN_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '15 * * * *',
    tz: 'Asia/Shanghai',
    description: '过期未确认孤儿文件与已删除 COS 对象清理',
  },
  {
    schedulerId: 'sched_asset_attempt_sweep',
    jobName: MAINTENANCE_JOB_NAMES.ASSET_ATTEMPT_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/1 * * * *',
    tz: 'Asia/Shanghai',
    description: '素材理解排队与到期尝试分钟级补发巡检',
  },
  {
    schedulerId: 'sched_credit_reconciliation',
    jobName: MAINTENANCE_JOB_NAMES.CREDIT_RECONCILIATION,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '0 3 * * *',
    tz: 'Asia/Shanghai',
    description: '每日积分账实三项恒等式对账与自愈',
  },
  {
    schedulerId: 'sched_model_invocation_body_purge',
    jobName: MAINTENANCE_JOB_NAMES.MODEL_INVOCATION_BODY_PURGE,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '30 3 * * *',
    tz: 'Asia/Shanghai',
    description: '模型调用观测正文 30 天置空与 180 天历史记录清理',
  },
  {
    schedulerId: 'sched_model_async_reconcile',
    jobName: MAINTENANCE_JOB_NAMES.MODEL_ASYNC_RECONCILE,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '异步模型作业失联补队、滞留占位清理与超时预扣释放巡检',
  },
  {
    schedulerId: 'sched_model_drift_sweep',
    jobName: MAINTENANCE_JOB_NAMES.MODEL_DRIFT_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '0 4 * * *',
    tz: 'Asia/Shanghai',
    description: '每日定时巡检 ACTIVE 渠道上游 /models 清单并识别下线与能力漂移',
  },
  {
    schedulerId: 'sched_kb_vector_sweep',
    jobName: MAINTENANCE_JOB_NAMES.KB_VECTOR_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '补清已删除知识库和已退役索引的残留向量',
  },
  {
    schedulerId: 'sched_kb_search_log_purge',
    jobName: MAINTENANCE_JOB_NAMES.KB_SEARCH_LOG_PURGE,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '30 3 * * *',
    tz: 'Asia/Shanghai',
    description: '知识库检索观测日志 30 天滚动清理',
  },
  {
    schedulerId: 'sched_agent_zombie_run_sweep',
    jobName: MAINTENANCE_JOB_NAMES.AGENT_ZOMBIE_RUN_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '僵尸 RUNNING Agent Run 失联检测与兜底收敛',
  },
  {
    schedulerId: 'sched_agent_cold_archive',
    jobName: MAINTENANCE_JOB_NAMES.AGENT_COLD_ARCHIVE,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/10 * * * *',
    tz: 'Asia/Shanghai',
    description: '静默或终态 Agent 会话异步 Zstd 冷归档至 COS',
  },
  {
    schedulerId: 'sched_agent_wait_deadline_sweep',
    jobName: MAINTENANCE_JOB_NAMES.AGENT_WAIT_DEADLINE_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '* * * * *',
    tz: 'Asia/Shanghai',
    description: '统一扫描到期 WAITING/NEEDS_RECONCILE 等待账本并分类收口或唤醒',
  },
  {
    schedulerId: 'sched_recovery_reconcile_scan',
    jobName: MAINTENANCE_JOB_NAMES.RECOVERY_RECONCILE_SCAN,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/10 * * * *',
    tz: 'Asia/Shanghai',
    description: '七组业务一致性对账扫描与异常案件复核核验',
  },
  {
    schedulerId: 'sched_proactive_routine_sweep',
    jobName: MAINTENANCE_JOB_NAMES.PROACTIVE_ROUTINE_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/1 * * * *',
    tz: 'Asia/Shanghai',
    description: '扫描到期周期主动托管任务并幂等派发异步执行',
  },
  {
    schedulerId: 'sched_proactive_threshold_probe',
    jobName: MAINTENANCE_JOB_NAMES.PROACTIVE_THRESHOLD_PROBE,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '0 积分确定性阈值探针巡检（积分预警/审批临期/桌面端离线）',
  },
  {
    schedulerId: 'sched_proactive_morning_flush',
    jobName: MAINTENANCE_JOB_NAMES.PROACTIVE_MORNING_FLUSH,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '夜间静默异常次日触达窗口二次核验与晨间合并播报',
  },
  {
    schedulerId: 'sched_lead_sla_followup_sweep',
    jobName: MAINTENANCE_JOB_NAMES.LEAD_SLA_FOLLOWUP_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '0 积分线索超 SLA 未首响与预约跟进到期防漏单巡检',
  },
  {
    schedulerId: 'sched_desktop_offline_queue_sweep',
    jobName: MAINTENANCE_JOB_NAMES.DESKTOP_OFFLINE_QUEUE_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '清理超过 24 小时未上线的桌面端离线待领任务并播报作废',
  },
  {
    schedulerId: 'sched_desktop_running_timeout_sweep',
    jobName: MAINTENANCE_JOB_NAMES.DESKTOP_RUNNING_TIMEOUT_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/1 * * * *',
    tz: 'Asia/Shanghai',
    description: '扫描桌面端人工接管超 10m、执行失联超 15m 及滞留 DISPATCHING 超 30s 任务',
  },
  {
    schedulerId: 'sched_geo_lifecycle_sweep',
    jobName: MAINTENANCE_JOB_NAMES.GEO_LIFECYCLE_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/15 * * * *',
    tz: 'Asia/Shanghai',
    description: 'GEO 降级宽限期收敛、订阅到期回收与僵死 DISPATCHING 探针自愈',
  },
  {
    schedulerId: 'sched_geo_crawler_stats_flush',
    jobName: MAINTENANCE_JOB_NAMES.GEO_CRAWLER_STATS_FLUSH,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/15 * * * *',
    tz: 'Asia/Shanghai',
    description: '汇总近 30 天滑动窗口 AI 与搜索爬虫抓取计数至名片页',
  },
  {
    schedulerId: 'sched_geo_source_graph_rebuild',
    jobName: MAINTENANCE_JOB_NAMES.GEO_SOURCE_GRAPH_REBUILD,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '30 3 * * *',
    tz: 'Asia/Shanghai',
    description: '每日按近 30/90 天滑动窗口脱敏重算平台级 GEO 信源权重图谱',
  },
  {
    schedulerId: 'sched_geo_syndicate_schedule_sweep',
    jobName: MAINTENANCE_JOB_NAMES.GEO_SYNDICATE_SCHEDULE_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '扫描到点漏派的 GEO 错峰排队稿件并补派（防 PG/Redis 非原子双写卡死）',
  },
  {
    schedulerId: 'sched_viral_settlement_recovery',
    jobName: MAINTENANCE_JOB_NAMES.VIRAL_SETTLEMENT_RECOVERY,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/2 * * * *',
    tz: 'Asia/Shanghai',
    description: '追爆成片产物落库后待聚合结算任务幂等补结巡检',
  },
  {
    schedulerId: 'sched_viral_metrics_sweep',
    jobName: MAINTENANCE_JOB_NAMES.VIRAL_METRICS_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/15 * * * *',
    tz: 'Asia/Shanghai',
    description: '追爆已发作品 24h/72h/7d 衰减窗口互动数据回采调度',
  },
  {
    schedulerId: 'sched_viral_publish_schedule_sweep',
    jobName: MAINTENANCE_JOB_NAMES.VIRAL_PUBLISH_SCHEDULE_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/1 * * * *',
    tz: 'Asia/Shanghai',
    description: '追爆定时排期作品到点复核并派发桌面端巡检',
  },
  {
    schedulerId: 'sched_viral_publish_timeout_sweep',
    jobName: MAINTENANCE_JOB_NAMES.VIRAL_PUBLISH_TIMEOUT_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/1 * * * *',
    tz: 'Asia/Shanghai',
    description: '追爆桌面发布 30s/15m/30m 超时保守转待核实巡检',
  },
  {
    schedulerId: 'sched_viral_attribution_retry_sweep',
    jobName: MAINTENANCE_JOB_NAMES.VIRAL_ATTRIBUTION_RETRY_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '追爆已发作品 944 归因规则失败补录巡检',
  },
  {
    schedulerId: 'sched_wecom_mute_expiry_sweep',
    jobName: MAINTENANCE_JOB_NAMES.WECOM_MUTE_EXPIRY_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/1 * * * *',
    tz: 'Asia/Shanghai',
    description: '企微微信客服 2 小时人工静音到期前 15 分钟提醒与自动恢复 AI 托管巡检',
  },
  {
    schedulerId: 'sched_wecom_action_job_sweep',
    jobName: MAINTENANCE_JOB_NAMES.WECOM_ACTION_JOB_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/1 * * * *',
    tz: 'Asia/Shanghai',
    description: '企微持久任务漏投补发、租约恢复与待好友标签唤醒巡检',
  },
  {
    schedulerId: 'sched_wecom_nurture_receipt_poll',
    jobName: MAINTENANCE_JOB_NAMES.WECOM_NURTURE_RECEIPT_POLL,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/10 * * * *',
    tz: 'Asia/Shanghai',
    description: '企微沉默唤醒与朋友圈回执回采、24h暂存箱补偿与僵尸同步恢复巡检',
  },
  {
    schedulerId: 'sched_wecom_contact_sync_daily',
    jobName: MAINTENANCE_JOB_NAMES.WECOM_CONTACT_SYNC_DAILY,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '30 3 * * *',
    tz: 'Asia/Shanghai',
    description: '每日凌晨错峰触发企微存量外部联系人增量同步',
  },
  {
    schedulerId: 'sched_wecom_group_receipt_poll',
    jobName: MAINTENANCE_JOB_NAMES.WECOM_GROUP_RECEIPT_POLL,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/10 * * * *',
    tz: 'Asia/Shanghai',
    description: '企微客户群精准群发回执回采（72h 窗口）与暂存箱补偿巡检',
  },
  {
    schedulerId: 'sched_wecom_member_status_reconcile',
    jobName: MAINTENANCE_JOB_NAMES.WECOM_MEMBER_STATUS_RECONCILE,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '0 4 * * *',
    tz: 'Asia/Shanghai',
    description: '每日对账企微在职成员状态、实时驱逐离职侧边栏会话并清理超 180 天侧边栏事件',
  },
  {
    schedulerId: 'sched_legal_ledger_alert_sweep',
    jobName: MAINTENANCE_JOB_NAMES.LEGAL_LEDGER_ALERT_SWEEP,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '30 8 * * *',
    tz: 'Asia/Shanghai',
    description: '每日 08:30 巡检合同履约关键节点（30/15/7 天幂等主动预警与按人隔离 946 播报）',
  },
  {
    schedulerId: 'sched_ops_health_watchdog',
    jobName: MAINTENANCE_JOB_NAMES.OPS_HEALTH_WATCHDOG,
    queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
    defaultCron: '*/5 * * * *',
    tz: 'Asia/Shanghai',
    description: '每 5 分钟巡检 PG/Redis、服务 /readyz、BullMQ DLQ 增量与超时 HELD 积分冻结并推送企微告警',
  },
] as const;

export const JobTriggerSourceSchema = z.enum(['schedule', 'manual', 'event', 'dlq_replay']);
export type JobTriggerSource = z.infer<typeof JobTriggerSourceSchema>;

export const JobQueryStateSchema = z.enum(['waiting', 'active', 'delayed', 'completed', 'failed']);
export type JobQueryState = z.infer<typeof JobQueryStateSchema>;

/** 所有进入 BullMQ 的任务必须包裹统一信封，严禁裸塞业务载荷 */
export const JobEnvelopeSchema = z.object({
  traceId: z.string().min(8).max(128),
  tenantId: z.union([z.literal('SYSTEM'), z.string().min(8).max(64)]),
  idempotencyKey: z.string().min(1).max(128),
  deliveryId: z.string().min(1).max(128),
  triggerSource: JobTriggerSourceSchema,
  triggeredBy: z.string().min(1).max(64).optional(),
  enqueuedAt: z.string().datetime(),
  payload: z.unknown(),
});

export interface JobEnvelope<TPayload = Record<string, unknown>> {
  readonly traceId: TraceId;
  readonly tenantId: TenantId | 'SYSTEM';
  readonly idempotencyKey: string;
  readonly deliveryId: string;
  readonly triggerSource: JobTriggerSource;
  readonly triggeredBy?: string;
  readonly enqueuedAt: string;
  readonly payload: TPayload;
}

export interface DlqJobPayload {
  readonly sourceQueue: JobQueueName;
  readonly sourceJobName: string;
  readonly sourceJobId: string;
  readonly originalEnvelope: JobEnvelope<unknown>;
  readonly errorCode?: ErrorCode;
  readonly failedReason: string;
  readonly stacktrace: readonly string[];
  readonly retryable: boolean;
  readonly attemptsMade: number;
  readonly failedAt: string;
}

export interface QueueCountsDto {
  readonly waiting: number;
  readonly active: number;
  readonly delayed: number;
  readonly completed: number;
  readonly failed: number;
  readonly dlq: number;
}

export interface QueueOverviewDto {
  readonly queueName: JobQueueName;
  readonly dlqQueueName: JobDlqQueueName;
  readonly description: string;
  readonly paused: boolean;
  readonly counts: QueueCountsDto;
  /** 云托管 Redis 禁用 CLIENT LIST 时优雅降级为 null */
  readonly workerCount: number | null;
}

export interface JobSchedulerDto {
  readonly schedulerId: string;
  readonly jobName: string;
  readonly queueName: JobQueueName;
  readonly description: string;
  readonly pattern: string;
  readonly tz: string;
  readonly nextRunAt: string | null;
  readonly iterationCount: number;
}

export interface JobSummaryDto {
  readonly jobId: string;
  readonly queueName: JobQueueName;
  readonly jobName: string;
  readonly state: JobQueryState;
  readonly traceId: string | null;
  readonly tenantId: string | null;
  readonly idempotencyKey: string | null;
  readonly triggerSource: JobTriggerSource | null;
  readonly attemptsMade: number;
  readonly maxAttempts: number;
  readonly failedReason: string | null;
  readonly timestamp: string | null;
  readonly processedOn: string | null;
  readonly finishedOn: string | null;
}

export interface JobDetailDto extends JobSummaryDto {
  readonly envelope: JobEnvelope<unknown> | null;
  readonly returnvalue: unknown;
  readonly stacktrace: readonly string[];
}

export interface DlqJobDto extends DlqJobPayload {
  readonly dlqJobId: string;
  readonly dlqQueueName: JobDlqQueueName;
}

export interface DlqBatchReplayItemDto {
  readonly jobId: string;
  readonly ok: boolean;
  readonly replayedJobId?: string;
  readonly targetQueue?: JobQueueName;
  readonly error?: string;
}

export interface DlqBatchReplayResultDto {
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly items: readonly DlqBatchReplayItemDto[];
}

export interface EnqueueJobOptions {
  readonly delayMs?: number;
  readonly priority?: number;
  readonly attempts?: number;
  readonly backoffDelayMs?: number;
}

/** 供业务模块与定时注册使用的异步任务入队抽象口 */
export interface JobQueuePort {
  enqueue<TPayload>(
    queueName: JobQueueName,
    jobName: string,
    envelope: Omit<JobEnvelope<TPayload>, 'enqueuedAt'> & { readonly enqueuedAt?: string },
    opts?: EnqueueJobOptions,
  ): Promise<{ readonly jobId: string; readonly queueName: JobQueueName; readonly deduplicated: boolean }>;

  upsertScheduler<TPayload>(
    queueName: JobQueueName,
    scheduler: {
      readonly schedulerId: string;
      readonly jobName: string;
      readonly pattern: string;
      readonly tz: string;
      readonly payload: TPayload;
    },
  ): Promise<void>;
}

/** 供 apps/api 管理端控制面消费，不暴露 BullMQ 内部类型 */
export interface JobControlPort {
  listQueueOverviews(): Promise<QueueOverviewDto[]>;
  pauseQueue(queueName: JobQueueName): Promise<void>;
  resumeQueue(queueName: JobQueueName): Promise<void>;
  listSchedulers(): Promise<JobSchedulerDto[]>;
  triggerMaintenanceJob(
    jobName: MaintenanceJobName,
    input: {
      readonly traceId: TraceId;
      readonly triggeredBy: string;
      readonly payload?: Record<string, unknown>;
    },
  ): Promise<{ readonly jobId: string; readonly queueName: JobQueueName }>;
  listJobs(
    queueName: JobQueueName,
    query: { readonly state: JobQueryState; readonly page: number; readonly pageSize: number },
  ): Promise<{ readonly items: JobSummaryDto[]; readonly total: number }>;
  getJobDetail(queueName: JobQueueName, jobId: string): Promise<JobDetailDto | null>;
  retryFailedJob(queueName: JobQueueName, jobId: string): Promise<void>;
  listDlqJobs(query: {
    readonly sourceQueue?: JobQueueName;
    readonly page: number;
    readonly pageSize: number;
  }): Promise<{ readonly items: DlqJobDto[]; readonly total: number }>;
  replayDlqJob(
    dlqQueueName: JobDlqQueueName,
    dlqJobId: string,
    actor: { readonly traceId: TraceId; readonly triggeredBy: string },
  ): Promise<{ readonly replayedJobId: string; readonly targetQueue: JobQueueName }>;
  deleteDlqJob(dlqQueueName: JobDlqQueueName, dlqJobId: string): Promise<void>;
}

/** 管理端控制面入参校验 Schema（SSOT） */
export const TriggerMaintenanceJobBodySchema = z
  .object({
    batchSize: z.coerce.number().int().min(1).max(500).optional(),
    tenantId: TenantIdSchema.optional(),
  })
  .default({});

export const ListJobsQuerySchema = z.object({
  state: JobQueryStateSchema.default('failed'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export const ListDlqJobsQuerySchema = z.object({
  sourceQueue: JobQueueNameSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export const BatchReplayDlqBodySchema = z.object({
  jobIds: z.array(z.string().trim().min(1).max(128)).min(1).max(50),
});
