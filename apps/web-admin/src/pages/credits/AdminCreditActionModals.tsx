import { useEffect, useRef, useState } from 'react';
import type { CreditAccountStatus, CreditBucketCategory, TenantId } from '@lingshu/shared';
import {
  Accordion,
  Button,
  FormField,
  InlineCallout,
  Modal,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  adminCreditApi,
  yuanStringToMicros,
  type AdminCreditSummaryDto,
  type ReconcileAccountDto,
} from '../../api/credit-api';
import { ApiHttpError } from '../../api-client';
import { ADMIN_ADJUST_BUCKET_OPTIONS } from './credit-labels';

function generateSilentIdemKey(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `adj_${Date.now()}_${raw}`;
}

export function AdjustCreditsModal(props: {
  readonly open: boolean;
  readonly tenantId: TenantId;
  readonly tenantName: string;
  readonly summary: AdminCreditSummaryDto;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRefreshSummary: () => Promise<void>;
  readonly onSucceeded: () => void;
}) {
  const [direction, setDirection] = useState<'add' | 'sub'>('add');
  const [pointsText, setPointsText] = useState('');
  const [reason, setReason] = useState('');
  const [bucketCategory, setBucketCategory] = useState<CreditBucketCategory>('CUSTOM');
  const [priorityText, setPriorityText] = useState('2');
  const [expiresAtText, setExpiresAtText] = useState('');
  const [refundable, setRefundable] = useState(false);
  const [unitYuanText, setUnitYuanText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);

  // 静默托管幂等键（BR-08）：界面不暴露，参数变更时自动刷新新键
  const idemKeyRef = useRef<string>(generateSilentIdemKey());

  useEffect(() => {
    if (props.open) {
      idemKeyRef.current = generateSilentIdemKey();
      setDirection('add');
      setPointsText('');
      setReason('');
      setBucketCategory('CUSTOM');
      setPriorityText('2');
      setExpiresAtText('');
      setRefundable(false);
      setUnitYuanText('');
      setConflictMsg(null);
    }
  }, [props.open]);

  const pointsNum = Number(pointsText);
  const isPointsValid = Number.isInteger(pointsNum) && pointsNum > 0;
  const exceedsNetAvailable = direction === 'sub' && isPointsValid && pointsNum > props.summary.signedNetAvailablePoints;
  const reasonTrimmed = reason.trim();
  const isReasonValid = reasonTrimmed.length >= 2 && reasonTrimmed.length <= 200;
  const unitMicros = direction === 'add' ? yuanStringToMicros(unitYuanText) : 0;
  const priorityNum = Number(priorityText);
  const isPriorityValid = direction === 'sub' || (Number.isInteger(priorityNum) && priorityNum >= 1 && priorityNum <= 100);

  const canSubmit =
    !submitting && isPointsValid && !exceedsNetAvailable && isReasonValid && unitMicros !== null && isPriorityValid;

  const handleSubmit = async () => {
    if (!canSubmit || unitMicros === null) return;
    setSubmitting(true);
    setConflictMsg(null);
    try {
      const deltaPoints = direction === 'add' ? pointsNum : -pointsNum;
      await adminCreditApi.adjustCredits({
        tenantId: props.tenantId,
        deltaPoints,
        reason: reasonTrimmed,
        idempotencyKey: idemKeyRef.current,
        ...(direction === 'add'
          ? {
              bucketCategory,
              priority: priorityNum,
              expiresAt: expiresAtText.trim() ? `${expiresAtText.trim()}T23:59:59.999+08:00` : null,
              refundable,
              unitValueMicros: unitMicros,
            }
          : {}),
      });
      toast.success(direction === 'add' ? '正向增发调账已完成' : '负向扣减调账已完成');
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      if (err instanceof ApiHttpError && err.code === 'CREDIT_INSUFFICIENT_BALANCE_FOR_ADJUST') {
        setConflictMsg(
          `扣减点数超过当前净可用积分（${props.summary.signedNetAvailablePoints.toLocaleString()} 点，已扣除在途冻结）。请调整扣减额度或刷新最新余额后重试。`,
        );
      } else {
        toast.error(err instanceof ApiHttpError ? err.message : '人工调账失败，请稍后重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`人工积分调账 · ${props.tenantName}`}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" disabled={!canSubmit} loading={submitting} onClick={() => void handleSubmit()}>
            确认提交调账
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Surface tone="plain" border="hairline" radius="md" padding="sm" className="grid grid-cols-3 gap-2">
          <div>
            <Text size="label" tone="muted">净可用上限</Text>
            <Text as="div" size="body" weight="semibold" mono>
              {props.summary.signedNetAvailablePoints.toLocaleString()} 点
            </Text>
          </div>
          <div>
            <Text size="label" tone="muted">在途冻结</Text>
            <Text as="div" size="body" weight="semibold" mono>
              {props.summary.heldPoints.toLocaleString()} 点
            </Text>
          </div>
          <div>
            <Text size="label" tone="muted">待补扣透支</Text>
            <Text as="div" size="body" weight="semibold" mono tone={props.summary.overdraftPoints > 0 ? 'danger' : 'default'}>
              {props.summary.overdraftPoints.toLocaleString()} 点
            </Text>
          </div>
        </Surface>

        <FormField label="调账方向">
          {() => (
            <SegmentedControl
              aria-label="选择调账方向"
              value={direction}
              onValueChange={(v) => {
                setDirection(v as 'add' | 'sub');
                idemKeyRef.current = generateSilentIdemKey();
                setConflictMsg(null);
              }}
              options={[
                { value: 'add', label: '正向增发 (+)' },
                { value: 'sub', label: '负向扣减 (-)' },
              ]}
            />
          )}
        </FormField>

        {direction === 'add' && props.summary.overdraftPoints > 0 ? (
          <InlineCallout tone="info">
            该租户当前存在 {props.summary.overdraftPoints.toLocaleString()} 点待补扣透支，本次增发将优先自动抵扣透支额，剩余点数建新桶入账。
          </InlineCallout>
        ) : null}

        <FormField
          label="变动点数（正整数）"
          error={
            exceedsNetAvailable
              ? `扣减点数超过当前净可用积分（${props.summary.signedNetAvailablePoints.toLocaleString()} 点，已扣除在途冻结）。请调整扣减额度或刷新最新余额后重试。`
              : pointsText !== '' && !isPointsValid
                ? '请输入大于 0 的整数点数'
                : undefined
          }
        >
          {(ctrl) => (
            <TextInput
              {...ctrl}
              name="deltaPoints"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              placeholder="例如：500…"
              value={pointsText}
              onChange={(e) => {
                setPointsText(e.target.value);
                idemKeyRef.current = generateSilentIdemKey();
                setConflictMsg(null);
              }}
            />
          )}
        </FormField>

        {conflictMsg ? (
          <InlineCallout tone="error">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{conflictMsg}</span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  setConflictMsg(null);
                  void props.onRefreshSummary();
                }}
              >
                刷新最新余额
              </Button>
            </div>
          </InlineCallout>
        ) : null}

        <FormField
          label="调账原因（2~200 字）"
          error={reason !== '' && !isReasonValid ? '调账原因需为 2~200 字' : undefined}
        >
          {(ctrl) => (
            <Textarea
              {...ctrl}
              name="reason"
              placeholder="请输入财务/客诉工单号及调账说明"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                idemKeyRef.current = generateSilentIdemKey();
              }}
            />
          )}
        </FormField>

        {direction === 'add' ? (
          <Accordion
            type="single"
            collapsible
            items={[
              {
                value: 'advanced',
                title: '高级设置（选填）',
                meta: '桶类型 / 优先级 / 过期日 / 单价',
                content: (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-2 gap-3">
                      <FormField label="积分桶类型">
                        {() => (
                          <SelectInput
                            aria-label="选择积分桶类型"
                            value={bucketCategory}
                            onValueChange={(v) => setBucketCategory(v as CreditBucketCategory)}
                            options={ADMIN_ADJUST_BUCKET_OPTIONS}
                          />
                        )}
                      </FormField>
                      <FormField
                        label="消耗优先级（1~100）"
                        description="数字越小越优先消耗"
                        error={!isPriorityValid ? '请输入 1~100 的整数' : undefined}
                      >
                        {(ctrl) => (
                          <TextInput
                            {...ctrl}
                            name="priority"
                            inputMode="numeric"
                            autoComplete="off"
                            spellCheck={false}
                            value={priorityText}
                            onChange={(e) => setPriorityText(e.target.value)}
                          />
                        )}
                      </FormField>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <FormField label="过期日期（留空长期有效）">
                        {(ctrl) => (
                          <TextInput
                            {...ctrl}
                            name="expiresAt"
                            type="date"
                            autoComplete="off"
                            value={expiresAtText}
                            onChange={(e) => setExpiresAtText(e.target.value)}
                          />
                        )}
                      </FormField>
                      <FormField
                        label="单点折算价（元/点）"
                        description="留空为 0，最多 6 位小数"
                        error={unitMicros === null ? '请输入非负数字（最多 6 位小数）' : undefined}
                      >
                        {(ctrl) => (
                          <TextInput
                            {...ctrl}
                            name="unitYuan"
                            inputMode="decimal"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="0.001…"
                            value={unitYuanText}
                            onChange={(e) => setUnitYuanText(e.target.value)}
                          />
                        )}
                      </FormField>
                    </div>
                    <div className="flex items-center justify-between">
                      <Text size="label" tone="muted">支持按约退款回收</Text>
                      <Switch aria-label="支持按约退款回收" checked={refundable} onCheckedChange={setRefundable} />
                    </div>
                  </div>
                ),
              },
            ]}
          />
        ) : null}
      </div>
    </Modal>
  );
}

export function FreezeAccountModal(props: {
  readonly open: boolean;
  readonly tenantId: TenantId;
  readonly tenantName: string;
  readonly currentStatus: CreditAccountStatus;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSucceeded: () => void;
}) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (props.open) setReason('');
  }, [props.open]);

  const willFreeze = props.currentStatus === 'ACTIVE';
  const targetStatus: CreditAccountStatus = willFreeze ? 'FROZEN' : 'ACTIVE';
  const reasonTrimmed = reason.trim();
  const valid = reasonTrimmed.length >= 2 && reasonTrimmed.length <= 200;

  const handleConfirm = async () => {
    if (!valid || submitting) return;
    setSubmitting(true);
    try {
      await adminCreditApi.updateAccountStatus(props.tenantId, {
        status: targetStatus,
        reason: reasonTrimmed,
      });
      toast.success(willFreeze ? '已冻结该租户积分账户' : '已解冻该租户积分账户');
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      toast.error(err instanceof ApiHttpError ? err.message : '操作失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={willFreeze ? `冻结积分账户 · ${props.tenantName}` : `解冻积分账户 · ${props.tenantName}`}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant={willFreeze ? 'danger' : 'primary'}
            disabled={!valid || submitting}
            loading={submitting}
            onClick={() => void handleConfirm()}
          >
            {willFreeze ? '确认冻结账户' : '确认解冻账户'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <InlineCallout tone={willFreeze ? 'error' : 'info'}>
          {willFreeze
            ? '冻结后该租户将无法发起新的积分预冻结或直接扣费，已在途的冻结单不受影响，可随时解冻恢复。'
            : '解冻后该租户将立即恢复正常的算力积分预冻结与扣费能力。'}
        </InlineCallout>
        <FormField
          label="操作原因（必填，2~200 字）"
          error={reason !== '' && !valid ? '操作原因需为 2~200 字' : undefined}
        >
          {(ctrl) => (
            <Textarea
              {...ctrl}
              placeholder={willFreeze ? '请输入风控冻结原因' : '请输入解冻说明'}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}

export function CalibrateBalanceModal(props: {
  readonly open: boolean;
  readonly tenantId: TenantId;
  readonly tenantName: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSucceeded: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ReconcileAccountDto | null>(null);

  useEffect(() => {
    if (props.open) setResult(null);
  }, [props.open]);

  const handleRun = async () => {
    setRunning(true);
    try {
      const res = await adminCreditApi.reconcileAccount(props.tenantId);
      setResult(res);
      props.onSucceeded();
    } catch (err) {
      toast.error(err instanceof ApiHttpError ? err.message : '余额校准失败，请稍后重试');
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={result ? `余额校准结果 · ${props.tenantName}` : `核对并校准该租户积分余额`}
      footer={
        result ? (
          <Button type="button" variant="primary" onClick={() => props.onOpenChange(false)}>
            完成
          </Button>
        ) : (
          <>
            <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
              取消
            </Button>
            <Button type="button" variant="primary" loading={running} onClick={() => void handleRun()}>
              立即校准
            </Button>
          </>
        )
      }
    >
      {!result ? (
        <Text as="p" size="body" tone="muted">
          系统将按明细流水重新核对余额、清理已过期积分，并同步实时扣费额度。该操作不会凭空增减商家资产，常用于排查「页面余额与实际扣费不一致」问题。
        </Text>
      ) : (
        <div className="space-y-4">
          <InlineCallout tone={result.invariantsOk ? 'info' : 'error'}>
            {result.invariantsOk
              ? result.redisDrift
                ? '账本明细核对一致，原实时扣费额度存在偏差，已自动同步修正。'
                : '账本明细核对一致，实时扣费额度已同步，无需额外处理。'
              : `检出 ${result.anomalies.length} 项账本异常，已记录告警日志并同步最新净可用额度。`}
          </InlineCallout>

          <Surface border="hairline" radius="md" padding="md" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <Text size="label" tone="muted">账本一致性</Text>
              <StatusBadge tone={result.invariantsOk ? 'green' : 'red'}>
                {result.invariantsOk ? '一致（无异常）' : `发现异常（${result.anomalies.length} 项）`}
              </StatusBadge>
            </div>
            <div className="flex items-center justify-between gap-2">
              <Text size="label" tone="muted">清理已过期积分</Text>
              <Text size="body" mono>{result.expiredBucketsCleaned} 批</Text>
            </div>
            <div className="flex items-center justify-between gap-2">
              <Text size="label" tone="muted">校准后净可用积分</Text>
              <Text size="body" weight="semibold" mono>
                {result.pgSignedNetAvailable.toLocaleString()} 点
              </Text>
            </div>
            <div className="flex items-center justify-between gap-2">
              <Text size="label" tone="muted">实时扣费额度同步</Text>
              <Text size="label">
                {result.redisDrift
                  ? `原存在偏差（${(result.redisBefore ?? 0).toLocaleString()} 点），已自动同步修正`
                  : '原已一致，无需修正'}
              </Text>
            </div>
          </Surface>
        </div>
      )}
    </Modal>
  );
}
