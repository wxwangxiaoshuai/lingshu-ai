import { describe, expect, it } from 'vitest';
import {
  AI_DISCLOSURE_POLICY_TIERS,
  COMPLIANCE_AI_SCENE_LABELS,
  COMPLIANCE_AI_SCENES,
  COMPLIANCE_CHANNEL_LABELS,
  COMPLIANCE_CHANNELS,
  COMPLIANCE_DECISION_LABELS,
  COMPLIANCE_DECISIONS,
  COMPLIANCE_DICT_LAYER_LABELS,
  COMPLIANCE_DICT_LAYERS,
  COMPLIANCE_MATCH_MODE_LABELS,
  COMPLIANCE_MATCH_MODES,
  COMPLIANCE_REWRITE_PROVIDER_LABELS,
  COMPLIANCE_REWRITE_PROVIDERS,
  COMPLIANCE_SEVERITIES,
  COMPLIANCE_SEVERITY_LABELS,
  ComplianceCheckRequestSchema,
  CreateTenantWordEntryRequestSchema,
  UpdateTenantWordEntryRequestSchema,
  formatCronZh,
  formatMinuteOfDay,
  getJobDisplayName,
  JOB_QUEUE_LABELS,
  JOB_QUEUE_VALUES,
  JOB_STATE_LABELS,
  JOB_TRIGGER_SOURCE_LABELS,
  ASYNC_WORKLOAD_JOB_LABELS,
  ASYNC_WORKLOAD_JOB_NAME_VALUES,
  MAINTENANCE_JOB_LABELS,
  MAINTENANCE_JOB_NAME_VALUES,
  REQUIRED_QUEUE_JOB_HANDLERS,
  REWRITE_CANDIDATE_SOURCE_LABELS,
  REWRITE_CANDIDATE_SOURCES,
  REWRITE_CANDIDATE_STATUS_LABELS,
  REWRITE_CANDIDATE_STATUSES,
} from './index.js';

describe('jobs-labels & compliance-labels SSOT', () => {
  it('覆盖全部队列与周期守护任务中文映射', () => {
    for (const queue of JOB_QUEUE_VALUES) {
      expect(JOB_QUEUE_LABELS[queue]).toBeTruthy();
    }
    for (const jobName of MAINTENANCE_JOB_NAME_VALUES) {
      expect(MAINTENANCE_JOB_LABELS[jobName]).toBeTruthy();
      expect(getJobDisplayName(jobName)).toBe(MAINTENANCE_JOB_LABELS[jobName]);
    }
    for (const jobName of ASYNC_WORKLOAD_JOB_NAME_VALUES) {
      expect(ASYNC_WORKLOAD_JOB_LABELS[jobName]).toBeTruthy();
      expect(getJobDisplayName(jobName)).toBe(ASYNC_WORKLOAD_JOB_LABELS[jobName]);
    }
    expect(REQUIRED_QUEUE_JOB_HANDLERS.system_maintenance).toEqual(MAINTENANCE_JOB_NAME_VALUES);
    expect(REQUIRED_QUEUE_JOB_HANDLERS.viral_media_render).toEqual(['viral.video-render']);
    expect(REQUIRED_QUEUE_JOB_HANDLERS.async_workload).not.toContain('viral.video-render');
    expect(getJobDisplayName('custom.unknown')).toBe('custom.unknown');
    expect(JOB_STATE_LABELS.failed).toBe('失败');
    expect(JOB_TRIGGER_SOURCE_LABELS.dlq_replay).toBe('死信重放');
  });

  it('formatCronZh 正确解析常见东八区 Cron 并降级未知表达式', () => {
    expect(formatCronZh('*/1 * * * *')).toBe('每 1 分钟');
    expect(formatCronZh('*/15 * * * *')).toBe('每 15 分钟');
    expect(formatCronZh('0 * * * *')).toBe('每小时整点');
    expect(formatCronZh('15 * * * *')).toBe('每小时第 15 分钟');
    expect(formatCronZh('0 3 * * *')).toBe('每日 03:00');
    expect(formatCronZh('30 3 * * *')).toBe('每日 03:30');
    expect(formatCronZh('0 9 * * 1')).toBe('0 9 * * 1');
  });

  it('覆盖全部合规枚举中文映射与法定 AI 标识四档', () => {
    for (const layer of COMPLIANCE_DICT_LAYERS) {
      expect(COMPLIANCE_DICT_LAYER_LABELS[layer]).toBeTruthy();
    }
    for (const mode of COMPLIANCE_MATCH_MODES) {
      expect(COMPLIANCE_MATCH_MODE_LABELS[mode]).toBeTruthy();
    }
    for (const sev of COMPLIANCE_SEVERITIES) {
      expect(COMPLIANCE_SEVERITY_LABELS[sev]).toBeTruthy();
    }
    for (const dec of COMPLIANCE_DECISIONS) {
      expect(COMPLIANCE_DECISION_LABELS[dec]).toBeTruthy();
    }
    for (const ch of COMPLIANCE_CHANNELS) {
      expect(COMPLIANCE_CHANNEL_LABELS[ch]).toBeTruthy();
    }
    for (const scene of COMPLIANCE_AI_SCENES) {
      expect(COMPLIANCE_AI_SCENE_LABELS[scene]).toBeTruthy();
    }
    for (const status of REWRITE_CANDIDATE_STATUSES) {
      expect(REWRITE_CANDIDATE_STATUS_LABELS[status]).toBeTruthy();
    }
    for (const src of REWRITE_CANDIDATE_SOURCES) {
      expect(REWRITE_CANDIDATE_SOURCE_LABELS[src]).toBeTruthy();
    }
    for (const provider of COMPLIANCE_REWRITE_PROVIDERS) {
      expect(COMPLIANCE_REWRITE_PROVIDER_LABELS[provider]).toBeTruthy();
    }
    expect(AI_DISCLOSURE_POLICY_TIERS).toHaveLength(4);
  });

  it('formatMinuteOfDay 正确格式化并钳制边界值', () => {
    expect(formatMinuteOfDay(0)).toBe('00:00');
    expect(formatMinuteOfDay(480)).toBe('08:00');
    expect(formatMinuteOfDay(510)).toBe('08:30');
    expect(formatMinuteOfDay(1260)).toBe('21:00');
    expect(formatMinuteOfDay(1439)).toBe('23:59');
    expect(formatMinuteOfDay(-10)).toBe('00:00');
    expect(formatMinuteOfDay(2000)).toBe('23:59');
  });

  it('合规时间字段同时接受 UTC Z 与 +08:00 偏移量并拒绝非法格式', () => {
    for (const ts of ['2026-12-31T15:59:59.000Z', '2026-12-31T23:59:59+08:00']) {
      expect(
        ComplianceCheckRequestSchema.safeParse({ text: '测试文案', scheduledAt: ts }).success,
      ).toBe(true);
      expect(
        CreateTenantWordEntryRequestSchema.safeParse({
          layer: 'TENANT_WHITELIST',
          word: '美白淡斑',
          qualificationNote: '国妆特字',
          expiresAt: ts,
        }).success,
      ).toBe(true);
      expect(UpdateTenantWordEntryRequestSchema.safeParse({ expiresAt: ts }).success).toBe(true);
    }

    expect(
      ComplianceCheckRequestSchema.safeParse({ text: '测试文案', scheduledAt: '2026-12-31 23:59:59' })
        .success,
    ).toBe(false);
    expect(
      UpdateTenantWordEntryRequestSchema.safeParse({ expiresAt: 'not-a-date' }).success,
    ).toBe(false);
  });
});
