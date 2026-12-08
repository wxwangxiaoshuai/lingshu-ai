import { useCallback, useEffect, useState } from 'react';
import {
  AI_DISCLOSURE_POLICY_TIERS,
  COMPLIANCE_LIMITS,
  formatMinuteOfDay,
} from '@lingshu/shared';
import {
  Button,
  Card,
  Divider,
  FormField,
  Heading,
  InlineCallout,
  PageSkeleton,
  SelectInput,
  StatusBadge,
  Surface,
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

      <Card padding="lg" className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <Heading level={3} size="section">
              东八区触达时段策略
            </Heading>
            <Text as="p" size="label" tone="muted">
              控制 AI 外呼、企微群发与自动触达任务允许执行的时间窗口，全门店共享生效。
            </Text>
          </div>
          <StatusBadge tone="blue">
            法定红线：{formatMinuteOfDay(legalStart)}–{formatMinuteOfDay(legalEnd)}
          </StatusBadge>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="允许开始时间（东八区）">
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

          <FormField label="允许结束时间（东八区）">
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
        </div>

        <Surface tone="subtle" border="hairline" radius="md" padding="sm" className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="label" tone="muted">
              当前已选触达窗口
            </Text>
            <Text size="body" mono weight="medium" tone={isRangeValid ? 'default' : 'danger'}>
              {formatMinuteOfDay(startMinute)} – {formatMinuteOfDay(endMinute)}（UTC+8）
            </Text>
          </div>
          <Text as="p" size="label" tone="muted">
            超出该窗口的触达任务将被合规闸门拦截并推迟至下一个允许时段。
          </Text>
        </Surface>

        {!isRangeValid ? (
          <InlineCallout tone="error">
            触达时段须在法定时间 {formatMinuteOfDay(legalStart)}–{formatMinuteOfDay(legalEnd)}{' '}
            内，且开始时间需早于结束时间
          </InlineCallout>
        ) : null}

        <div className="flex justify-end">
          <Button
            variant="primary"
            disabled={!isRangeValid}
            loading={saving}
            onClick={() => void handleSave()}
          >
            保存触达时段
          </Button>
        </div>
      </Card>

      <Card padding="lg" className="space-y-4">
        <div className="space-y-1">
          <Heading level={3} size="section">
            平台 AI 标识分级规范（法定只读）
          </Heading>
          <Text as="p" size="label" tone="muted">
            依据生成式人工智能内容标识相关法定要求，以下分级策略由平台统一强制执行，不支持关闭或降级。
          </Text>
        </div>

        <Divider />

        <div className="space-y-3">
          {AI_DISCLOSURE_POLICY_TIERS.map((tier) => (
            <Surface
              key={tier.scene}
              tone="subtle"
              border="hairline"
              radius="md"
              padding="sm"
              className="space-y-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="body" weight="medium">
                  {tier.label}
                </Text>
                <StatusBadge tone={tier.tone}>{tier.requirement}</StatusBadge>
              </div>
              <Text as="p" size="label" tone="muted">
                {tier.description}
              </Text>
              {tier.standardNotice ? (
                <Text as="p" size="label" tone="default">
                  标准声明示例：「{tier.standardNotice}」
                </Text>
              ) : null}
            </Surface>
          ))}
        </div>
      </Card>
    </div>
  );
}
