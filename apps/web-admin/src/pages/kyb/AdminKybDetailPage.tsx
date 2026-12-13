import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ArrowLeft, ExternalLink, RefreshCw } from 'lucide-react';
import {
  Button,
  Card,
  Divider,
  Heading,
  InlineCallout,
  KeyValueList,
  PageContainer,
  PageSkeleton,
  SplitCompareLayout,
  StatusBadge,
  Surface,
  Text,
  UnderlineTabs,
  type KeyValueItem,
} from '@lingshu/ui';
import { ApiHttpError, handleAdminApiError } from '../../api-client';
import { adminKybApi, type AdminKybDetail } from '../../api/kyb-api';
import { useAdminSession } from '../../session/admin-session';
import { AdminKybReviewActions, AdminKybRevokeActions } from './AdminKybActionPanels';
import { AdminKybHistoryGroups } from './AdminKybHistoryGroups';
import { formatDateTime, KYB_STATUS_LABEL, KYB_STATUS_TONE } from './kyb-labels';

function newKey(): string {
  return crypto.randomUUID();
}

function InlineImageCard(props: { url: string; title: string; onRefresh: () => void }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [props.url]);

  return (
    <Surface tone="subtle" radius="md" border="hairline" padding="sm" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Text size="label" weight="medium">{props.title}</Text>
        <Button
          type="button"
          variant="text"
          size="sm"
          onClick={() => window.open(props.url, '_blank', 'noopener,noreferrer')}
        >
          查看原图
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      {failed ? (
        <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
          <Text size="label" tone="muted">预览链接已失效，请点击刷新</Text>
          <Button type="button" variant="secondary" size="sm" onClick={props.onRefresh}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            刷新预览
          </Button>
        </div>
      ) : (
        <img
          src={props.url}
          alt={props.title}
          width={640}
          height={260}
          className="max-h-[260px] w-full object-contain"
          onError={() => setFailed(true)}
        />
      )}
    </Surface>
  );
}

/** 管理端企业认证独立详情页（/kyb/:kybId）：「认证信息」与「认证流水」双 Tab，减少下拉滚动。 */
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
      showActionError(err, setError, () => { if (kybId) void load(kybId); });
    } finally {
      setBusy(false);
    }
  };

  const submitRevoke = async () => {
    if (!kybId) return;
    setBusy(true);
    try {
      await adminKybApi.revoke(kybId, { reason: reason.trim(), resetFreeAttempts: resetAttempts, idempotencyKey: newKey() });
      setRevoking(false);
      setReason('');
      setResetAttempts(false);
      await load(kybId);
    } catch (err) {
      showActionError(err, setError, () => { if (kybId) void load(kybId); });
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageContainer
      title={verification ? verification.companyName : '企业认证详情'}
      description={verification ? `认证单号 ${verification.id} · 所属租户 ${verification.tenantId}` : '查看证照原件、单据流水并完成合规审批'}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button type="button" variant="text" size="sm" onClick={() => void navigate('/kyb')}>
            <ArrowLeft className="size-4" aria-hidden="true" />
            返回企业认证列表
          </Button>
          {verification ? (
            <StatusBadge tone={KYB_STATUS_TONE[verification.status]}>{KYB_STATUS_LABEL[verification.status]}</StatusBadge>
          ) : null}
        </div>

        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        {!detail || !verification || !kybId ? (
          <Card padding="lg">
            <div className="space-y-2">
              <Text size="label" tone="muted">正在读取档案…</Text>
              <PageSkeleton variant="detail" />
            </div>
          </Card>
        ) : (
          <div className="space-y-4">
            <UnderlineTabs
              ariaLabel="认证详情视图切换"
              value={tab}
              onChange={(value) => setTab(value as 'info' | 'history')}
              items={[
                { value: 'info', label: '认证信息' },
                { value: 'history', label: `认证流水 (${detail.tenantVerifications.length})` },
              ]}
            />

            {tab === 'history' ? (
              <Card padding="lg">
                <AdminKybHistoryGroups detail={detail} currentKybId={kybId} />
              </Card>
            ) : (
              <SplitCompareLayout
                left={{
                  title: '证照原件与补充材料',
                  subtitle: '对照原件核验企业名称、统一社会信用代码与法人信息',
                  actions: (
                    <Button type="button" variant="text" size="sm" onClick={() => void load(kybId)}>
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      刷新预览
                    </Button>
                  ),
                  content: (
                    <div className="space-y-4">
                      {detail.licensePreviewUrl ? (
                        <InlineImageCard url={detail.licensePreviewUrl} title="营业执照原件" onRefresh={() => void load(kybId)} />
                      ) : (
                        <Surface tone="subtle" radius="md" padding="md">
                          <Text size="label" tone="muted">暂时无法预览营业执照原件，可点击右上角刷新重试</Text>
                        </Surface>
                      )}
                      {detail.supplementPreviewUrls.length > 0 ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          {detail.supplementPreviewUrls.map((url, index) => (
                            <InlineImageCard key={url} url={url} title={`补充材料 ${index + 1}`} onRefresh={() => void load(kybId)} />
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ),
                }}
                right={{
                  title: '申报资料与审核决策',
                  subtitle: '逐项核对后在当前面板完成通过、驳回或合规撤销',
                  badge: (
                    <StatusBadge tone={KYB_STATUS_TONE[verification.status]}>
                      {KYB_STATUS_LABEL[verification.status]}
                    </StatusBadge>
                  ),
                  content: (
                    <div className="space-y-5">
                      <KeyValueList
                        columns={2}
                        items={[
                          { key: 'company', label: '企业名称', value: verification.companyName },
                          { key: 'code', label: '信用代码', value: verification.creditCode, mono: true },
                          {
                            key: 'legal',
                            label: '法定代表人',
                            value: (
                              <>
                                {verification.legalPersonName}{' '}
                                <Text tone="muted" mono>{verification.legalPersonIdMasked}</Text>
                              </>
                            ),
                          },
                          { key: 'tenant', label: '所属租户', value: verification.tenantId, mono: true },
                          { key: 'attempts', label: '剩余免费核验', value: `${verification.remainingFreeAttempts} 次`, mono: true },
                          { key: 'createdAt', label: '提交时间', value: formatDateTime(verification.createdAt), mono: true },
                          ...(verification.verifiedAt
                            ? [{ key: 'verifiedAt', label: '认证时间', value: formatDateTime(verification.verifiedAt), mono: true }]
                            : []),
                          ...(verification.appealNote
                            ? [{ key: 'appealNote', label: '申诉说明', value: verification.appealNote, fullWidth: true }]
                            : []),
                          ...(verification.rejectReason
                            ? [{ key: 'rejectReason', label: '驳回原因', value: verification.rejectReason, fullWidth: true }]
                            : []),
                          ...(verification.revokedReason
                            ? [{ key: 'revokedReason', label: '撤销原因', value: verification.revokedReason, fullWidth: true }]
                            : []),
                        ] satisfies readonly KeyValueItem[]}
                      />

                      <Divider />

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
                        <div className="space-y-2">
                          <Heading level={3} size="section">当前状态只读</Heading>
                          <Text as="p" size="label" tone="muted">
                            {canReview
                              ? `该认证单处于「${KYB_STATUS_LABEL[verification.status]}」状态，当前无需审批或撤销操作。`
                              : '当前账号仅有只读查看权限，如需审批或合规撤销请联系平台合规审核员。'}
                          </Text>
                        </div>
                      )}
                    </div>
                  ),
                }}
              />
            )}
          </div>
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
