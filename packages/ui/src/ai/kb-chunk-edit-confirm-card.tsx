import {
  HITL_APPROVAL_STATUS_LABELS,
  type HitlApprovalResolvedState,
  type KbChunkEditConfirmCardProps,
} from '@lingshu/shared';
import { Edit3, FileEdit } from 'lucide-react';
import { useId, useState } from 'react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { TextLineDiff } from '../text-line-diff.js';
import { Textarea } from '../textarea.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

function makeChunkDecisionKey(approvalId: string, decision: string): string {
  const rand =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return `hitl_chunk_${approvalId}_${decision}_${rand}`;
}

/**
 * 知识库切片原位微调 L2 确认卡片（UI-03）：
 * - 复用 TextLineDiff 呈现修改前后差异；
 * - 支持原位展开 Textarea 微调切片正文（单层聚焦环、无抽屉），并通过 HITL_DECISION 提交 APPROVED / APPROVED_WITH_EDITS / REJECTED；
 * - 复用 HitlApprovalResolvedState 实现多端 SSE 同步与刷新回放原地收敛。
 */
export interface KbChunkEditConfirmCardComponentProps extends KbChunkEditConfirmCardProps {
  readonly readonlyMode?: boolean;
}

export function KbChunkEditConfirmCard({
  approvalId,
  kbId,
  kbName,
  docTitle,
  chunkId,
  chunkLocation,
  beforeContent,
  afterContent,
  estimatedCredits,
  canDecide = true,
  cannotDecideReason,
  readonlyMode = false,
  resolvedState,
}: KbChunkEditConfirmCardComponentProps) {
  const [editing, setEditing] = useState(false);
  const [draftContent, setDraftContent] = useState(afterContent);
  const [localResolved, setLocalResolved] = useState<HitlApprovalResolvedState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const textareaId = useId();

  const effectiveResolved = resolvedState ?? localResolved;

  if (effectiveResolved) {
    const statusLabel = HITL_APPROVAL_STATUS_LABELS[effectiveResolved.status] ?? '已处理';
    const isApproved =
      effectiveResolved.status === 'APPROVED' || effectiveResolved.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isApproved ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            {isApproved ? '已更新切片并重新生效' : statusLabel} · {kbName} / {docTitle}
          </span>
        }
      />
    );
  }

  const trimmedDraft = draftContent.trim();
  const hasUserEdit = trimmedDraft !== afterContent.trim();
  const decision = hasUserEdit ? 'APPROVED_WITH_EDITS' : 'APPROVED';
  const showButtons = canDecide && !readonlyMode;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        showButtons ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={editing}
              onClick={() => setEditing((prev) => !prev)}
            >
              <Edit3 className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
              {editing ? '收起微调' : '微调内容'}
            </Button>
            <LiquidActionButton
              label="暂不修改"
              variant="secondary"
              action={{
                kind: 'HITL_DECISION',
                approvalId,
                decision: 'REJECTED',
                reason: '用户取消本次切片修改',
                idempotencyKey: makeChunkDecisionKey(approvalId, 'REJECTED'),
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setLocalResolved({ status: 'REJECTED', decidedAt: new Date().toISOString() });
              }}
              onError={(err) => setErrorMsg(err instanceof Error ? err.message : '提交驳回失败，请稍后重试')}
            />
            <LiquidActionButton
              label={hasUserEdit ? '保存微调并更新切片' : '确认更新切片'}
              variant="primary"
              disabled={!trimmedDraft}
              action={{
                kind: 'HITL_DECISION',
                approvalId,
                decision,
                ...(hasUserEdit
                  ? { editedArgs: { kbId, chunkId, content: trimmedDraft } }
                  : {}),
                idempotencyKey: makeChunkDecisionKey(approvalId, decision),
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setLocalResolved({ status: decision, decidedAt: new Date().toISOString() });
              }}
              onError={(err) => setErrorMsg(err instanceof Error ? err.message : '提交更新失败，请稍后重试')}
            />
          </>
        ) : null
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          <FileEdit className="h-4 w-4 text-brand mt-0.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-body font-semibold text-content break-words">
              {kbName} / {docTitle}
            </p>
            <p className="text-label text-content-muted">
              {chunkLocation ? `${chunkLocation} · ` : ''}修改后将自动重算向量并生效
              {typeof estimatedCredits === 'number' ? (
                <span className="ml-1.5 tabular-nums">· 预计 {estimatedCredits} 积分</span>
              ) : null}
            </p>
          </div>
        </div>
        <StatusBadge tone="orange">L2 需确认</StatusBadge>
      </div>

      <div className="mt-3">
        <TextLineDiff
          beforeText={beforeContent}
          afterText={trimmedDraft || afterContent}
          beforeLabel="原切片内容"
          afterLabel="修改后内容"
          emptyText="切片正文暂无差异"
        />
      </div>

      {editing ? (
        <div className="mt-3 space-y-1.5">
          <label htmlFor={textareaId} className="block text-label font-medium text-content">
            微调切片正文
          </label>
          <Textarea
            id={textareaId}
            name="chunkContent"
            autoComplete="off"
            value={draftContent}
            onChange={(e) => setDraftContent(e.target.value)}
            rows={5}
            placeholder="请输入修改后的切片正文…"
          />
        </div>
      ) : null}

      {!canDecide ? (
        <div className="mt-2.5">
          <InlineCallout tone="warn">
            {cannotDecideReason || '当前账号角色无权执行此操作，请联系门店店长或企业主处理'}
          </InlineCallout>
        </div>
      ) : null}

      {errorMsg ? (
        <div className="mt-2.5" aria-live="polite">
          <InlineCallout tone="error">{errorMsg}</InlineCallout>
        </div>
      ) : null}
    </LiquidSurfaceFrame>
  );
}
