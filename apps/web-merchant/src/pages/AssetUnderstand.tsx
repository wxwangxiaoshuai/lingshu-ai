import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { AssetQuoteSchema, type AssetQuote, type AssetUnderstandRequest, type AssetView } from '@lingshu/shared';
import { Button, Modal, Text, toast } from '@lingshu/ui';
import { merchantFetch } from '../api-client';

const base = '/api/v1/merchant/assets/';
type Items = AssetUnderstandRequest['items'];

export async function beginUnderstanding(items: Items, maxPoints: number, idempotencyKey: string, signal?: AbortSignal) {
  const request: AssetUnderstandRequest = { items, maxPoints, idempotencyKey };
  await merchantFetch(base + 'batch/understand', { method: 'POST', body: JSON.stringify(request), signal });
}

export function AssetUnderstand({ assets, done }: { assets: AssetView[]; done: () => void }) {
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<{ estimate: AssetQuote; items: Items; key: string }>();
  const [error, setError] = useState('');

  // 混合勾选时自动过滤出待理解/失败项，不再静默隐藏按钮。
  const eligible = assets.filter((a) => a.status === 'ACTIVE' && ['STORED_ONLY', 'FAILED'].includes(a.analysis));
  if (assets.length === 1 && eligible.length === 0) return null;

  async function proceed() {
    if (!eligible.length) return;
    setBusy(true);
    setError('');
    try {
      if (!review) {
        const items = eligible.map((a) => ({ assetId: a.id, revision: a.revision }));
        const estimate = AssetQuoteSchema.parse(
          await merchantFetch(base + 'quote', { method: 'POST', body: JSON.stringify({ items }) }),
        );
        setReview({ estimate, items, key: crypto.randomUUID() });
        return;
      }
      await beginUnderstanding(review.items, review.estimate.points, review.key);
      toast.success(`已提交 ${review.items.length} 项素材进行 AI 理解`);
      setReview(undefined);
      done();
    } catch (e) {
      setError(e instanceof Error ? e.message : '素材理解暂不可用');
    } finally {
      setBusy(false);
    }
  }

  const label = assets.length > 1
    ? eligible.length > 0
      ? `批量 AI 理解（${eligible.length} 项待处理）`
      : '选中项均已完成理解'
    : eligible[0]?.analysis === 'FAILED'
      ? '重试 AI 理解'
      : '补全 AI 理解';

  return (
    <>
      <Button
        variant={eligible.length > 0 ? 'primary' : 'secondary'}
        size="sm"
        disabled={busy || eligible.length === 0}
        onClick={proceed}
      >
        <Sparkles aria-hidden size={14} /> {label}
      </Button>
      {error && !review && <Text role="alert" tone="warning" size="label">{error}</Text>}
      {review && (
        <Modal
          open
          appearance="library"
          title="AI 理解与合规体检"
          onOpenChange={(v) => { if (!v && !busy) { setReview(undefined); setError(''); } }}
          footer={
            <>
              <Button disabled={busy} onClick={() => { setReview(undefined); setError(''); }}>取消</Button>
              <Button disabled={busy || !review.estimate.affordable} variant="primary" onClick={proceed}>
                确认理解（{review.items.length} 项）
              </Button>
            </>
          }
        >
          <div className="grid gap-2">
            <Text>
              将为 {review.items.length} 项待理解素材执行 AI 理解，预计最多消耗 {review.estimate.points} 积分，按实际消耗扣分。
            </Text>
            {assets.length > review.items.length && (
              <Text size="label" tone="muted">已自动跳过 {assets.length - review.items.length} 项已完成或进行中的素材。</Text>
            )}
            {!review.estimate.affordable && (
              <Text role="status" tone="warning">积分不足，原文件已保留。充值后可补做 AI 理解。</Text>
            )}
            {error && <Text role="alert" tone="warning">{error}</Text>}
          </div>
        </Modal>
      )}
    </>
  );
}
