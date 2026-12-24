export interface ViralKpiItem {
  readonly label: string;
  readonly value: string;
  readonly subText: string;
}

/** 效果与 ROI 四联指标条：标签/辅文 12px，数字 29px，首项数字用品牌色 */
export function ViralKpiStrip({ items }: { readonly items: readonly ViralKpiItem[] }) {
  return (
    <div className="grid grid-cols-2 gap-y-4 border-y border-outline py-5 lg:grid-cols-4">
      {items.map((item, idx) => (
        <div key={item.label} className="flex flex-col gap-1 px-3.5">
          <span className="text-label text-content-muted">{item.label}</span>
          <span className={`num font-mono text-viral-kpi font-bold tracking-tight ${idx === 0 ? 'text-brand' : 'text-content'}`}>
            {item.value}
          </span>
          <span className="text-label text-content-muted">{item.subText}</span>
        </div>
      ))}
    </div>
  );
}
