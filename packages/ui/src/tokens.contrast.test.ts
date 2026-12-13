import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * NFR-01 对比度守卫：读取 tokens.css，对「文字 / 背景」配对逐项按 WCAG 2.x 相对亮度公式计算。
 * 正文与小字 ≥ 4.5:1，大字（≥ 24px 或 ≥ 18.66px 粗体）≥ 3:1。禁用态文字按规范豁免，不在清单内。
 * 改动任何色值前先跑本测试：不达标时应调整色值，而不是放宽阈值。
 */
const css = readFileSync(resolvePath(process.cwd(), 'src/tokens.css'), 'utf8');

/** 解析 `--name: #hex;` 与 `--color-x: var(--ref-y);`，把语义 Token 解析到十六进制 */
function resolveTokens(source: string): Map<string, string> {
  const raw = new Map<string, string>();
  for (const m of source.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) raw.set(m[1]!, m[2]!.trim());
  const resolve = (name: string, depth = 0): string => {
    const value = raw.get(name);
    if (!value || depth > 5) throw new Error(`Token 未定义或循环引用：--${name}`);
    const ref = /^var\(--([a-z0-9-]+)\)$/.exec(value);
    return ref ? resolve(ref[1]!, depth + 1) : value;
  };
  const out = new Map<string, string>();
  for (const name of raw.keys()) {
    try {
      out.set(name, resolve(name));
    } catch {
      /* 非颜色变量（阴影、字体等）忽略 */
    }
  }
  return out;
}

const tokens = resolveTokens(css);

function color(name: string): string {
  const value = tokens.get(name);
  if (!value || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`--${name} 不是十六进制色：${value ?? '未定义'}`);
  return value;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** 渐变各色标，供「白字在渐变上」逐点校验 */
function gradientStops(name: string): string[] {
  const value = /--([a-z-]+):\s*linear-gradient\(([^;]+)\);/g;
  for (const m of css.matchAll(value)) {
    if (m[1] === name) return [...m[2]!.matchAll(/#[0-9a-f]{6}/gi)].map((s) => s[0]);
  }
  throw new Error(`渐变未定义：--${name}`);
}

const HUES = ['blue', 'wathet', 'turquoise', 'green', 'yellow', 'orange', 'red'] as const;

describe('tokens.css 对比度（NFR-01）', () => {
  it.each(HUES)('多彩标签 %s：深字对浅底 ≥ 4.5', (hue) => {
    expect(contrast(color(`ref-hue-${hue}-fg`), color(`ref-hue-${hue}-bg`))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(HUES)('多彩深字 %s 对白底与 workspace 底 ≥ 4.5', (hue) => {
    expect(contrast(color(`ref-hue-${hue}-fg`), color('ref-white'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color(`ref-hue-${hue}-fg`), color('ref-gray-50'))).toBeGreaterThanOrEqual(4.5);
  });

  it('正文三级文字在白底与画布底上 ≥ 4.5', () => {
    for (const bg of ['ref-white', 'ref-gray-50', 'ref-gray-100']) {
      expect(contrast(color('ref-gray-550'), color(bg))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('ref-gray-600'), color(bg))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('ref-gray-900'), color(bg))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('白字按钮：主按钮默认 / 悬停 / 按下与危险实心默认 / 悬停 ≥ 4.5', () => {
    for (const bg of ['ref-blue-600', 'ref-blue-500', 'ref-blue-700', 'ref-danger-solid', 'ref-danger-solid-hover']) {
      expect(contrast(color('ref-white'), color(bg)), bg).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('品牌色文字在白底与浅蓝底：brand 对白 ≥ 4.5，浅蓝底上须使用 brand-action', () => {
    expect(contrast(color('ref-blue-600'), color('ref-white'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color('ref-blue-700'), color('ref-blue-50'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color('ref-blue-700'), color('ref-blue-100'))).toBeGreaterThanOrEqual(4.5);
  });

  it('危险线框按钮文字对其浅底 ≥ 4.5', () => {
    expect(contrast(color('ref-hue-red-fg'), color('ref-danger-surface'))).toBeGreaterThanOrEqual(4.5);
  });

  it('AI 按钮渐变（承载白字）每个色标 ≥ 4.5', () => {
    for (const stop of gradientStops('gradient-ai-solid')) {
      expect(contrast('#ffffff', stop), stop).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('AI 渐变文字（仅限大字）每个色标对白底与 workspace 底 ≥ 3', () => {
    for (const stop of gradientStops('gradient-ai-text')) {
      expect(contrast(stop, '#ffffff'), stop).toBeGreaterThanOrEqual(3);
      expect(contrast(stop, color('ref-gray-50')), stop).toBeGreaterThanOrEqual(3);
    }
  });

  it('语义状态色 success / warning / danger 作文字用时对白底 ≥ 4.5', () => {
    for (const name of ['color-success', 'color-warning', 'color-danger']) {
      expect(contrast(color(name), color('ref-white')), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('浅色机甲语义色全部派生自 --ref-* 且为合法十六进制', () => {
    for (const name of [
      'color-mecha-shell',
      'color-mecha-shell-shade',
      'color-mecha-rim',
      'color-mecha-visor',
      'color-mecha-visor-edge',
      'color-mecha-glow',
      'color-mecha-amber',
      'color-mecha-amber-glow',
    ]) {
      expect(color(name)).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('零紫粉：所有十六进制色相不落在紫 / 粉区间（hue 255°–345°）', () => {
    const hits: string[] = [];
    const hexes = new Set([...css.matchAll(/#[0-9a-f]{6}/gi)].map((m) => m[0].toLowerCase()));
    for (const hex of hexes) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const chroma = max - min;
      if (chroma < 0.12) continue; // 近似中性色
      let hue = 0;
      if (max === r) hue = ((g - b) / chroma) % 6;
      else if (max === g) hue = (b - r) / chroma + 2;
      else hue = (r - g) / chroma + 4;
      hue = (hue * 60 + 360) % 360;
      if (hue >= 255 && hue <= 345) hits.push(`${hex}(${Math.round(hue)}°)`);
    }
    expect(hits).toEqual([]);
  });
});
