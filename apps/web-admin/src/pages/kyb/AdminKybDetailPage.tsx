import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Maximize2, RefreshCw } from 'lucide-react';
import {
  Button,
  DocumentPreview,
  InlineCallout,
  OpsKvRow,
  OpsStateDot,
  PageContainer,
  PageSkeleton,
  Tabs,
  Text,
} from '@lingshu/ui';
import { ApiHttpError, handleAdminApiError } from '../../api-client';
import { adminKybApi, type AdminKybDetail } from '../../api/kyb-api';
import { useAdminSession } from '../../session/admin-session';
import { AdminKybReviewActions, AdminKybRevokeActions } from './AdminKybActionPanels';
import { AdminKybHistoryGroups } from './AdminKybHistoryGroups';
import {
  ADMIN_KYB_STATUS_LABEL,
  formatDateTime,
  kybOpsTone,
} from './kyb-labels';

function newKey(): string {
  return crypto.randomUUID();
}

/** 证照纸面预览：对齐原型 `.paper` */
function LicensePaper(props: {
  url: string | null;
  supplements: readonly string[];
  companyName: string;
  creditCode: string;
  onRefresh: () => void;
}) {
  const [index, setIndex] = useState<number | null>(null);
  const files = [
    ...(props.url ? [{ name: '营业执照原件', fileId: 'license', previewUrl: props.url }] : []),
    ...props.supplements.map((previewUrl, i) => ({ name: '补充材料 ' + (i + 1), fileId: String(i), previewUrl })),
  ];
  const pdf = /\.pdf(?:$|[?#])/i.test(props.url ?? '');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [props.url]);

  return (
    <div className="admin-ops-paper">
      <small>证照预览</small>
      <h3>营业执照</h3>
      {props.url && !failed && !pdf ? (
        <img
          src={props.url}
          alt="营业执照原件"
          width={480}
          height={220}
          onError={() => setFailed(true)}
        />
      ) : (
        <>
          <Text size="body" weight="semibold">
            {props.companyName}
          </Text>
          <Text size="label" mono tone="muted">
            {props.creditCode}
          </Text>
          <Text size="label" tone="muted">
            {props.url ? failed ? '预览链接已失效，请刷新后重试' : 'PDF 文档' : '暂时无法预览营业执照原件'}
          </Text>
        </>
      )}
      <div className="admin-ops-end-ops" style={{ marginTop: 4, justifyContent: 'center' }}>
        {props.url ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setIndex(0)}
          >
            {pdf ? '预览 PDF' : '查看原图'}
            <Maximize2 className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null}
        {props.supplements.length > 0 && <Button variant="text" size="sm" onClick={() => setIndex(props.url ? 1 : 0)}>
          补充材料 · {props.supplements.length}
        </Button>}
        {index !== null && <DocumentPreview files={files} index={index} onIndexChange={setIndex} onClose={() => setIndex(null)} />}
        <Button type="button" variant="text" size="sm" onClick={props.onRefresh}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          刷新预览
        </Button>
      </div>
    </div>
  );
}

/** 管理端企业认证详情：对齐原型 `review()` 返回队列 / 双 Tab / 左右对照 / 底部操作 */
export function AdminKybDetailPage() {
  const { kybId } = useParams<{ kybId: string }>();
  const navigate = useNavigate();
  const { permissions } = useAdminSession();
  const canReview = permissions.includes('admin.kyb.review');

  const [tab, setTab] = useState<'info' | 'history'>('info');
  const [detail, setDetail] = useState<AdminKybDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [resetAttempts, setResetAttempts] = useState(false);
  const [busy, setBusy] = useState(false);
  const ticketRef = useRef(0);

  const load = useCallback(async (id: string) => {
    const ticket = ++ticketRef.current;
    setDetail(null);
    setError(null);
    try {
      const next = await adminKybApi.detail(id);
      if (ticket !== ticketRef.current) return;
      setDetail(next);
    } catch (err) {
      if (ticket !== ticketRef.current) return;
      handleAdminApiError(err, { onFallback: (message) => setError(message) });
    }
  }, []);

  useEffect(() => {
    setRejecting(false);
    setRevoking(false);
    setNote('');
    setReason('');
    setResetAttempts(false);
    setTab('info');
    if (!kybId) return;
    void load(kybId);
  }, [kybId, load]);

  const verification = detail && detail.verification.id === kybId ? detail.verification : null;

  const submitReview = async (decision: 'APPROVE' | 'REJECT') => {
    if (!kybId) return;
    setBusy(true);
    try {
      await adminKybApi.review(kybId, {
        decision,
        reviewNote: decision === 'REJECT' ? note.trim() : undefined,
        idempotencyKey: newKey(),
      });
      setRejecting(false);
      setNote('');
      await load(kybId);
    } catch (err) {
      showActionError(err, setError, () => {
        if (kybId) void load(kybId);
      });
    } finally {
      setBusy(false);
    }
  };

  const submitRevoke = async () => {
    if (!kybId) return;
    setBusy(true);
    try {
      await adminKybApi.revoke(kybId, {
        reason: reason.trim(),
        resetFreeAttempts: resetAttempts,
        idempotencyKey: newKey(),
      });
      setRevoking(false);
      setReason('');
      setResetAttempts(false);
      await load(kybId);
    } catch (err) {
      showActionError(err, setError, () => {
        if (kybId) void load(kybId);
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageContainer
      title="企业认证详情"
      description={verification ? verification.id : '查看证照原件、申报资料并完成合规审批'}
      width="workspace"
    >
      <div className="admin-ops">
        <div className="admin-ops-intro">
          <Button type="button" variant="text" size="sm" onClick={() => void navigate('/kyb')}>
            ← 返回认证队列
          </Button>
          {verification ? (
            <Text as="span" size="label" mono tone="muted" className="ml-2">
              {verification.id}
            </Text>
          ) : null}
        </div>

        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        {!detail || !verification || !kybId ? (
          <section className="admin-ops-panel">
            <PageSkeleton variant="detail" label="正在读取认证档案" />
          </section>
        ) : (
          <section className="admin-ops-panel">
            <div className="admin-ops-panel-head">
              <h2>{verification.companyName}</h2>
              <OpsStateDot tone={kybOpsTone(verification.status)}>
                {ADMIN_KYB_STATUS_LABEL[verification.status]}
              </OpsStateDot>
            </div>

            <Tabs
              ariaLabel="认证详情视图切换"
              value={tab}
              onChange={(value) => setTab(value as 'info' | 'history')}
              items={[
                { value: 'info', label: '认证档案信息' },
                {
                  value: 'history',
                  label: `认证流水 (${detail.tenantVerifications.length})`,
                },
              ]}
            />

            {tab === 'history' ? (
              <div className="mt-3">
                <div className="admin-ops-trail" aria-label="认证进度摘要">
                  提交认证 · {formatDateTime(verification.createdAt)}
                  <hr />
                  实名核验记录 · {verification.creditCode}
                  <hr />
                  当前进度 · {ADMIN_KYB_STATUS_LABEL[verification.status]}
                </div>
                <AdminKybHistoryGroups detail={detail} currentKybId={kybId} />
              </div>
            ) : (
              <>
                <div className="admin-ops-compare">
                  <LicensePaper
                    url={detail.licensePreviewUrl}
                    supplements={detail.supplementPreviewUrls}
                    companyName={verification.companyName}
                    creditCode={verification.creditCode}
                    onRefresh={() => void load(kybId)}
                  />
                  <div className="admin-ops-block">
                    <h3>企业申报资料</h3>
                    <OpsKvRow label="企业名称" value={verification.companyName} />
                    <OpsKvRow label="信用代码" value={verification.creditCode} mono />
                    <OpsKvRow
                      label="法定代表人"
                      value={`${verification.legalPersonName} · ${verification.legalPersonIdMasked}`}
                    />
                    <OpsKvRow
                      label="剩余免费核验"
                      value={`${verification.remainingFreeAttempts} 次`}
                      mono
                    />
                    <OpsKvRow label="所属租户" value={verification.tenantId} mono />
                    <OpsKvRow label="提交时间" value={formatDateTime(verification.createdAt)} mono />
                    {verification.verifiedAt ? (
                      <OpsKvRow
                        label="认证时间"
                        value={formatDateTime(verification.verifiedAt)}
                        mono
                      />
                    ) : null}
                    {verification.appealNote ? (
                      <OpsKvRow label="申诉说明" value={verification.appealNote} />
                    ) : null}
                    {verification.rejectReason ? (
                      <OpsKvRow label="驳回原因" value={verification.rejectReason} />
                    ) : null}
                    {verification.revokedReason ? (
                      <OpsKvRow label="撤销原因" value={verification.revokedReason} />
                    ) : null}
                  </div>
                </div>

                {canReview && verification.status === 'MANUAL_REVIEW_PENDING' ? (
                  <AdminKybReviewActions
                    busy={busy}
                    rejecting={rejecting}
                    note={note}
                    onNote={setNote}
                    onRejecting={setRejecting}
                    onApprove={() => void submitReview('APPROVE')}
                    onReject={() => void submitReview('REJECT')}
                  />
                ) : canReview && verification.status === 'APPROVED' ? (
                  <AdminKybRevokeActions
                    busy={busy}
                    open={revoking}
                    reason={reason}
                    resetAttempts={resetAttempts}
                    onOpen={setRevoking}
                    onReason={setReason}
                    onReset={setResetAttempts}
                    onConfirm={() => void submitRevoke()}
                  />
                ) : (
                  <div className="admin-ops-end-ops">
                    <Text size="label" tone="muted">
                      {canReview
                        ? `该认证单处于「${ADMIN_KYB_STATUS_LABEL[verification.status]}」状态，当前无需审批或撤销操作。`
                        : '当前账号仅有只读查看权限，如需审批或合规撤销请联系平台合规审核员。'}
                    </Text>
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </PageContainer>
  );
}

function showActionError(err: unknown, setError: (message: string) => void, refresh: () => void) {
  if (err instanceof ApiHttpError && (err.code === 'KYB_INVALID_STATE' || err.code === 'KYB_CREDIT_CODE_OCCUPIED')) {
    setError(err.code === 'KYB_CREDIT_CODE_OCCUPIED' ? '该信用代码已被其他企业认证' : err.message);
    refresh();
    return;
  }
  handleAdminApiError(err, { onFallback: (message) => setError(message) });
}
