import type {
  AsyncWorkloadJobName,
  JobQueryState,
  JobQueueName,
  JobTriggerSource,
  MaintenanceJobName,
} from './jobs.js';

/**
 * 异步任务与队列中文展示映射（SSOT）
 * 界面严禁裸露后端队列名、状态枚举或任务标识符
 */

export const JOB_QUEUE_LABELS: Readonly<Record<JobQueueName, string>> = {
  system_maintenance: '系统守护队列',
  async_workload: '异步重负载队列',
  viral_media_render: '追爆成片队列',
  wecom_realtime: '企微客服实时队列',
  wecom_welcome: '企微欢迎语专属队列',
};

export const JOB_STATE_LABELS: Readonly<Record<JobQueryState, string>> = {
  failed: '失败',
  waiting: '等待中',
  active: '执行中',
  delayed: '延迟中',
  completed: '已完成',
};

export const JOB_TRIGGER_SOURCE_LABELS: Readonly<Record<JobTriggerSource, string>> = {
  schedule: '定时调度',
  manual: '手动触发',
  event: '业务事件',
  dlq_replay: '死信重放',
};

export const MAINTENANCE_JOB_LABELS: Readonly<Record<MaintenanceJobName, string>> = {
  'order.timeout-sweep': '超时订单自动关单',
  'credit.hold-expiry': '积分冻结单超时回收',
  'credit.bucket-expiry': '到期积分桶自动核销',
  'credit.reconciliation': '每日积分账实对账',
  'subscription.monthly-grant': '套餐月度积分自动发放',
  'subscription.credit-carryover': '月赠积分自动结转',
  'subscription.downgrade-switch': '预约降级到期切换',
  'subscription.lifecycle-expiry': '订阅到期生命周期跃迁',
  'storage.orphan-sweep': '孤儿存储文件清理',
  'assets.attempt-sweep': '素材理解排队与到期尝试补发巡检',
  'model.invocation-body-purge': '模型调用正文滚动清理',
  'model-runtime.reconcile-stale-async-jobs': '异步模型作业失联巡检',
  'model.drift.sweep': '上游模型漂移每日巡检',
  'kb.vector-sweep': '知识库残留向量补清',
  'kb.search-log-purge': '知识库检索日志清理',
  'agent.zombie-run-sweep': '僵尸 Agent 运行记录清扫',
  'agent.cold-archive': '静默会话 COS 异步冷归档',
  'agent.wait-deadline-sweep': '统一等待截止时间扫描与收口',
  'recovery.reconcile-scan': '七组业务一致性对账与异常复核',
  'proactive.routine-sweep': '到期周期主动托管任务扫描派发',
  'proactive.threshold-probe': '0 积分主动托管阈值巡检',
  'proactive.morning-flush': '夜间静默异常晨间二次核验合并',
  'lead.sla-followup-sweep': '0 积分线索防漏单与预约到期巡检',
  'desktop.offline-queue-sweep': '桌面端离线待领超期清理',
  'desktop.running-timeout-sweep': '桌面端执行超时与人工接管巡检',
  'geo.lifecycle-sweep': 'GEO 降级宽限与到期收敛巡检',
  'geo.source-graph-rebuild': 'GEO 平台脱敏信源权重图谱每日重算',
  'geo.crawler-stats-flush': 'GEO 30 天滑动窗口爬虫抓取统计汇总',
  'geo.syndicate-schedule-sweep': 'GEO 错峰排队漏派补偿巡检',
  'viral.settlement-recovery': '追爆成片产物聚合结算幂等补结巡检',
  'viral.metrics-sweep': '追爆作品 24h/72h/7d 衰减回采调度',
  'viral.publish-schedule-sweep': '追爆定时排期作品到点派发巡检',
  'viral.publish-timeout-sweep': '追爆桌面发布超时保守待核实巡检',
  'viral.attribution-retry-sweep': '追爆作品 944 归因规则补录巡检',
  'wecom.mute_expiry_sweep': '企微人工静音到期提醒与自动恢复 AI 托管巡检',
  'wecom.action_job_sweep': '企微持久任务漏投补发与待好友标签唤醒巡检',
  'wecom.nurture_receipt_poll': '企微唤醒与朋友圈回执回采及暂存箱补偿巡检',
  'wecom.contact_sync_daily': '企微存量外部联系人每日错峰增量同步',
  'wecom.group_receipt_poll': '企微客户群精准群发回执回采与暂存箱补偿巡检',
  'wecom.member_status_reconcile': '企微在职成员状态每日对账与侧边栏事件清理',
  'legal.ledger-alert-sweep': '合同履约关键节点 30/15/7 天幂等主动预警巡检',
  'ops.health-watchdog': '运维健康状态、DLQ 增量与超时冻结巡检',
};

export const ASYNC_WORKLOAD_JOB_LABELS: Readonly<Record<AsyncWorkloadJobName, string>> = {
  'model-runtime.poll-async-job': '异步模型作业状态轮询',
  'assets.understand': '素材理解与合规体检',
  'kb.ingest-document': '知识库文档解析入库',
  'kb.reindex': '知识库向量重建',
  'kb.cleanup-deleted': '知识库已删文档清理',
  'proactive.routine-execute': '主动托管周期任务异步执行',
  'geo.lifecycle-reconcile': 'GEO 订阅变更生命周期对账',
  'geo.anchor-freshness-check': 'GEO 托管名片页活页保鲜检查',
  'geo.desktop-exec-settled': 'GEO 桌面端终态回执结算与接力',
  'geo.syndicate-delayed-dispatch': 'GEO 寄生分发错峰定时派发',
  'geo.syndicate-backfill-url': 'GEO 审核中作品直链二次回查',
  'viral.video-render': '追爆零时间轴轻量短视频自动合成',
  'viral.desktop-exec-settled': '追爆桌面端执行终态回执收敛',
  'viral.lead-attribution-recalc': '追爆作品线索归因迟到冲正重算',
  'wecom.ingest': '企微客户身份收敛与线索入池',
  'wecom.tag': '企微原生企业标签异步补打同步',
  'wecom.lead_enrich_and_tag': '企微私域意向回写与企业标签同步',
  'wecom.service_state_retry': '企微客服官方会话状态补偿重试',
  'wecom.contact_sync_step': '企微存量外部联系人分页断点同步',
  'wecom.welcome_memory_prepare': '企微 AI 动态记忆欢迎语异步预生成',
  'wecom.entitlement_reconcile': '企微套餐降级权益对账与巡检自动暂停',
  'wecom.group_chat_sync': '企微客户群详情与成员归因异步同步',
  'wecom.followup_reminder_push': '企微客户预约跟进到期应用卡片提醒推送',
  'wecom.plg_boss_notify': '企微侧边栏体验配额达标老板战报推送',
  'comment.scan-settled': '公域评论巡检结算',
  'map.poi-reviews-settled': '地图门店评价采集回执结算',
  'desktop.asset-sync-opportunity': '桌面素材同步静默聚合与扩客机会播报',
  'legal.contract-review': 'AI 法务官合同深度审查',
  'legal.contract-diff': 'AI 法务官合同终版防篡改比对',
  'legal.file-purge': '合同原件 COS 物理销毁',
  'legal.awaiting-confirm-timeout': '合同相对方简称暂挂超时自动释放',
};

/** 将任务名映射为中文展示名，未知任务保留原名 */
export function getJobDisplayName(jobName: string): string {
  if (jobName in MAINTENANCE_JOB_LABELS) {
    return MAINTENANCE_JOB_LABELS[jobName as MaintenanceJobName];
  }
  if (jobName in ASYNC_WORKLOAD_JOB_LABELS) {
    return ASYNC_WORKLOAD_JOB_LABELS[jobName as AsyncWorkloadJobName];
  }
  return jobName;
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * 将常见东八区 5 段 Cron 表达式转换为可读中文频次；
 * 遇到无法识别的复杂表达式时降级返回原表达式。
 */
export function formatCronZh(pattern: string): string {
  const trimmed = pattern.trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) return trimmed;
  const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string];
  if (dom !== '*' || month !== '*' || dow !== '*') return trimmed;

  const everyMin = /^\*\/(\d+)$/.exec(minute);
  if (everyMin && hour === '*') {
    return `每 ${Number(everyMin[1])} 分钟`;
  }
  if (minute === '*' && hour === '*') {
    return '每 1 分钟';
  }
  const everyHour = /^\*\/(\d+)$/.exec(hour);
  if (everyHour && /^\d+$/.test(minute)) {
    const minVal = Number(minute);
    return minVal === 0
      ? `每 ${Number(everyHour[1])} 小时整点`
      : `每 ${Number(everyHour[1])} 小时第 ${minVal} 分`;
  }
  if (/^\d+$/.test(minute) && hour === '*') {
    const minVal = Number(minute);
    return minVal === 0 ? '每小时整点' : `每小时第 ${minVal} 分钟`;
  }
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour)) {
    return `每日 ${padTwo(Number(hour))}:${padTwo(Number(minute))}`;
  }
  return trimmed;
}
