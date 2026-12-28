import { useState } from 'react';
import {
  Button,
  Divider,
  InlineCallout,
  Modal,
  StatusBadge,
  Surface,
  Text,
  linkClassName,
  toast,
} from '@lingshu/ui';
import {
  GEO_PROBE_ENGINE_LABELS as engines,
  type GeoProbeEngine,
  type GeoProbeEvidenceDto,
} from '@lingshu/shared';
import { previewUploadedFile } from '../../api/file-api';

const evidenceTime = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function statusOf(proof: GeoProbeEvidenceDto): { tone: 'green' | 'orange' | 'gray'; label: string } {
  if (proof.status !== 'SUCCEEDED') return { tone: 'gray', label: '暂未拿到有效回答' };
  if (proof.brandMentioned) return { tone: 'green', label: '已推荐本店' };
  return { tone: 'orange', label: '还没推荐本店' };
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Text size="label" tone="muted">{label}</Text>
      <Text className="break-words">{value}</Text>
    </div>
  );
}

function ProofMedia({
  proof,
  shot,
  onShot,
}: {
  proof: GeoProbeEvidenceDto;
  shot: string;
  onShot: (url: string) => void;
}) {
  return (
    <>
      {proof.screenshotCosKey?.startsWith('file:') ? (
        <Button
          variant="text"
          onClick={() =>
            void previewUploadedFile(proof.screenshotCosKey!.slice(5))
              .then(onShot)
              .catch(() => toast.error('无法读取原始截图'))
          }
        >
          查看原始截图
        </Button>
      ) : null}
      {shot ? (
        <Surface border="hairline" radius="lg" className="overflow-hidden">
          <img src={shot} alt="原始搜店截图" width={640} height={360} className="h-auto w-full" />
        </Surface>
      ) : null}
    </>
  );
}

function ProofLinks({ links }: { links: ReadonlyArray<{ title?: string; url: string; domain: string }> }) {
  if (!links.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <Text size="label" tone="muted">AI 引用的网页</Text>
      {links.map((item, index) => (
        <a className={linkClassName()} href={item.url} key={`${item.url}-${index}`} rel="noreferrer" target="_blank">
          {item.title || item.domain} ↗
        </a>
      ))}
    </div>
  );
}

function ProofBody({
  proof,
  shot,
  onShot,
}: {
  proof: GeoProbeEvidenceDto;
  shot: string;
  onShot: (url: string) => void;
}) {
  const succeeded = proof.status === 'SUCCEEDED';
  const links = proof.citedUrlsJson?.filter((item) => /^https?:\/\//i.test(item.url)) ?? [];
  const summary = proof.answerSummary?.trim() || (succeeded ? '暂无回答摘要' : '这次没有拿到可核对的公开回答。');
  const sources = proof.citedDomains.join('、');
  const rivals = proof.competitorsMentioned?.join('、') ?? '';
  const showFacts = Boolean(succeeded || sources || rivals);

  return (
    <div className="flex flex-col gap-4">
      {succeeded ? (
        <div className="flex flex-col gap-2">
          {proof.brandRank ? <Text size="label" tone="success" weight="medium">推荐排在第 {proof.brandRank} 位</Text> : null}
          <Text size="label" tone="muted">AI 原话摘要</Text>
          <Surface tone="subtle" radius="md" border="hairline" padding="sm">
            <Text as="p" className="whitespace-pre-wrap break-words">{summary}</Text>
          </Surface>
        </div>
      ) : (
        <InlineCallout tone="warn">{summary}</InlineCallout>
      )}
      <ProofMedia proof={proof} shot={shot} onShot={onShot} />
      {showFacts ? (
        <>
          <Divider />
          <div className="grid gap-4 sm:grid-cols-2">
            <Fact label="AI 引用的网站" value={sources || '暂无'} />
            <Fact label="顺带提到的同行" value={rivals || '暂无'} />
          </div>
        </>
      ) : null}
      <ProofLinks links={links} />
    </div>
  );
}

export function GeoProofModal({
  proof,
  keywordId,
  onCompose,
  onClose,
}: {
  proof?: GeoProbeEvidenceDto;
  keywordId?: string;
  onCompose?: (keywordId: string) => void;
  onClose: () => void;
}) {
  const [shot, setShot] = useState('');
  const status = proof ? statusOf(proof) : undefined;
  const engine = proof ? engines[proof.engine as GeoProbeEngine] ?? proof.engine : '';
  const when = proof ? evidenceTime.format(new Date(proof.updatedAt)) : '';

  return (
    <Modal
      open={!!proof}
      title="AI 是这样回答的"
      description={proof ? `${engine} · ${when}` : undefined}
      headerActions={status ? <StatusBadge tone={status.tone}>{status.label}</StatusBadge> : undefined}
      footer={
        proof && keywordId && onCompose ? (
          <Button
            variant="primary"
            onClick={() => {
              const targetId = keywordId;
              setShot('');
              onClose();
              onCompose(targetId);
            }}
          >
            针对这个结果写文章抢推荐 →
          </Button>
        ) : undefined
      }
      onOpenChange={(open) => {
        if (!open) {
          setShot('');
          onClose();
        }
      }}
    >
      {proof ? <ProofBody proof={proof} shot={shot} onShot={setShot} /> : null}
    </Modal>
  );
}
