import { useEffect, useState } from 'react';
import type { LeadId, SoftAttributionCandidateDto } from '@lingshu/shared';
import { Button, InlineCallout, Text, toast } from '@lingshu/ui';
import { merchantFetch } from '../../api-client';

export interface CommentSoftAttributionBannerProps {
  readonly leadId: LeadId;
  readonly customerName: string;
  readonly canFollow: boolean;
  readonly onMerged?: () => void;
}

/**
 * 924/927/944 7 天公域评论昵称软归因合并轻提示条（COPY-11）
 * 仅展示 7 天内已回复且未合并的高相似公域评论候选，需人工点击「合并归因」确认。
 */
export function CommentSoftAttributionBanner({
  leadId,
  customerName,
  canFollow,
  onMerged,
}: CommentSoftAttributionBannerProps) {
  const [candidates, setCandidates] = useState<readonly SoftAttributionCandidateDto[]>([]);
  const [mergingId, setMergingId] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = customerName.trim();
    if (!trimmed || trimmed === '未知潜客') {
      setCandidates([]);
      return;
    }
    let active = true;
    merchantFetch<{ items: SoftAttributionCandidateDto[] }>(
      `/api/v1/merchant/comment-mining/soft-attribution/candidates?nickname=${encodeURIComponent(trimmed)}&days=7`,
    )
      .then((res) => {
        if (active) setCandidates(res.items ?? []);
      })
      .catch(() => {
        if (active) setCandidates([]);
      });
    return () => {
      active = false;
    };
  }, [leadId, customerName]);

  const top = candidates[0];
  if (!top) return null;

  const handleMerge = async () => {
    setMergingId(top.itemId);
    try {
      await merchantFetch(
        `/api/v1/merchant/comment-mining/items/${encodeURIComponent(top.itemId)}/merge-attribution`,
        {
          method: 'POST',
          body: JSON.stringify({ targetLeadId: leadId }),
        },
      );
      toast.success('已将公域评论归因合并至当前客户线索');
      setCandidates((prev) => prev.filter((c) => c.itemId !== top.itemId));
      onMerged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '合并归因失败');
    } finally {
      setMergingId(null);
    }
  };

  return (
    <InlineCallout tone="info">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <Text size="label" tone="default" as="div">
            疑似 7 天内您在{top.platformLabel}评论区回复过的「{top.authorNickname}」（作品《{top.workTitle}》）
          </Text>
          <Text size="label" tone="muted" as="div">
            原评论：{top.commentText.length > 18 ? `${top.commentText.slice(0, 18)}…` : top.commentText}
          </Text>
        </div>
        {canFollow ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={mergingId === top.itemId}
            onClick={() => void handleMerge()}
          >
            {mergingId === top.itemId ? '合并中…' : '合并归因'}
          </Button>
        ) : null}
      </div>
    </InlineCallout>
  );
}
