import { useCallback, useEffect, useState } from 'react';
import {
  AI_DISCLOSURE_POLICY_TIERS,
  COMPLIANCE_LIMITS,
  formatMinuteOfDay,
} from '@lingshu/shared';
import {
  Button,
  ComplianceNormRow,
  FormField,
  Heading,
  InlineCallout,
  PageSkeleton,
  ReachTimeTrack,
  SelectInput,
  Text,
  toast,
} from '@lingshu/ui';
import { handleMerchantApiError } from '../../api-client';
import { merchantComplianceApi } from '../../api/compliance-api';

/** 00:00–23:45 每 15 分钟步进，允许选出 07:30 / 21:30 触发前端红线校验（DR-04 / AC-10） */
const TIME_STEP_OPTIONS = Array.from({ length: 96 }, (_, idx) => {
  const minute = idx * 15;
  return { value: String(minute), label: formatMinuteOfDay(minute) };
});

export function ReachPolicyTab() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [startMinute, setStartMinute] = useState<number>(
    COMPLIANCE_LIMITS.DEFAULT_REACH_START_MINUTE,
  );
  const [endMinute, setEndMinute] = useState<number>(COMPLIANCE_LIMITS.DEFAULT_REACH_END_MINUTE);
  const [legalStart, setLegalStart] = useState<number>(COMPLIANCE_LIMITS.LEGAL_REACH_START_MINUTE);
  const [legalEnd, setLegalEnd] = useState<number>(COMPLIANCE_LIMITS.LEGAL_REACH_END_MINUTE);

  const loadPolicy = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const policy = await merchantComplianceApi.getPolicy();
      setStartMinute(policy.reachStartMinute);
      setEndMinute(policy.reachEndMinute);
      setLegalStart(policy.legalStartMinute);
      setLegalEnd(policy.legalEndMinute);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载触达策略失败');
      handleMerchantApiError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPolicy();
  }, [loadPolicy]);

  const isRangeValid =
    startMinute >= legalStart && endMinute <= legalEnd && startMinute < endMinute;

  const handleSave = async () => {
    if (!isRangeValid) return;
    setSaving(true);
    try {
      const updated = await merchantComplianceApi.updatePolicy({
        reachStartMinute: startMinute,
        reachEndMinute: endMinute,
      });
      setStartMinute(updated.reachStartMinute);
      setEndMinute(updated.reachEndMinute);
      toast.success('触达时段策略已保存并全门店生效');
    } catch (err) {
      handleMerchantApiError(err);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <PageSkeleton variant="detail" />;
  }

  return (
    <div className="space-y-6">
      {loadError ? (
        <InlineCallout tone="error">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>加载策略失败：{loadError}</span>
            <Button variant="secondary" size="sm" onClick={() => void loadPolicy()}>
              重新加载
            </Button>
          </div>
        </InlineCallout>
      ) : null}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Heading level={3} size="section">
            允许触达时段
          </Heading>
          <Text size="label" tone="muted">
            东八区 · 全门店共享 · 法定红线 {formatMinuteOfDay(legalStart)}–{formatMinuteOfDay(legalEnd)}
          </Text>
        </div>
        <Text as="p" size="label" tone="muted">
          AI 外呼、企微群发和自动触达共用此窗口。超出时段的任务将顺延。拖动两端调整起止时间，拖动中间平移时段。也可在下方选择时间。
        </Text>

        <ReachTimeTrack
          startMinute={startMinute}
          endMinute={endMinute}
          legalStartMinute={legalStart}
          legalEndMinute={legalEnd}
          onChange={({ startMinute: nextStart, endMinute: nextEnd }) => {
            setStartMinute(nextStart);
            setEndMinute(nextEnd);
          }}
        />

        <div className="flex flex-wrap items-end gap-3">
          <FormField label="开始时间">
            {(c) => (
              <SelectInput
                id={c.id}
                aria-label="允许开始时间"
                value={String(startMinute)}
                onValueChange={(v) => setStartMinute(Number(v))}
                options={TIME_STEP_OPTIONS}
              />
            )}
          </FormField>
          <Text size="label" tone="muted">至</Text>
          <FormField label="结束时间">
            {(c) => (
              <SelectInput
                id={c.id}
                aria-label="允许结束时间"
                value={String(endMinute)}
                onValueChange={(v) => setEndMinute(Number(v))}
                options={TIME_STEP_OPTIONS}
              />
            )}
          </FormField>
          <Button
            variant="primary"
            disabled={!isRangeValid}
            loading={saving}
            onClick={() => void handleSave()}
          >
            保存触达时段
          </Button>
        </div>

        {!isRangeValid ? (
          <InlineCallout tone="error">
            触达时段须在法定时间 {formatMinuteOfDay(legalStart)}–{formatMinuteOfDay(legalEnd)}{' '}
            内，且开始时间需早于结束时间
          </InlineCallout>
        ) : (
          <Text as="p" size="label" tone="muted" role="status">
            当前窗口 {formatMinuteOfDay(startMinute)} – {formatMinuteOfDay(endMinute)}（UTC+8）
          </Text>
        )}
      </div>

      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Heading level={3} size="section">
            平台 AI 标识规范
          </Heading>
          <Text size="label" tone="muted">只读 · 平台强制</Text>
        </div>
        {AI_DISCLOSURE_POLICY_TIERS.map((tier) => (
          <ComplianceNormRow key={tier.scene} title={tier.label}>
            {tier.description}
            {tier.standardNotice ? ` 示例：「${tier.standardNotice}」` : ''}
          </ComplianceNormRow>
        ))}
      </div>
    </div>
  );
}
