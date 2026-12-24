import { VIRAL_CONTENT_FORMAT_LABELS } from '@lingshu/shared';
import { EmptyState, Heading, Text, ViralGeneCard } from '@lingshu/ui';
import type { ViralGeneView } from '../../api/viral';
import { relativeReuseLabel } from './viral-page-helpers';

export interface ViralGenesPanelProps {
  readonly genes: readonly ViralGeneView[];
  readonly storeNames: Readonly<Record<string, string>>;
  readonly onReuse: (gene: ViralGeneView) => void;
}

/** 爆款基因库：三帧结构卡与复用入口 */
export function ViralGenesPanel(props: ViralGenesPanelProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2} size="viral-section">我的创作结构</Heading>
        <Text size="label" tone="muted">
          根据已发布作品的线索表现沉淀
        </Text>
      </div>
      {props.genes.length === 0 ? (
        <EmptyState
          title="爆款基因库暂为空"
          description="完成追爆并拿到线索成交的高表现作品，可沉淀为可复用的品牌或门店爆款基因。"
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {props.genes.map((g) => (
            <ViralGeneCard
              key={g.id}
              name={g.name}
              scopeLabel={g.scope === 'BRAND_SHARED' ? '全品牌共享' : (g.storeId ? (props.storeNames[g.storeId] ?? '本店专属') : '本店专属')}
              hookType={g.hookType}
              formatLabel={VIRAL_CONTENT_FORMAT_LABELS[g.recommendedFormat]}
              steps={['开场钩子', '实拍证明', '转化引导']}
              reuseCount={g.reuseCount}
              leadsCount={g.totalLeadsAttributed}
              dealsCount={g.totalDealsWon}
              lastReusedLabel={relativeReuseLabel(g.lastReusedAt)}
              onReuse={() => props.onReuse(g)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
