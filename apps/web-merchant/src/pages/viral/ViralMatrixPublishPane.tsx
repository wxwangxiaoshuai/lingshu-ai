import { useEffect, useState } from 'react';
import {
  VIRAL_CONTENT_FORMAT_LABELS,
  VIRAL_PLATFORM_LABELS,
  type ViralPlatform,
} from '@lingshu/shared';
import {
  Checkbox,
  InlineCallout,
  StatusBadge,
  Surface,
  Tag,
  Text,
  TextInput,
  ViralButton,
  ViralSelect,
  toast,
} from '@lingshu/ui';
import { viralApi, type ViralDraftView } from '../../api/viral';

interface DesktopSlotItem {
  readonly id: string;
  readonly platform: string;
  readonly accountLabel?: string;
  readonly health?: string;
}

export interface ViralMatrixPublishPaneProps {
  readonly taskId: string;
  readonly drafts: readonly ViralDraftView[];
  readonly canPublish: boolean;
  readonly readOnly: boolean;
  readonly onBackEdit: (draftId?: string) => void;
  readonly onGoDesktopConfig: () => void;
  readonly onSubmitted: () => Promise<void>;
}

function getDraftBlocker(draft: ViralDraftView): { readonly reason: string; readonly actionLabel: string } | null {
  if (draft.complianceStatus === 'BLOCKED') {
    return { reason: '含高危违规词，请先修改后复检', actionLabel: '去修改违规词' };
  }
  if (draft.diffCheckStatus === 'BLOCKED') {
    return { reason: '与其他平台文案过于相似，请先微调差异', actionLabel: '去调整差异' };
  }
  if (draft.contentFormat === 'LIGHT_VIDEO' && draft.renderedForVersion !== draft.version) {
    return { reason: '视频尚未按最新版本合成成片', actionLabel: '去合成预览' };
  }
  return null;
}

/** 同窗矩阵发布确认视图：多草稿批量勾选 + 桌面账号绑定检查 + 立即错峰/定时排期（闭环 R-02/FR-08） */
export function ViralMatrixPublishPane(props: ViralMatrixPublishPaneProps) {
  const [slots, setSlots] = useState<readonly DesktopSlotItem[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    props.drafts.filter((d) => !getDraftBlocker(d) && d.contentFormat !== 'SPOKEN_SCRIPT').map((d) => d.id),
  );
  const [slotByDraft, setSlotByDraft] = useState<Record<string, string>>({});
  const [scheduleMode, setScheduleMode] = useState<'now' | 'scheduled'>('now');
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingSlots(true);
    void viralApi
      .listDesktopSlots(undefined, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const list = res.items ?? [];
        setSlots(list);
        const defaults: Record<string, string> = {};
        for (const d of props.drafts) {
          const matched = list.find((s) => s.platform === d.platform && s.health === 'READY')
            ?? list.find((s) => s.platform === d.platform);
          if (matched) defaults[d.id] = matched.id;
        }
        setSlotByDraft(defaults);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSlots([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSlots(false);
      });
    return () => controller.abort();
  }, [props.drafts]);

  const toggleDraft = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const publishableDrafts = props.drafts.filter((d) => d.contentFormat !== 'SPOKEN_SCRIPT');
  const validSelectedCount = publishableDrafts.filter((d) => selectedIds.includes(d.id) && !getDraftBlocker(d)).length;

  const handleSubmit = async () => {
    const chosen = publishableDrafts.filter((d) => selectedIds.includes(d.id) && !getDraftBlocker(d));
    if (chosen.length === 0) {
      toast.info('请至少勾选一条可发布的草稿');
      return;
    }
    const missingSlot = chosen.find((d) => !slotByDraft[d.id]);
    if (missingSlot) {
      const label = VIRAL_PLATFORM_LABELS[missingSlot.platform as ViralPlatform] ?? missingSlot.platform;
      toast.info(`请先为「${label}」绑定桌面端发布账号，或取消勾选该平台`);
      return;
    }
    let scheduledIso: string | null = null;
    if (scheduleMode === 'scheduled') {
      const parsed = Date.parse(scheduledLocal);
      if (!scheduledLocal || Number.isNaN(parsed) || parsed <= Date.now()) {
        toast.info('请选择一个晚于当前时间的定时发布时间');
        return;
      }
      scheduledIso = new Date(parsed).toISOString();
    }

    setSubmitting(true);
    try {
      await viralApi.publishTask(props.taskId, {
        targets: chosen.map((d) => ({
          draftId: d.id as never,
          expectedVersion: d.version,
          contentSnapshotHash: d.contentSnapshotHash,
          accountSlotId: slotByDraft[d.id] as never,
          scheduledAt: scheduledIso,
        })),
        idempotencyKey: `ui_matrix_${props.taskId}_${chosen.map((d) => `${d.id}v${d.version}`).join('_')}`,
      });
      toast.success(
        props.canPublish
          ? `已安排 ${chosen.length} 个平台${scheduledIso ? '定时' : '错峰'}发布`
          : `已将 ${chosen.length} 个平台内容提交老板/店长审批`,
      );
      await props.onSubmitted();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起矩阵发布失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <InlineCallout tone="info">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label">
            {props.canPublish
              ? '确认本次要发布的平台与桌面端账号，系统将自动按平台错峰派发。'
              : '当前角色为执行专员，勾选并确认目标账号后将统一提交老板/店长审批。'}
          </Text>
          <ViralButton size="card" variant="ghost" onClick={() => props.onBackEdit()}>
            返回继续编辑
          </ViralButton>
        </div>
      </InlineCallout>

      {publishableDrafts.length === 0 ? (
        <InlineCallout tone="warn">当前任务仅包含真人口播脚本，可直接复制脚本拍摄，无需桌面端发布。</InlineCallout>
      ) : (
        <div className="flex flex-col gap-2.5">
          {publishableDrafts.map((d) => {
            const blocker = getDraftBlocker(d);
            const platformLabel = VIRAL_PLATFORM_LABELS[d.platform as ViralPlatform] ?? d.platform;
            const platformSlots = slots.filter((s) => s.platform === d.platform);
            const checked = !blocker && selectedIds.includes(d.id);

            return (
              <Surface key={d.id} tone="plain" radius="md" border="hairline" padding="sm" className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Checkbox
                      checked={checked}
                      disabled={Boolean(blocker) || props.readOnly}
                      onCheckedChange={() => toggleDraft(d.id)}
                      label={`${platformLabel} · ${VIRAL_CONTENT_FORMAT_LABELS[d.contentFormat]}`}
                    />
                    <StatusBadge tone={d.complianceStatus === 'BLOCKED' ? 'red' : d.complianceStatus === 'WARNING' ? 'orange' : 'green'}>
                      {d.complianceStatus === 'PASS' ? '合规通过' : d.complianceStatus === 'WARNING' ? '建议优化' : '含违规词'}
                    </StatusBadge>
                    {d.diffCheckStatus === 'BLOCKED' ? <Tag tone="orange">差异不足</Tag> : null}
                  </div>
                  {blocker ? (
                    <ViralButton size="card" variant="secondary" onClick={() => props.onBackEdit(d.id)}>
                      {blocker.actionLabel}
                    </ViralButton>
                  ) : null}
                </div>

                <Text size="label" tone="muted">
                  {d.title}
                </Text>

                {blocker ? (
                  <Text size="label" tone="muted">
                    暂不可发布：{blocker.reason}
                  </Text>
                ) : loadingSlots ? (
                  <Text size="label" tone="muted">
                    正在读取桌面端账号…
                  </Text>
                ) : platformSlots.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Text size="label" tone="muted">
                      暂未绑定「{platformLabel}」桌面发布账号
                    </Text>
                    <ViralButton size="card" variant="ghost" onClick={props.onGoDesktopConfig}>
                      去桌面端绑定账号
                    </ViralButton>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Text size="label" tone="muted">
                      发布账号：
                    </Text>
                    <ViralSelect
                      aria-label={`${platformLabel}发布账号`}
                      value={slotByDraft[d.id] ?? ''}
                      onValueChange={(v) => setSlotByDraft((prev) => ({ ...prev, [d.id]: v }))}
                      options={platformSlots.map((s) => ({
                        value: s.id,
                        label: `${s.accountLabel ?? '默认账号'}${s.health === 'READY' ? '（在线）' : '（离线将自动排队）'}`,
                      }))}
                    />
                  </div>
                )}
              </Surface>
            );
          })}
        </div>
      )}

      <Surface tone="plain" radius="md" border="hairline" padding="sm" className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Text size="label" weight="medium">
            发布方式
          </Text>
          <ViralSelect
            aria-label="发布方式"
            value={scheduleMode}
            onValueChange={(v) => setScheduleMode(v as 'now' | 'scheduled')}
            options={[
              { value: 'now', label: '立即错峰发布' },
              { value: 'scheduled', label: '指定时间定时发布' },
            ]}
          />
          {scheduleMode === 'scheduled' ? (
            <TextInput
              aria-label="定时发布时间"
              name="viralScheduledAt"
              autoComplete="off"
              type="datetime-local"
              value={scheduledLocal}
              onChange={(e) => setScheduledLocal(e.target.value)}
            />
          ) : null}
        </div>
        <ViralButton
          variant="primary"
          loading={submitting}
          disabled={props.readOnly || validSelectedCount === 0}
          onClick={() => void handleSubmit()}
        >
          {props.canPublish ? `确认发布 (${validSelectedCount})` : `提交审批 (${validSelectedCount})`}
        </ViralButton>
      </Surface>
    </div>
  );
}
