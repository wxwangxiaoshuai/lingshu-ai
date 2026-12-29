import { useState } from 'react';
import {
  VIRAL_BGM_MANIFEST,
  VIRAL_CONTENT_FORMAT_LABELS,
  VIRAL_PLATFORM_LABELS,
  type LegalMarketingPlatform,
  type ViralPlatform,
} from '@lingshu/shared';
import {
  EmptyState,
  InlineCallout,
  Modal,
  StatusBadge,
  Tag,
  Text,
  ViralButton,
  type ViralPhoneRenderStatus,
} from '@lingshu/ui';
import type { ViralTaskDetailResponse, ViralTaskSummaryView } from '../../api/viral';
import { LegalAuditInlinePane } from '../legal/LegalAuditInlinePane';
import { ViralMatrixPublishPane } from './ViralMatrixPublishPane';
import { ViralImagePane, ViralScriptPane } from './ViralStoryboardPanes';
import { ViralVideoPane } from './ViralVideoPane';
import { useViralStoryboardEditor } from './useViralStoryboardEditor';
import { extractDraftComplianceHits } from './viral-page-helpers';

export interface ViralStoryboardModalProps {
  readonly task: ViralTaskSummaryView | null;
  readonly detail: ViralTaskDetailResponse | null;
  readonly initialDraftId: string | null;
  readonly loading: boolean;
  readonly readOnly: boolean;
  readonly canPublish: boolean;
  readonly storeId?: string;
  readonly onClose: () => void;
  readonly onReload: () => Promise<ViralTaskDetailResponse | null>;
  readonly onNavigate: (path: string) => void;
}

function mapViralPlatformToLegal(platform: string): LegalMarketingPlatform {
  if (platform === 'DOUYIN') return 'DOUYIN';
  if (platform === 'XIAOHONGSHU') return 'XHS';
  if (platform === 'WECHAT_CHANNELS') return 'WECHAT';
  return 'OFFLINE';
}

/** 创作预览与同窗矩阵发布大弹窗（闭环 P1-2 关窗自动保存脏态 & P1-5 ≤300 行） */
export function ViralStoryboardModal(props: ViralStoryboardModalProps) {
  const [view, setView] = useState<'edit' | 'publish' | 'legal_audit'>('edit');
  const [pickerIdx, setPickerIdx] = useState<number | null>(null);
  const editor = useViralStoryboardEditor({
    taskId: props.task?.id ?? null,
    detail: props.detail,
    initialDraftId: props.initialDraftId,
    onReload: props.onReload,
  });

  const draft = editor.activeDraft;
  const complianceHits = extractDraftComplianceHits(draft);
  const bgmLabel = VIRAL_BGM_MANIFEST.find((b) => b.id === editor.bgmId)?.label ?? '轻快节奏';
  const missingMedia = editor.segments.every((s) => !s.assetId);
  const renderStatus = (editor.latestRenderJob?.status ?? 'IDLE') as ViralPhoneRenderStatus;
  const staleVideoNotice = Boolean(
    draft &&
      draft.contentFormat === 'LIGHT_VIDEO' &&
      draft.renderedVideoFileId &&
      (editor.dirty || draft.renderedForVersion !== draft.version),
  );

  const handleSwitchDraft = async (nextDraftId: string) => {
    if (nextDraftId === draft?.id) return;
    if (editor.dirty && !(await editor.saveCurrentDraft(true))) return;
    setPickerIdx(null);
    setView('edit');
    editor.setDraftId(nextDraftId);
  };

  const handleEnterPublish = async () => {
    if (!(await editor.ensureDraftSaved())) return;
    setPickerIdx(null);
    setView('publish');
  };

  // P1-2：关窗时若存在未保存修改则先自动保存，防止误点关窗静默丢稿
  const handleClose = async () => {
    if (editor.dirty && !props.readOnly) {
      await editor.saveCurrentDraft(true);
    }
    setView('edit');
    setPickerIdx(null);
    props.onClose();
  };

  const footer =
    view !== 'edit' ? null : (
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Text size="label" tone="muted">合规检查</Text>
          <StatusBadge tone={draft?.complianceStatus === 'BLOCKED' ? 'red' : draft?.complianceStatus === 'WARNING' ? 'orange' : 'green'}>
            {draft?.complianceStatus === 'PASS' ? '通过' : draft?.complianceStatus === 'BLOCKED' ? '含违规词' : '建议优化'}
          </StatusBadge>
          {editor.dirty ? <Tag tone="orange">有未保存修改</Tag> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <ViralButton
            variant="secondary"
            disabled={props.readOnly || !draft}
            onClick={() => {
              setPickerIdx(null);
              setView('legal_audit');
            }}
          >
            法务深度体检
          </ViralButton>
          <ViralButton variant="secondary" loading={editor.saving} disabled={props.readOnly || !draft} onClick={() => void editor.saveCurrentDraft(false)}>
            保存修改
          </ViralButton>
          <ViralButton variant="primary" disabled={props.readOnly || !draft} onClick={() => void handleEnterPublish()}>
            {props.canPublish ? '发布到平台' : '提交审批'}
          </ViralButton>
        </div>
      </div>
    );

  return (
    <Modal
      open={Boolean(props.task)}
      onOpenChange={(open) => { if (!open) void handleClose(); }}
      title={props.task ? `${props.task.title} · 创作与发布` : '创作与发布'}
      size="xl"
      viewport="stable"
      scroll="pane"
      footer={footer}
    >
      {props.loading ? (
        <div className="py-12 text-center" role="status" aria-live="polite">
          <Text tone="muted">正在加载多平台草稿…</Text>
        </div>
      ) : !draft || !props.task ? (
        <EmptyState title="当前任务尚未生成草稿" description="请先完成爆款拆解并生成多平台草稿后再编辑。" />
      ) : view === 'legal_audit' ? (
        <LegalAuditInlinePane
          sourceChannel="VIRAL"
          sourceRefId={draft.id}
          platform={mapViralPlatformToLegal(draft.platform)}
          initialText={
            draft.contentFormat === 'LIGHT_VIDEO'
              ? editor.segments.map((s) => s.spokenText).filter(Boolean).join('\n') || editor.bodyText
              : editor.bodyText
          }
          onBack={() => setView('edit')}
          onApplyText={(nextText) => {
            if (draft.contentFormat === 'LIGHT_VIDEO' && editor.segments.length > 0) {
              const lines = nextText.split('\n');
              editor.setSegments((prev) =>
                prev.map((it, idx) => ({ ...it, spokenText: lines[idx] ?? (idx === 0 ? nextText : it.spokenText) })),
              );
            } else {
              editor.setBodyText(nextText);
            }
          }}
        />
      ) : view === 'publish' ? (
        <ViralMatrixPublishPane
          taskId={props.task.id}
          drafts={editor.drafts}
          canPublish={props.canPublish}
          readOnly={props.readOnly}
          onBackEdit={(targetDraftId) => { if (targetDraftId) editor.setDraftId(targetDraftId); setView('edit'); }}
          onGoDesktopConfig={() => { void handleClose(); props.onNavigate('/desktop-agent'); }}
          onSubmitted={async () => { await props.onReload(); setView('edit'); setPickerIdx(null); props.onClose(); }}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="切换平台草稿">
            {editor.drafts.map((item) => {
              const active = item.id === draft.id;
              const platformLabel = VIRAL_PLATFORM_LABELS[item.platform as ViralPlatform] ?? item.platform;
              return (
                <ViralButton key={item.id} role="tab" aria-selected={active} size="card" variant={active ? 'primary' : 'secondary'} onClick={() => void handleSwitchDraft(item.id)}>
                  {platformLabel} · {VIRAL_CONTENT_FORMAT_LABELS[item.contentFormat]}
                  {item.complianceStatus === 'BLOCKED' ? '（违规）' : item.diffCheckStatus === 'BLOCKED' ? '（差异不足）' : ''}
                </ViralButton>
              );
            })}
          </div>

          {draft.diffCheckStatus === 'BLOCKED' ? (
            <InlineCallout tone="warn">
              跨平台差异提示：{draft.diffSummary ?? '与其他平台文案过于相似，请微调开场或正文后保存再发布。'}
            </InlineCallout>
          ) : null}

          {missingMedia && draft.contentFormat !== 'SPOKEN_SCRIPT' ? (
            <InlineCallout tone="warn">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="label">当前尚未选配门店实拍素材；图文与脚本仍可编辑，合成短视频建议先选用本店实拍。</Text>
                <ViralButton size="card" variant="ghost" onClick={() => { void handleClose(); props.onNavigate('/assets'); }}>
                  去素材库上传
                </ViralButton>
              </div>
            </InlineCallout>
          ) : null}

          {draft.contentFormat === 'SPOKEN_SCRIPT' ? (
            <ViralScriptPane title={draft.title} scriptText={editor.bodyText} complianceHits={complianceHits} onScriptText={editor.setBodyText} />
          ) : null}

          {draft.contentFormat === 'LIGHT_VIDEO' ? (
            <ViralVideoPane
              storeId={props.storeId} segments={editor.segments} voiceId={editor.voiceId} bgmId={editor.bgmId} subtitle={editor.subtitle}
              bgmLabel={bgmLabel} aiHook={editor.aiHook} rendering={editor.rendering} renderStatus={renderStatus} renderError={editor.latestRenderJob?.errorMessage}
              videoUrl={editor.videoUrl} coverUrl={editor.coverUrl} staleVideoNotice={staleVideoNotice} pickerIdx={pickerIdx} complianceHits={complianceHits}
              onVoice={editor.setVoiceId} onBgm={editor.setBgmId} onSubtitle={editor.setSubtitle} onRender={() => void editor.startRender()}
              onCancelRender={() => void editor.cancelRender()} onAiHook={editor.setAiHook} onPick={setPickerIdx}
              onSpoken={(idx, text) => editor.setSegments((prev) => prev.map((it, i) => (i === idx ? { ...it, spokenText: text } : it)))}
              onChooseAsset={(idx, asset) => { editor.setSegments((prev) => prev.map((it, i) => (i === idx ? { ...it, assetId: asset.id, assetName: asset.title } : it))); setPickerIdx(null); }}
              onGoUpload={() => { void handleClose(); props.onNavigate('/assets'); }}
            />
          ) : null}

          {draft.contentFormat === 'IMAGE_NOTE' ? (
            <ViralImagePane
              storeId={props.storeId} segments={editor.segments} assetThumbUrls={editor.assetThumbUrls} title={editor.title} body={editor.bodyText}
              hashtags={editor.hashtags} ctaText={editor.ctaText} pickerIdx={pickerIdx} complianceHits={complianceHits}
              onTitle={editor.setTitle} onBody={editor.setBodyText} onHashtags={editor.setHashtags} onCtaText={editor.setCtaText} onOpenPicker={setPickerIdx}
              onChooseAsset={(idx, asset) => { editor.setSegments((prev) => prev.map((it, i) => (i === idx ? { ...it, assetId: asset.id, assetName: asset.title } : it))); setPickerIdx(null); }}
              onRemoveAsset={(idx) => editor.setSegments((prev) => prev.map((it, i) => (i === idx ? { ...it, assetId: null, assetName: idx === 0 ? '待选封面实拍图' : '待选门店实拍图' } : it)))}
              onGoUpload={() => { void handleClose(); props.onNavigate('/assets'); }}
            />
          ) : null}
        </div>
      )}
    </Modal>
  );
}
