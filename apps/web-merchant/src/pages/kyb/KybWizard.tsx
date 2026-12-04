import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { KybStatus } from '@lingshu/shared/enums';
import { AppIcon, Button, Divider, Heading, InlineCallout, PageSkeleton, Text, UnderlineTabs } from '@lingshu/ui';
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
import { KybStatusBadge } from './kyb-fields';

function KybReentryNotice(props: { status: MerchantKybStatus }) {
  if (props.status.kybStatus === 'UNSUBMITTED') return null;
  const nextAt = props.status.capabilities.nextSelfRevokeAllowedAt;
  if (props.status.kybStatus === 'REVOKED' && nextAt) {
    return <InlineCallout tone="warn">{revokeRateLimitCopy(formatLocalDateTime(nextAt))}</InlineCallout>;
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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await kybApi.getStatus();
      setStatus(next);
      setBadgeStatus(next.kybStatus);
      setForceManual(false);
      if (props.surface === 'page') {
        setFormOpen(next.kybStatus === 'WITHDRAWN');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '企业认证状态加载失败');
    } finally {
      setLoading(false);
    }
  }, [props.surface]);

  useEffect(() => {
    void load();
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

  return (
    <div className="space-y-5">
      {isPage ? (
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <AppIcon hue="blue" size="md">
                <ShieldCheck className="size-4" aria-hidden="true" />
              </AppIcon>
              <div className="space-y-0.5">
                <Heading level={2} size="section">企业认证</Heading>
                <Text as="p" size="label" tone="muted">
                  同一企业主体认证通过后，全租户门店通用，解锁直播与 AI 外呼能力
                </Text>
              </div>
            </div>
            <KybStatusBadge status={displayStatus} />
          </div>
          {isOwner ? (
            <UnderlineTabs
              ariaLabel="企业认证视图切换"
              value={activeTab}
              onChange={(value) => setActiveTab(value as 'info' | 'history')}
              items={[
                { value: 'info', label: '认证信息' },
                { value: 'history', label: history.length > 0 ? `认证流水 (${history.length})` : '认证流水' },
              ]}
            />
          ) : (
            <Divider />
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <Text size="label" tone="muted">当前认证状态</Text>
          <KybStatusBadge status={displayStatus} />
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
              wide={isPage}
              initialDraft={props.initialDraft}
              onDraft={props.onDraft ?? (() => undefined)}
              onStatusChange={setBadgeStatus}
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
