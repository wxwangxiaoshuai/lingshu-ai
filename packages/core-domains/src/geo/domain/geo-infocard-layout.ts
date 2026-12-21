import type { GeoInfoCardSlide } from '../ports.js';

/**
 * 933 3:4 干货信息卡纯函数 SVG 排版引擎（零 I/O）
 * - 按中英文视觉宽估算折行（CJK 1.0em，ASCII 0.56em），经 <tspan> 多行渲染
 * - 长句字号自适应（26px / 30px），严格 XML 转义，零外部 <image href>（防 SSRF）
 * - 显式声明 font-family="HarmonyOS Sans SC"，与离线 .ttf 渲染器严格一致
 */

const FONT_FAMILY = 'HarmonyOS Sans SC';
const CARD_W = 900;
const CARD_H = 1200;

export function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 按视觉宽估算折行（CJK 1.0em，ASCII 0.56em），绝不静默硬截断事实 */
export function wrapTextByWidth(
  text: string,
  maxPx: number,
  fontSizePx: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const ch of text.trim()) {
    const chWidth = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch)
      ? fontSizePx
      : fontSizePx * 0.56;
    if (currentWidth + chWidth > maxPx && current.length > 0) {
      lines.push(current);
      if (lines.length >= maxLines) {
        lines[maxLines - 1] = `${lines[maxLines - 1]!.slice(0, -1)}…`;
        return lines;
      }
      current = ch;
      currentWidth = chWidth;
    } else {
      current += ch;
      currentWidth += chWidth;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function buildInfoCardSvg(slide: GeoInfoCardSlide): string {
  const headingLines = wrapTextByWidth(slide.heading, 720, 42, 2);
  const headingNodes = headingLines
    .map((line, i) => `<tspan x="104" dy="${i === 0 ? 0 : 54}">${escapeXml(line)}</tspan>`)
    .join('');

  let cursorY = headingLines.length > 1 ? 260 : 220;
  const bulletBlocks: string[] = [];
  for (const rawBullet of slide.bullets.slice(0, 5)) {
    const trimmed = rawBullet.trim();
    if (!trimmed) continue;
    const fontSize = trimmed.length > 36 ? 26 : 30;
    const lineHeight = fontSize + 12;
    const lines = wrapTextByWidth(trimmed, 692, fontSize, 3);
    const boxH = Math.max(88, 36 + lines.length * lineHeight);
    if (cursorY + boxH > 1080) break;
    const tspans = lines
      .map((l, i) => `<tspan x="104" dy="${i === 0 ? 0 : lineHeight}">${escapeXml(l)}</tspan>`)
      .join('');
    bulletBlocks.push(
      `<rect x="72" y="${cursorY}" width="756" height="${boxH}" rx="12" fill="#F8FAFC" stroke="#E2E8F0" stroke-width="1"/>` +
        `<text x="104" y="${cursorY + 46}" font-family="${FONT_FAMILY}" font-size="${fontSize}" fill="#0F172A">${tspans}</text>`,
    );
    cursorY += boxH + 24;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}">
  <rect width="${CARD_W}" height="${CARD_H}" fill="#FFFFFF"/>
  <rect x="72" y="72" width="12" height="${headingLines.length > 1 ? 104 : 56}" rx="6" fill="#0073EB"/>
  <text x="104" y="114" font-family="${FONT_FAMILY}" font-size="42" font-weight="700" fill="#0F172A">${headingNodes}</text>
  <line x1="72" y1="${headingLines.length > 1 ? 204 : 168}" x2="828" y2="${headingLines.length > 1 ? 204 : 168}" stroke="#E2E8F0" stroke-width="2"/>
  ${bulletBlocks.join('\n  ')}
  <text x="72" y="1142" font-family="${FONT_FAMILY}" font-size="24" fill="#64748B">${escapeXml(slide.footerLabel.slice(0, 36))}</text>
</svg>`;
}
