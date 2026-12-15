import { useCallback, useEffect, useState } from 'react';
import { KYB_STATUS_LABELS, type KybStatus } from '@lingshu/shared/enums';
import { Button, InlineCallout, PageSkeleton, SegmentedControl, Text, VerifyTip } from '@lingshu/ui';
import { kybApi, type MerchantKybStatus } from '../../api/kyb-api';
import { useMerchantSession } from '../../session/merchant-session';
import { KybAutoFlow, type AutoDraft, type ManualPrefill } from './KybAutoFlow';
import { KybManualForm } from './KybManualForm';
import { KybHistoryPanel } from './KybHistoryPanel';
import {
  KybApprovedPanel,
  KybGuideCard,
  KybPendingPanel,
  KybReadonlyPanel,
  KybStartOverview,
} from './KybStatusPanels';
import { formatLocalDateTime, remainingAttemptsForDisplay, resolveKybScreen } from './kyb-flow';
import { revokeRateLimitCopy } from './kyb-copy';
import { UPLOADED_LICENSE_NAME } from './kyb-upload';

function KybReentryNotice(props: { status: MerchantKybStatus }) {
  if (props.status.kybStatus === 'UNSUBMITTED') return null;
  const nextAt = props.status.capabilities.nextSelfRevokeAllowedAt;
  if (props.status.kybStatus === 'REVOKED' && nextAt) {
    return <VerifyTip tone="warn">{revokeRateLimitCopy(formatLocalDateTime(nextAt))}</VerifyTip>;
  }
  return null;
}

export function KybWizard(props: {
  surface: 'page' | 'gate';
  returnLabel?: string;
  initialDraft?: AutoDraft | null;
  onDraft?: (draft: AutoDraft) => void;
  onDone?: () => void;
  onNavigateAway?: () => void;
  onDismiss?: () => void;
}) {
  const { user } = useMerchantSession();
  const [status, setStatus] = useState<MerchantKybStatus | null>(null);
  const [badgeStatus, setBadgeStatus] = useState<KybStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [manualPrefill, setManualPrefill] = useState<ManualPrefill | null>(null);
  const [forceManual, setForceManual] = useState(false);
  const [activeTab, setActiveTab] = useState<'info' | 'history'>('info');
  const [formOpen, setFormOpen] = useState(props.surface === 'gate');

  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    if (!opts?.quiet) setLoading(true);
    setError(null);
    try {
      const next = await kybApi.getStatus();
      setStatus(next);
      setBadgeStatus(next.kybStatus);
      setForceManual(false);
      if (props.surface === 'page') {
        setFormOpen(next.kybStatus === 'WITHDRAWN' || next.kybStatus === 'UNSUBMITTED');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '企业认证状态加载失败');
    } finally {
      if (!opts?.quiet) setLoading(false);
    }
  }, [props.surface]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshQuiet = useCallback(() => {
    void load({ quiet: true });
  }, [load]);

  if (loading && !status) return <PageSkeleton variant="detail" />;
  if (error || !status) {
    return (
      <div className="space-y-4">
        <InlineCallout tone="error">{error ?? '企业认证状态加载失败'}</InlineCallout>
        <div className="flex justify-end">
          <Button type="button" variant="secondary" onClick={() => void load()}>重试</Button>
        </div>
      </div>
    );
  }

  const isOwner = user?.role === 'tenant_owner';
  const isPage = props.surface === 'page';
  const remaining = remainingAttemptsForDisplay(status.verification);
  const screen = resolveKybScreen({
    isOwner,
    eligible: status.eligibility.eligible,
    reasonCode: status.eligibility.reasonCode,
    kybStatus: status.kybStatus,
    remainingFreeAttempts: remaining,
  });
  const doneLabel = props.surface === 'gate' && props.returnLabel ? `返回${props.returnLabel}` : '完成';
  const showManual = forceManual || screen.kind === 'manual';
  const displayStatus = badgeStatus ?? status.kybStatus;
  const needsStartTrigger = isPage && !formOpen && (screen.kind === 'auto' || screen.kind === 'manual');
  const history = status.history ?? [];
  const attempts = status.attempts ?? [];
  const historyCount = attempts.length > 0 ? attempts.length : history.length;

  const rejectNotice = status.kybStatus === 'REJECTED' ? status.verification?.rejectReason : null;

  const onStatusChange = (next: KybStatus) => {
    setBadgeStatus(next);
    // 认证刚落库时立刻拉状态，避免点「认证流水」仍读到提交前的空列表
    if (next === 'APPROVED' || next === 'REJECTED' || next === 'MANUAL_REVIEW_PENDING') {
      refreshQuiet();
    }
  };

  return (
    <div>
      {isPage ? (
        <div className="verify-switch">
          {isOwner ? (
            <SegmentedControl
              aria-label="企业认证视图切换"
              size="sm"
              value={activeTab}
              onValueChange={(value) => {
                const next = value as 'info' | 'history';
                setActiveTab(next);
                if (next === 'history') refreshQuiet();
              }}
              options={[
                { value: 'info', label: '认证信息' },
                { value: 'history', label: historyCount > 0 ? `认证流水 · ${historyCount}` : '认证流水' },
              ]}
            />
          ) : (
            <Text size="label" weight="medium">认证信息</Text>
          )}
          {(activeTab === 'info' && screen.kind !== 'approved') || !isOwner ? (
            <Text as="small" size="label" tone="muted" className="verify-caption">{KYB_STATUS_LABELS[displayStatus]}</Text>
          ) : null}
        </div>
      ) : (
        <div className="verify-switch">
          <Text size="label" tone="muted">当前认证状态</Text>
          <Text as="small" size="label" tone="muted" className="verify-caption">{KYB_STATUS_LABELS[displayStatus]}</Text>
        </div>
      )}

      {isPage && isOwner && activeTab === 'history' ? (
        <KybHistoryPanel history={history} attempts={attempts} />
      ) : (
        <div className="space-y-5">
          {(screen.kind === 'auto' || showManual) && screen.kind !== 'guide' && screen.kind !== 'readonly' ? (
            <KybReentryNotice status={status} />
          ) : null}

          {screen.kind === 'guide' ? (
            <KybGuideCard copyId={screen.copyId} wide={isPage} onNavigateAway={props.onNavigateAway} onDismiss={props.onDismiss} />
          ) : null}

          {screen.kind === 'readonly' ? <KybReadonlyPanel status={status} /> : null}

          {needsStartTrigger ? (
            <KybStartOverview
              status={status}
              remaining={remaining}
              isManualOnly={screen.kind === 'manual'}
              onStart={() => setFormOpen(true)}
            />
          ) : null}

          {!needsStartTrigger && screen.kind === 'auto' && !showManual ? (
            <KybAutoFlow
              remaining={remaining}
              doneLabel={doneLabel}
              notice={rejectNotice}
              wide={isPage}
              initialDraft={props.initialDraft}
              onDraft={props.onDraft ?? (() => undefined)}
              onStatusChange={onStatusChange}
              onCancel={isPage ? () => setFormOpen(false) : undefined}
              onDone={() => {
                if (props.surface === 'gate') props.onDone?.();
                else void load();
              }}
              onPaymentRequired={() => void load()}
              onManual={(prefill) => {
                setManualPrefill(prefill);
                setForceManual(true);
              }}
            />
          ) : null}

          {!needsStartTrigger && showManual && screen.kind !== 'guide' && screen.kind !== 'readonly' ? (
            <KybManualForm
              wide={isPage}
              prefill={manualPrefill ?? (status.verification ? {
                entityType: status.verification.entityType,
                companyName: status.verification.companyName,
                creditCode: status.verification.creditCode,
                legalPersonName: status.verification.legalPersonName,
                license: status.verification.licenseFileId
                  ? {
                    fileId: status.verification.licenseFileId,
                    name: UPLOADED_LICENSE_NAME,
                    sizeBytes: 0,
                    mimeType: status.verification.materials?.find(file => file.kind === 'license')?.mimeType,
                    previewUrl: status.verification.licensePreviewUrl,
                  }
                  : null,
              } : null)}
              onCancel={isPage && status.kybStatus !== 'WITHDRAWN' ? () => setFormOpen(false) : undefined}
              onSubmitted={() => void load()}
            />
          ) : null}

          {screen.kind === 'pending' && !showManual ? (
            <KybPendingPanel status={status} wide={isPage} onChanged={() => void load()} />
          ) : null}

          {screen.kind === 'approved' && status.verification ? (
            <KybApprovedPanel verification={status.verification} status={status} wide={isPage} onChanged={() => void load()} />
          ) : null}
        </div>
      )}
    </div>
  );
}
