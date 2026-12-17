import type { KbIngestSummaryCardProps } from '@lingshu/shared';
import { BookOpen, CheckCircle2, FileText, Loader2 } from 'lucide-react';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

/** 知识库入库结果摘要卡片（UI-02：L1 自动写回执，支持 INGESTED / PROCESSING 双态） */
export function KbIngestSummaryCard({
  status,
  kbName,
  sourceKind,
  itemCount,
  previewItems,
  targetRoutePath,
}: KbIngestSummaryCardProps) {
  const isIngested = status === 'INGESTED';
  const kindLabel = sourceKind === 'QA' ? '问答条目' : '文档附件';

  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        <>
          <LiquidActionButton
            label={isIngested ? '继续补充一条' : '查看解析进度'}
            variant="secondary"
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: isIngested ? 'kb.continue_add_qa' : 'kb.check_ingest_progress',
              readableIntent: isIngested
                ? `继续往知识库「${kbName}」补充一条新的问答`
                : `帮我查看知识库「${kbName}」刚才提交文档的最新解析入库进度`,
            }}
          />
          <LiquidActionButton
            label="前往知识库查看"
            variant="primary"
            action={{
              kind: 'INSPECT_NAV',
              target: { routePath: targetRoutePath },
            }}
          />
        </>
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {isIngested ? (
            <CheckCircle2 className="h-4 w-4 text-success shrink-0" aria-hidden="true" />
          ) : (
            <Loader2 className="h-4 w-4 text-brand animate-spin motion-reduce:animate-none shrink-0" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <p className="text-body font-semibold text-content truncate">{kbName}</p>
            <p className="text-caption text-content-muted">
              {kindLabel} · 共 <span className="tabular-nums font-medium">{itemCount}</span> 项
            </p>
          </div>
        </div>
        <StatusBadge tone={isIngested ? 'green' : 'blue'}>
          {isIngested ? '已入库' : '解析入库中'}
        </StatusBadge>
      </div>

      {previewItems.length > 0 ? (
        <ul className="mt-3 space-y-2 border-t border-hairline pt-2.5">
          {previewItems.map((item, idx) => (
            <li key={`${item.title}_${idx}`} className="flex items-start gap-2">
              {sourceKind === 'QA' ? (
                <BookOpen className="h-3.5 w-3.5 text-content-muted mt-0.5 shrink-0" aria-hidden="true" />
              ) : (
                <FileText className="h-3.5 w-3.5 text-content-muted mt-0.5 shrink-0" aria-hidden="true" />
              )}
              <div className="min-w-0">
                <p className="text-label font-medium text-content break-words">{item.title}</p>
                {item.subtitle ? (
                  <p className="text-caption text-content-muted break-words line-clamp-2">{item.subtitle}</p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </LiquidSurfaceFrame>
  );
}
