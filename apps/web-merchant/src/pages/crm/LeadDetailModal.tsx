import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  LEAD_INVALID_REASON_LABELS,
  LEAD_INVALID_REASONS,
  LEAD_LOST_REASON_LABELS,
  LEAD_LOST_REASONS,
  LEAD_STATUS_LABELS,
  LEAD_STATUSES,
  type LeadDetailDto,
  type LeadId,
  type LeadInvalidReason,
  type LeadLostReason,
  type LeadStatus,
} from '@lingshu/shared';
import {
  Button,
  Divider,
  FormField,
  Heading,
  InlineCallout,
  Modal,
  PageSkeleton,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  TextInput,
  UnderlineTabs,
  buttonVariants,
  toast,
  type TagTone,
} from '@lingshu/ui';
import { Copy, Eye, RefreshCw, Sparkles } from 'lucide-react';
import { CommentSoftAttributionBanner } from './CommentSoftAttributionBanner';
import { merchantLeadApi } from './lead-api';

interface LeadDetailModalProps {
  readonly leadId: LeadId | null;
  readonly open: boolean;
  readonly canFollow: boolean;
  readonly canHandoff: boolean;
  readonly showStore: boolean;
  readonly onClose: () => void;
  readonly onUpdated: () => void;
}

const STATUS_TONE: Readonly<Record<LeadStatus, TagTone>> = {
  NEW: 'blue',
  CONTACTING: 'blue',
  QUALIFIED: 'green',
  WON: 'green',
  LOST: 'gray',
  INVALID: 'gray',
};

function formatYuan(cents: number | null): string {
  if (cents == null) return '未核算金额';
  return `¥${(cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatPillYuan(cents: number): string {
  return cents % 100 === 0 ? `¥${cents / 100}` : `¥${(cents / 100).toFixed(2)}`;
}

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function LeadDetailModal({
  leadId,
  open,
  canFollow,
  canHandoff,
  showStore,
  onClose,
  onUpdated,
}: LeadDetailModalProps) {
  const [detail, setDetail] = useState<LeadDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'info' | 'timeline'>('info');
  const [revealedPhone, setRevealedPhone] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);

  // 原位推进表单态
  const [targetStatus, setTargetStatus] = useState<LeadStatus | null>(null);
  const [dealYuan, setDealYuan] = useState('');
  const [dealNote, setDealNote] = useState('');
  const [lostReason, setLostReason] = useState<LeadLostReason | null>(null);
  const [invalidReason, setInvalidReason] = useState<LeadInvalidReason | null>(null);
  const [closeNote, setCloseNote] = useState('');
  const [followNote, setFollowNote] = useState('');
  const [nextFollowUpLocal, setNextFollowUpLocal] = useState('');
  const [initialNextFollowUpLocal, setInitialNextFollowUpLocal] = useState('');

  async function loadDetail(id: LeadId) {
    setLoading(true);
    try {
      const res = await merchantLeadApi.getDetail(id);
      setDetail(res);
      setTargetStatus(null);
      setRevealedPhone(null);
      setDealYuan('');
      setDealNote('');
      setLostReason(null);
      setInvalidReason(null);
      setCloseNote('');
      const followLocal = toDatetimeLocalValue(res.nextFollowUpAt);
      setNextFollowUpLocal(followLocal);
      setInitialNextFollowUpLocal(followLocal);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载线索详情失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open && leadId) {
      setActiveTab('info');
      void loadDetail(leadId);
    }
  }, [open, leadId]);

  async function handleRevealPhone() {
    if (!detail) return;
    setRevealing(true);
    try {
      const res = await merchantLeadApi.revealPhone(detail.id);
      setRevealedPhone(res.phone);
      toast.info('已显示完整号码，本次查看已记录审计日志');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '获取完整手机号失败');
    } finally {
      setRevealing(false);
    }
  }

  async function handleSaveProgress() {
    if (!detail) return;
    setSaving(true);
    try {
      const cents = dealYuan.trim() ? Math.round(Number(dealYuan.trim()) * 100) : null;
      const nextFollowUpChanged = nextFollowUpLocal !== initialNextFollowUpLocal;
      const nextFollowUpAtValue = nextFollowUpChanged
        ? nextFollowUpLocal
          ? new Date(nextFollowUpLocal).toISOString()
          : null
        : undefined;
      const updated = await merchantLeadApi.updateProgress(detail.id, {
        ...(targetStatus ? { targetStatus } : {}),
        ...(cents && cents > 0 ? { dealAmountDeltaCents: cents } : {}),
        ...(dealNote.trim() ? { dealNote: dealNote.trim() } : {}),
        ...(targetStatus === 'LOST' && lostReason ? { lostReason } : {}),
        ...(targetStatus === 'INVALID' && invalidReason ? { invalidReason } : {}),
        ...(closeNote.trim() ? { closeNote: closeNote.trim() } : {}),
        ...(followNote.trim() ? { note: followNote.trim() } : {}),
        ...(nextFollowUpChanged ? { nextFollowUpAt: nextFollowUpAtValue } : {}),
      });
      setDetail(updated);
      setTargetStatus(null);
      setDealYuan('');
      setDealNote('');
      setFollowNote('');
      setCloseNote('');
      const followLocal = toDatetimeLocalValue(updated.nextFollowUpAt);
      setNextFollowUpLocal(followLocal);
      setInitialNextFollowUpLocal(followLocal);
      toast.success('线索进度已更新');
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新进度失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleDispatchHandoff() {
    if (!detail) return;
    setHandoffBusy(true);
    try {
      const res = await merchantLeadApi.dispatchHandoff(detail.id, {});
      if (res.handoffState === 'DEGRADED') {
        toast.warning(res.degradedReasonZh ?? '交接暂未成功，请检查积分或数字员工状态');
      } else {
        toast.success(`已派发给「${res.toAgentName ?? res.toAgentCode}」承接`);
      }
      await loadDetail(detail.id);
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起交接失败');
    } finally {
      setHandoffBusy(false);
    }
  }

  async function handleCopyScript(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('已复制《首响破冰建议》话术');
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={detail ? `${detail.customerName} · 线索详情` : '线索详情'}
      size="lg"
      viewport="stable"
    >
      {loading || !detail ? (
        <PageSkeleton variant="detail" />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={STATUS_TONE[detail.status]}>{detail.statusLabel}</StatusBadge>
              <StatusBadge tone={detail.intentLevel === 'A' ? 'orange' : 'gray'}>
                {detail.intentLevelLabel}
              </StatusBadge>
              <StatusBadge tone={detail.handoffState === 'DEGRADED' ? 'orange' : 'blue'}>
                {detail.handoffTargetAgentName
                  ? `${detail.handoffTargetAgentName} · ${detail.handoffStateLabel}`
                  : detail.handoffStateLabel}
              </StatusBadge>
            </div>
            {canHandoff ? (
              <Button
                variant={detail.handoffState === 'DEGRADED' ? 'primary' : 'secondary'}
                size="sm"
                loading={handoffBusy}
                onClick={() => void handleDispatchHandoff()}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                {detail.handoffState === 'DEGRADED' ? '重试交接' : '交接给数字员工'}
              </Button>
            ) : null}
          </div>

          {detail.handoffState === 'DEGRADED' && detail.handoffDegradedReason ? (
            <InlineCallout tone="warn">
              <Text size="label">{detail.handoffDegradedReason}</Text>
            </InlineCallout>
          ) : null}

          <UnderlineTabs
            ariaLabel="线索详情视图切换"
            value={activeTab}
            onChange={(val) => setActiveTab(val as 'info' | 'timeline')}
            items={[
              { value: 'info', label: '线索与归因' },
              { value: 'timeline', label: `跨 Agent 接力与跟进时间轴（${detail.activities.length}）` },
            ]}
          />

          {activeTab === 'info' ? (
            <div className="space-y-4">
              <CommentSoftAttributionBanner
                leadId={detail.id}
                customerName={detail.customerName}
                canFollow={canFollow}
                onMerged={() => {
                  void loadDetail(detail.id);
                  onUpdated();
                }}
              />
              {detail.mapProspectMeta ? (
                <Surface tone="subtle" border="hairline" radius="md" padding="md" className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Heading level={4} size="section">地图拓客商圈档案与破冰话术</Heading>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone="blue">{detail.mapProspectMeta.districtLabel}</StatusBadge>
                      {detail.mapProspectMeta.distanceMeters !== null ? (
                        <StatusBadge tone="gray">
                          距中心 {(detail.mapProspectMeta.distanceMeters / 1000).toFixed(1)} km
                        </StatusBadge>
                      ) : null}
                      {detail.mapProspectMeta.noPublicPhone ? (
                        <StatusBadge tone="orange">暂无公开电话 · 适合顺路登门</StatusBadge>
                      ) : null}
                    </div>
                  </div>
                  {detail.mapProspectMeta.lat !== null && detail.mapProspectMeta.lng !== null ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <a
                        href={`https://uri.amap.com/marker?position=${detail.mapProspectMeta.lng},${detail.mapProspectMeta.lat}&name=${encodeURIComponent(detail.customerName)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <Text size="label" tone="brand">打开高德导航</Text>
                      </a>
                      <a
                        href={`https://api.map.baidu.com/marker?location=${detail.mapProspectMeta.lat},${detail.mapProspectMeta.lng}&title=${encodeURIComponent(detail.customerName)}&output=html&coord_type=gcj02`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <Text size="label" tone="brand">打开百度导航</Text>
                      </a>
                    </div>
                  ) : null}
                  {detail.mapProspectMeta.callScript ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <Text size="label" tone="muted">电联破冰话术</Text>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleCopyScript(detail.mapProspectMeta!.callScript!)}
                        >
                          复制电联话术
                        </Button>
                      </div>
                      <Text size="body">{detail.mapProspectMeta.callScript}</Text>
                    </div>
                  ) : null}
                  {detail.mapProspectMeta.visitScript ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <Text size="label" tone="muted">到店破冰话术</Text>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleCopyScript(detail.mapProspectMeta!.visitScript!)}
                        >
                          复制到店话术
                        </Button>
                      </div>
                      <Text size="body">{detail.mapProspectMeta.visitScript}</Text>
                    </div>
                  ) : null}
                </Surface>
              ) : null}
              <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Text size="label" tone="muted" as="div">联系方式</Text>
                    <div className="mt-1 flex items-center gap-2">
                      <Text size="body" mono>
                        {revealedPhone ?? detail.phoneMasked ?? detail.contactNote ?? '未填写'}
                      </Text>
                      {detail.hasPhone && !revealedPhone ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={revealing}
                          onClick={() => void handleRevealPhone()}
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          查看明文
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {showStore ? (
                    <div>
                      <Text size="label" tone="muted" as="div">归属门店</Text>
                      <Text size="body" as="div" className="mt-1">{detail.storeName}</Text>
                    </div>
                  ) : null}
                  <div>
                    <Text size="label" tone="muted" as="div">当前跟进人</Text>
                    <Text size="body" as="div" className="mt-1">{detail.assigneeName ?? '未指派'}</Text>
                  </div>
                  <div>
                    <Text size="label" tone="muted" as="div">成交汇总</Text>
                    <Text size="body" mono as="div" className="mt-1">
                      {detail.status === 'WON'
                        ? `${formatYuan(detail.dealAmountCents)}（${detail.dealCount} 笔）`
                        : '暂未成交'}
                    </Text>
                  </div>
                </div>
                {detail.promisedOffer ? (
                  <InlineCallout tone="info">
                    <Text size="label">页面/活动承诺福利：{detail.promisedOffer}</Text>
                  </InlineCallout>
                ) : null}
              </Surface>

              {/* 首触与末触归因对比 */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-1.5">
                  <Text size="label" tone="muted" as="div">首触归功（永久锁定）</Text>
                  <Text size="body" weight="semibold" as="div">{detail.firstTouchChannelLabel}</Text>
                  {detail.firstTouchObjectName ? (
                    <Text size="label" tone="muted" as="div">来源对象：{detail.firstTouchObjectName}</Text>
                  ) : null}
                  {detail.firstTouchIntentTag ? (
                    <Text size="label" tone="muted" as="div">首触意图：{detail.firstTouchIntentTag}</Text>
                  ) : null}
                </Surface>
                <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-1.5">
                  <Text size="label" tone="muted" as="div">最近触达（累计 {detail.touchpointCount} 次）</Text>
                  <Text size="body" weight="semibold" as="div">{detail.lastTouchChannelLabel}</Text>
                  {detail.lastTouchObjectName ? (
                    <Text size="label" tone="muted" as="div">来源对象：{detail.lastTouchObjectName}</Text>
                  ) : null}
                  {detail.lastTouchIntentTag ? (
                    <Text size="label" tone="muted" as="div">最新意图：{detail.lastTouchIntentTag}</Text>
                  ) : null}
                </Surface>
              </div>

              {/* 1-Click 状态推进紧凑区 */}
              {canFollow ? (
                <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-3">
                  <Heading level={4} size="section">快速推进状态与记录</Heading>
                  <div className="flex flex-wrap gap-2">
                    {LEAD_STATUSES.map((st) => (
                      <Button
                        key={st}
                        size="sm"
                        variant={
                          (targetStatus ?? detail.status) === st ? 'primary' : 'secondary'
                        }
                        onClick={() => setTargetStatus(st)}
                      >
                        {LEAD_STATUS_LABELS[st]}
                      </Button>
                    ))}
                  </div>

                  {(targetStatus ?? detail.status) === 'WON' ? (
                    <div className="space-y-2">
                      {detail.recentDealAmountsCents.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Text size="label" tone="muted">常用客单价：</Text>
                          {detail.recentDealAmountsCents.map((cents) => (
                            <Button
                              key={cents}
                              size="sm"
                              variant="secondary"
                              onClick={() => setDealYuan((cents / 100).toFixed(2))}
                            >
                              {formatPillYuan(cents)}
                            </Button>
                          ))}
                        </div>
                      ) : null}
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <FormField label="成交/追加金额（元，选填）">
                          {(ctrl) => (
                            <TextInput
                              {...ctrl}
                              name="dealYuan"
                              inputMode="decimal"
                              autoComplete="off"
                              value={dealYuan}
                              onChange={(e) => setDealYuan(e.target.value)}
                              placeholder="例如 2980（留空不阻断）…"
                            />
                          )}
                        </FormField>
                        <FormField label="成交说明（选填）">
                          {(ctrl) => (
                            <TextInput
                              {...ctrl}
                              name="dealNote"
                              autoComplete="off"
                              value={dealNote}
                              onChange={(e) => setDealNote(e.target.value)}
                              placeholder="如 体验卡 / 年卡复购…"
                            />
                          )}
                        </FormField>
                      </div>
                    </div>
                  ) : null}

                  {targetStatus === 'LOST' ? (
                    <div className="space-y-2">
                      <Text size="label" tone="muted" as="div">真实流失原因（单选，可跳过，反哺话术与知识库）</Text>
                      <div className="flex flex-wrap gap-2">
                        {LEAD_LOST_REASONS.map((r) => (
                          <Button
                            key={r}
                            size="sm"
                            variant={lostReason === r ? 'primary' : 'secondary'}
                            onClick={() => setLostReason(lostReason === r ? null : r)}
                          >
                            {LEAD_LOST_REASON_LABELS[r]}
                          </Button>
                        ))}
                      </div>
                      <TextInput
                        aria-label="流失补充说明"
                        name="lostCloseNote"
                        autoComplete="off"
                        value={closeNote}
                        onChange={(e) => setCloseNote(e.target.value)}
                        placeholder="补充客户原话或抗拒细节（选填）…"
                      />
                    </div>
                  ) : null}

                  {targetStatus === 'INVALID' ? (
                    <div className="space-y-2">
                      <Text size="label" tone="muted" as="div">无效流量原因（单选，可跳过，反哺前端词库过滤）</Text>
                      <div className="flex flex-wrap gap-2">
                        {LEAD_INVALID_REASONS.map((r) => (
                          <Button
                            key={r}
                            size="sm"
                            variant={invalidReason === r ? 'primary' : 'secondary'}
                            onClick={() => setInvalidReason(invalidReason === r ? null : r)}
                          >
                            {LEAD_INVALID_REASON_LABELS[r]}
                          </Button>
                        ))}
                      </div>
                      <TextInput
                        aria-label="无效原因补充说明"
                        name="invalidCloseNote"
                        autoComplete="off"
                        value={closeNote}
                        onChange={(e) => setCloseNote(e.target.value)}
                        placeholder="补充无效说明（选填）…"
                      />
                    </div>
                  ) : null}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <FormField label="预约下次跟进时间（到期自动播报提醒，选填）">
                      {(ctrl) => (
                        <div className="flex items-center gap-2">
                          <TextInput
                            {...ctrl}
                            name="nextFollowUpAt"
                            type="datetime-local"
                            autoComplete="off"
                            value={nextFollowUpLocal}
                            onChange={(e) => setNextFollowUpLocal(e.target.value)}
                          />
                          {nextFollowUpLocal ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setNextFollowUpLocal('')}
                            >
                              清除
                            </Button>
                          ) : null}
                        </div>
                      )}
                    </FormField>
                  </div>

                  <FormField label="跟进备注（选填）">
                    {(ctrl) => (
                      <Textarea
                        {...ctrl}
                        name="followNote"
                        rows={2}
                        value={followNote}
                        onChange={(e) => setFollowNote(e.target.value)}
                        placeholder="记录本次沟通要点…"
                      />
                    )}
                  </FormField>

                  <div className="flex justify-end">
                    <Button variant="primary" loading={saving} onClick={() => void handleSaveProgress()}>
                      保存进度
                    </Button>
                  </div>
                </Surface>
              ) : null}
            </div>
          ) : (
            <div className="space-y-4">
              {detail.latestIcebreakerAdvisory ? (
                <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                      <Heading level={4} size="section">数字员工《首响破冰建议》（待复制发送）</Heading>
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => void handleCopyScript(detail.latestIcebreakerAdvisory!.openingScript)}
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      一键复制话术
                    </Button>
                  </div>
                  <Text size="body" as="p">{detail.latestIcebreakerAdvisory.openingScript}</Text>
                  {detail.latestIcebreakerAdvisory.sellingPoints.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {detail.latestIcebreakerAdvisory.sellingPoints.map((pt, i) => (
                        <StatusBadge key={i} tone="blue">{pt}</StatusBadge>
                      ))}
                    </div>
                  ) : null}
                </Surface>
              ) : null}

              <div className="space-y-2">
                {detail.activities.length === 0 ? (
                  <Text size="label" tone="muted">暂无接力或跟进记录</Text>
                ) : (
                  detail.activities.map((act) => {
                    const isWecomWakeup =
                      act.activityType === 'WECOM_WAKEUP_SENT' || act.activityType === 'WECOM_WAKEUP_REPLIED';
                    return (
                      <Surface key={act.id} tone="plain" border="hairline" radius="sm" padding="sm" className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Text size="label" weight="medium">{act.actorName}</Text>
                            {isWecomWakeup && (
                              <StatusBadge tone={act.activityType === 'WECOM_WAKEUP_REPLIED' ? 'green' : 'blue'}>
                                {act.activityType === 'WECOM_WAKEUP_REPLIED' ? '私域唤醒回聊' : '私域沉默唤醒'}
                              </StatusBadge>
                            )}
                          </div>
                          <Text size="label" tone="muted" mono>
                            {new Date(act.createdAt).toLocaleString('zh-CN')}
                          </Text>
                        </div>
                        <Text size="body" as="p">{act.summary}</Text>
                        {isWecomWakeup && (
                          <div className="pt-1">
                            <Link
                              to="/scrm?tab=nurture&view=wakeup"
                              onClick={onClose}
                              className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                            >
                              查看养熟回执
                            </Link>
                          </div>
                        )}
                      </Surface>
                    );
                  })
                )}
              </div>

              {detail.touchpoints.length > 0 ? (
                <>
                  <Divider />
                  <div className="space-y-2">
                    <Heading level={4} size="section">多触点归因明细（{detail.touchpoints.length}）</Heading>
                    {detail.touchpoints.map((tp) => (
                      <Surface key={tp.id} tone="plain" border="hairline" radius="sm" padding="sm" className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge tone="gray">{tp.sourceChannelLabel}</StatusBadge>
                          <Text size="label" tone="muted">{tp.attributionModeLabel}</Text>
                          {tp.intentTag ? <Text size="label">{tp.intentTag}</Text> : null}
                        </div>
                        <Text size="label" tone="muted" mono>
                          {new Date(tp.touchedAt).toLocaleString('zh-CN')}
                        </Text>
                      </Surface>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
