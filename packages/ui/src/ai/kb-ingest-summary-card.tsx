import type { KbIngestSummaryCardProps } from '@lingshu/shared';
import { BookOpen, FileText } from 'lucide-react';
import { StatusBadge } from '../tag.js';
import { A2uiListItem, A2uiMeta } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

/** 知识库入库结果摘要卡片（UI-02：L1 自动写回执，支持 INGESTED / PROCESSING 双态） */
function KbIngestSummaryCardInner({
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
      title="店铺资料入库回执"
      headerExtra={<StatusBadge tone={isIngested ? 'green' : 'blue'}>{isIngested ? '已存入知识库' : '正在学习资料'}</StatusBadge>}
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
      <A2uiMeta items={[kbName, `来源：${kindLabel}`, `共 ${itemCount} 条`]} />

      {previewItems.length > 0 ? (
        <ul className="space-y-2">
          {previewItems.map((item, idx) => (
            <A2uiListItem key={`${item.title}_${idx}`}>
              <div className="flex items-start gap-2">
                {sourceKind === 'QA' ? (
                  <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
                ) : (
                  <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <p className="break-words text-label font-medium text-content">{item.title}</p>
                  {item.subtitle ? (
                    <p className="line-clamp-2 break-words text-label text-content-muted">{item.subtitle}</p>
                  ) : null}
                </div>
              </div>
            </A2uiListItem>
          ))}
        </ul>
      ) : null}
    </LiquidSurfaceFrame>
  );
}


export function KbIngestSummaryCard(props: Parameters<typeof KbIngestSummaryCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="kb_ingest_summary">
      <KbIngestSummaryCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
