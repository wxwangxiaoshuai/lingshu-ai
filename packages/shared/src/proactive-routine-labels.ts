import type {
  RoutineRecipientPolicy,
  RoutineRunStatus,
  RoutineScheduleConfig,
  RoutineScope,
  RoutineStatus,
  RoutineThresholdConfig,
  RoutineType,
} from './proactive-routine.js';

/**
 * 主动托管任务中文展示映射与格式化辅助（SSOT）
 * 界面严禁裸露英文枚举或 Cron 表达式
 */

export const ROUTINE_TYPE_LABELS: Readonly<Record<RoutineType, string>> = {
  BUSINESS_BRIEF: '经营简报',
  CUSTOM_ROUTINE: '自定义周期指令',
  GEO_PERIODIC_PROBE: 'GEO 周期搜店监测',
  VIRAL_BENCHMARK_SWEEP: '爆款雷达定时巡检',
  CREDIT_LOW_ALERT: '积分余额预警',
  APPROVAL_EXPIRY_ALERT: '审批临期提醒',
  DESKTOP_OFFLINE_ALERT: '桌面端离线巡检',
  WECOM_WAKEUP_SCAN: '企微沉默客户巡检',
  WECOM_MOMENTS_SCHEDULE: '企微朋友圈周排期',
  WECOM_FEEDBACK_CLUSTER: '企微盲区复盘聚类',
  WECOM_GROUP_HEALTH_PATROL: '社群健康与满员巡检',
  PUBLIC_COMMENT_PATROL: '公域评论每日巡检',
  MAP_DISTRICT_PATROL: '商圈门店竞品巡检',
};

export const ROUTINE_SCOPE_LABELS: Readonly<Record<RoutineScope, string>> = {
  TENANT: '全租户',
  STORE: '指定门店',
  USER: '仅本人',
};

export const ROUTINE_RECIPIENT_POLICY_LABELS: Readonly<Record<RoutineRecipientPolicy, string>> = {
  CREATOR_ONLY: '仅发送给我',
  SCOPE_MANAGERS: '发送给本范围管理者',
};

export const ROUTINE_STATUS_LABELS: Readonly<Record<RoutineStatus, string>> = {
  ACTIVE: '运行中',
  PAUSED_MANUAL: '已暂停',
  PAUSED_INSUFFICIENT_CREDITS: '余额不足暂停',
  PAUSED_ERROR: '异常暂停',
  PAUSED_PERMISSION_REVOKED: '权限变更暂停',
};

export const ROUTINE_RUN_STATUS_LABELS: Readonly<Record<RoutineRunStatus, string>> = {
  RUNNING: '执行中',
  SUCCEEDED: '已投递',
  SKIPPED_CREDIT: '余额不足跳过',
  SKIPPED_QUIET: '静默期顺延',
  SKIPPED_COOLDOWN: '冷却期跳过',
  SKIPPED_NORMAL: '检测正常',
  FAILED: '执行失败',
};

export const WEEKDAY_ZH_LABELS: Readonly<Record<number, string>> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

/** 格式化中文自然频次（杜绝裸 Cron） */
export function formatScheduleConfigZh(config: RoutineScheduleConfig): string {
  if (config.cadence === 'DAILY') {
    return `每天 ${config.timeHm}`;
  }
  if (config.cadence === 'WEEKLY') {
    const dow = WEEKDAY_ZH_LABELS[config.dayOfWeek ?? 1] ?? '周一';
    return `每${dow} ${config.timeHm}`;
  }
  return `每月 ${config.dayOfMonth ?? 1} 号 ${config.timeHm}`;
}

/** 格式化阈值巡检规则中文描述 */
export function formatThresholdConfigZh(
  routineType: RoutineType,
  config: RoutineThresholdConfig,
): string {
  const cooldownHours = Math.round((config.cooldownMinutes / 60) * 10) / 10;
  const cooldownText = Number.isInteger(cooldownHours)
    ? `冷却 ${cooldownHours} 小时`
    : `冷却 ${config.cooldownMinutes} 分钟`;
  if (routineType === 'CREDIT_LOW_ALERT') {
    const cond =
      config.thresholdUnit === 'PERCENT_OF_GRANT'
        ? `低于月赠额 ${config.thresholdValue}%`
        : `低于 ${config.thresholdValue.toLocaleString('zh-CN')} 点`;
    return `可用能量点${cond} · ${cooldownText}`;
  }
  if (routineType === 'APPROVAL_EXPIRY_ALERT') {
    return `审批距超时不足 ${config.thresholdValue} 小时 · ${cooldownText}`;
  }
  return `桌面端离线超过 ${config.thresholdValue} 分钟 · ${cooldownText}`;
}

/** 格式化单条托管任务的规则摘要中文文案 */
export function formatRoutineRuleSummaryZh(input: {
  readonly routineType: RoutineType;
  readonly scheduleConfig: RoutineScheduleConfig | null;
  readonly thresholdConfig: RoutineThresholdConfig | null;
}): string {
  if (input.scheduleConfig) {
    return formatScheduleConfigZh(input.scheduleConfig);
  }
  if (input.thresholdConfig) {
    return formatThresholdConfigZh(input.routineType, input.thresholdConfig);
  }
  return ROUTINE_TYPE_LABELS[input.routineType];
}

/** 将 UTC ISO 或 Date 格式化为东八区 MM/DD HH:mm（供 COPY-04 等展示） */
export function formatChinaShortDateTime(dateInput: Date | string): string {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return '';
  const cst = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const mm = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(cst.getUTCDate()).padStart(2, '0');
  const hh = String(cst.getUTCHours()).padStart(2, '0');
  const mi = String(cst.getUTCMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}
