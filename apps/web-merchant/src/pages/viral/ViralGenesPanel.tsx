import { VIRAL_CONTENT_FORMAT_LABELS } from '@lingshu/shared';
import { EmptyState, Heading, Text, ViralButton, ViralGeneCard } from '@lingshu/ui';
import type { ViralGeneView } from '../../api/viral';
import { extractGeneSteps, relativeReuseLabel } from './viral-page-helpers';

export interface ViralGenesPanelProps {
  readonly genes: readonly ViralGeneView[];
  readonly storeNames: Readonly<Record<string, string>>;
  readonly onReuse: (gene: ViralGeneView) => void;
  readonly onGoTasks: () => void;
}

/** 爆款模板库：读取真实三段节奏结构并一键套用创作 */
export function ViralGenesPanel(props: ViralGenesPanelProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2} size="viral-section">本店爆款模板</Heading>
        <Text size="label" tone="muted">
          把跑出高赞或带来线索的作品沉淀为模板，后续全店可直接复用
        </Text>
      </div>
      {props.genes.length === 0 ? (
        <EmptyState
          title="还没有沉淀爆款模板"
          description="作品发布并拿到好效果后，可在「创作与发布」或「带客效果」中点击「沉淀模板」一键保存。"
          action={
            <ViralButton variant="secondary" onClick={props.onGoTasks}>
              去创作与发布查看
            </ViralButton>
          }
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
              steps={extractGeneSteps(g)}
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
