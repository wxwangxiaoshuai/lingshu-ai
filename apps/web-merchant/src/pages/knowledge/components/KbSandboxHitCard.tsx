import { useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import type { KbChunkAssetId, KbId, KbSearchHitDto } from '@lingshu/shared';
import { KB_SCOPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  KnowledgeChunkItem,
  KnowledgeHighlightText,
  StatusBadge,
  Surface,
  Tag,
  Text,
} from '@lingshu/ui';
import type { MerchantKbDto } from '../../../api/kb-api';
import {
  buildHumanMatchReasons,
  buildNaturalAttribution,
  mapMatchLevel,
  resolveSandboxEditAction,
} from '../kb-sandbox-helpers';

interface KbSandboxHitCardProps {
  readonly hit: KbSearchHitDto;
  readonly query: string;
  readonly kb?: MerchantKbDto;
  readonly writable: boolean;
  readonly canConvertQa: boolean;
  readonly urls: Readonly<Record<string, string>>;
  readonly onEditInline: (hit: KbSearchHitDto) => void;
  readonly onJumpToQaEdit: (kbId: KbId) => void;
  readonly onConvertToQa: (hit: KbSearchHitDto) => void;
  readonly onOpenLightbox: (assetId: KbChunkAssetId, caption: string) => void;
}

/** 召回测试单条命中项（对齐 957 knowledge.html .hit：原文青绿高亮 + 底部平铺操作行） */
export function KbSandboxHitCard(props: KbSandboxHitCardProps) {
  const [whyOpen, setWhyOpen] = useState(false);
  const { hit } = props;
  const match = mapMatchLevel(hit.score);
  const reasons = buildHumanMatchReasons(hit);
  const editAction = resolveSandboxEditAction(hit, props.writable);

  return (
    <KnowledgeChunkItem className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="body" weight="semibold">{hit.documentTitle}</Text>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone={match.tone}>相关度 {hit.score.toFixed(2)} · {match.label}</StatusBadge>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Text size="label" tone="muted">
          {props.kb?.name ?? KB_SCOPE_LABELS[hit.scope]}
          {hit.pageNo ? ` · 第 ${hit.pageNo} 页` : ''}
          {hit.sectionPath.length > 0 ? ` · ${hit.sectionPath.join(' / ')}` : ''}
        </Text>
        {reasons.map((r) => (
          <Tag key={r} tone="blue">{r}</Tag>
        ))}
      </div>

      <KnowledgeHighlightText text={hit.content} query={props.query} />

      {hit.attachments.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {hit.attachments.map((att) => {
            const thumbUrl = props.urls[att.assetId];
            const label = att.caption || (att.pageNo ? `第 ${att.pageNo} 页附图` : '溯源附图');
            return (
              <Button
                key={att.assetId}
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => props.onOpenLightbox(att.assetId, label)}
              >
                {thumbUrl ? (
                  <img src={thumbUrl} alt={label} width={24} height={24} className="size-5 object-cover" />
                ) : (
                  <ImageIcon className="size-3.5" aria-hidden="true" />
                )}
                <span>{label}</span>
              </Button>
            );
          })}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 pt-0.5">
        <Button type="button" variant="text" size="sm" aria-expanded={whyOpen} onClick={() => setWhyOpen((v) => !v)}>
          {whyOpen ? '收起召回依据' : '为什么找到这条？'}
        </Button>
        {editAction === 'INLINE_CONTENT' ? (
          <Button type="button" variant="text" size="sm" onClick={() => props.onEditInline(hit)}>
            微调该片段
          </Button>
        ) : editAction === 'REDIRECT_QA' ? (
          <Button type="button" variant="text" size="sm" onClick={() => props.onJumpToQaEdit(hit.kbId)}>
            微调该片段
          </Button>
        ) : null}
        {props.canConvertQa ? (
          <Button type="button" variant="text" size="sm" onClick={() => props.onConvertToQa(hit)}>
            转为标准问答
          </Button>
        ) : null}
      </div>

      {whyOpen ? (
        <Surface tone="subtle" radius="md" border="hairline" padding="sm" className="space-y-2">
          <Text as="p" size="label" tone="muted">{buildNaturalAttribution(hit)}</Text>
          {hit.debug?.matchedChildSnippet ? (
            <div>
              <Text size="label" tone="muted">最相关原文子片段：</Text>
              <Text as="p" size="label" className="mt-1 whitespace-pre-wrap">{hit.debug.matchedChildSnippet}</Text>
            </div>
          ) : null}
        </Surface>
      ) : null}
    </KnowledgeChunkItem>
  );
}
