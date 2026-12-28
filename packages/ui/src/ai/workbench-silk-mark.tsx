import { useId } from 'react';
import { BrandMark } from '../brand-logo.js';

/** 与 steward-review/silk.js 同一组参数：首屏丝绸徽标与波面只在空白会话出现。 */

function silkStrandPath(t: number): string {
  const q = t * Math.PI * 2;
  let d = '';
  for (let j = 0; j < 127; j += 1) {
    const u = j / 126;
    const a = u * Math.PI * 2;
    const r = 52 + 8 * Math.cos(2 * a + q) + 6 * Math.sin(a * 3 + q * 0.5) + 2 * Math.sin(3 * a + t * 2);
    const x = 80 + r * Math.cos(a) + 5 * Math.sin(2 * a + q);
    const y = 80 + r * Math.sin(a) - 5 * Math.cos(2 * a + q);
    d += `${j ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return `${d}Z`;
}

const SILK_STRANDS = Array.from({ length: 78 }, (_, i) => {
  const t = i / 77;
  return {
    d: silkStrandPath(t),
    opacity: Number((0.25 + 0.48 * t).toFixed(3)),
    strokeWidth: i % 6 === 0 ? 1.25 : 0.8,
  };
});

const WAVE_BEAMS = Array.from({ length: 44 }, (_, i) => {
  const t = i / 43;
  return {
    opacity: 0.16 + t * 0.31,
    strokeWidth: i % 9 ? 0.59 : 0.95,
    d: `M-5 ${106 + 42 * t} C 206 ${68 - 180 * t} 281 ${283 - 130 * t} 487 ${105 + 20 * t} C 577 ${61 + 59 * t} 617 ${82 + 64 * t} 697 ${103 + 21 * t} S 843 ${217 - 217 * t} 1011 ${94 - 54 * t} S 1225 ${40 + 195 * t} 1332 ${119 - 23 * t}`,
  };
});

const WAVE_DUST = Array.from({ length: 120 }, (_, i) => {
  const t = i / 119;
  return {
    x: Number((115 + t * 1090).toFixed(1)),
    y: Number((111 + 35 * Math.sin(t * 18 - 1) + 22 * Math.sin(t * 543) + 15 * Math.sin(t * 175)).toFixed(1)),
    r: i % 7 ? 0.68 : 1.35,
    mint: t >= 0.5,
    opacity: Number((0.22 + 0.3 * Math.cos(i * 3) ** 2).toFixed(3)),
  };
});

/** 居中丝绸光球 + 品标，替代旧机甲主视觉。 */
export function WorkbenchSilkMark({ size = 'stage' }: { readonly size?: 'stage' | 'chat' }) {
  const uid = useId().replace(/:/g, '');
  const silkId = `silk-${uid}`;
  const skyId = `sky-${uid}`;
  const px = size === 'chat' ? 28 : undefined;
  return (
    <div className={size === 'chat' ? 'workbench-silk-mark-chat' : 'workbench-silk-mark'} aria-hidden="true">
      <svg viewBox="0 0 160 160" width={px} height={px} className="workbench-silk-svg">
        <defs>
          <linearGradient id={silkId} x1=".15" y1=".84" x2=".82" y2=".12">
            <stop stopColor="var(--ref-wb-cobalt-2)" />
            <stop offset="0.25" stopColor="var(--color-brand)" />
            <stop offset="0.5" stopColor="var(--ref-wb-ribbon-0)" />
            <stop offset="0.75" stopColor="var(--ref-wb-ribbon-1)" />
            <stop offset="1" stopColor="var(--ref-wb-ribbon-2)" />
          </linearGradient>
          <radialGradient id={skyId} cx=".45" cy=".37" r=".66">
            <stop stopColor="var(--color-surface)" />
            <stop offset=".53" stopColor="var(--ref-wb-shell-1)" stopOpacity=".84" />
            <stop offset=".8" stopColor="var(--ref-wb-ribbon-1)" stopOpacity=".6" />
            <stop offset=".96" stopColor="var(--ref-wb-ribbon-0)" stopOpacity=".65" />
            <stop offset="1" stopColor="var(--color-surface)" />
          </radialGradient>
        </defs>
        <circle cx="80" cy="80" r="51" fill={`url(#${skyId})`} />
        <g fill="none" stroke={`url(#${silkId})`}>
          {SILK_STRANDS.map((strand, index) => (
            <path key={index} d={strand.d} opacity={strand.opacity} strokeWidth={strand.strokeWidth} />
          ))}
        </g>
      </svg>
      <BrandMark size={size === 'chat' ? 14 : 42} title="" className="workbench-silk-bird" />
    </div>
  );
}

/** 空白会话两侧波面与尘点，中心留给丝绸徽标。 */
export function WorkbenchSilkWave() {
  const uid = useId().replace(/:/g, '');
  const waveId = `wave-${uid}`;
  return (
    <svg className="workbench-silk-wave" viewBox="0 0 1320 220" fill="none" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={waveId} x1="0" y1="0" x2="1" y2="0">
          <stop stopColor="var(--ref-wb-cobalt-1)" />
          <stop offset="0.25" stopColor="var(--ref-wb-ribbon-0)" />
          <stop offset="0.5" stopColor="var(--ref-wb-ribbon-1)" />
          <stop offset="0.75" stopColor="var(--ref-wb-ribbon-2)" />
          <stop offset="1" stopColor="var(--ref-wb-ribbon-3)" />
        </linearGradient>
      </defs>
      {WAVE_BEAMS.map((beam, index) => (
        <path
          key={index}
          d={beam.d}
          stroke={`url(#${waveId})`}
          opacity={beam.opacity}
          strokeWidth={beam.strokeWidth}
        />
      ))}
      {WAVE_DUST.map((dot, index) => (
        <circle
          key={`d${index}`}
          cx={dot.x}
          cy={dot.y}
          r={dot.r}
          fill={dot.mint ? 'var(--ref-wb-jade-1)' : 'var(--ref-wb-ribbon-0)'}
          opacity={dot.opacity}
        />
      ))}
    </svg>
  );
}
