/** 搜店上下两条装饰光带保留同一坐标系，滚动时只更新亮点和短线的位置。 */
export function Passage({ side }: { side: 'entry' | 'exit'; }) {
  const entering = side === 'entry';
  const colors = entering ? ['#0073eb', '#00c5c8'] : ['#00c5c8', '#0073eb'];
  const stroke = 'url(#' + side + ')';
  return (
    <svg className={'passage ' + side} viewBox="0 0 1200 160" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={side}>
          <stop stopColor={colors[0]} />
          <stop offset="1" stopColor={colors[1]} />
        </linearGradient>
      </defs>
      <g transform={entering ? undefined : 'translate(1200 0) scale(-1 1)'}>
        {Array.from({ length: 15 }, (_, i) => {
          const n = i - 7;
          const d = 'M-4 ' + (56 + n * 5) + ' C340 ' + (186 - n * 14) + ' 850 ' + (-28 + n * 5) + ' 1204 ' + (105 + n * 5);
          return <path key={n} d={d} stroke={stroke} opacity={.21 - Math.abs(n) * .019} />;
        })}
        <path className="stream" d="M-4 56 C340 186 850 -28 1204 105" stroke={stroke} pathLength="1" strokeDasharray=".08 1" />
        <g transform="translate(-4 56)"><circle className="aura" r="11" /><circle className="particle" r="4" /></g>
      </g>
    </svg>
  );
}
