/**
 * 计价与超时单位人话化无损换算纯函数（967 BR-04 & P1-4）
 * - 加价倍率 m (1.00 ~ 100.00，对齐后端 markupBps 10000 ~ 1000000) <-> markupBps
 * - 套餐折数 d (0.1 ~ 10.0，最多 2 位小数，留空为原价) <-> planDiscountBps (100 ~ 10000)
 * - 超时秒数 s <-> ms
 */

/** 将万分比加价倍率转为人类可读倍数文本（如 25000 -> "2.5"） */
export function markupBpsToMultiplierText(bps: number): string {
  return Number((bps / 10_000).toFixed(4)).toString();
}

/** 将倍率文本无损解析为整数万分比 markupBps（未改动回显文本时原样保留 originalBps） */
export function parseMultiplierToMarkupBps(
  raw: string,
  originalBps?: number,
): { readonly ok: true; readonly bps: number } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: '请输入对外加价倍率（如 2.5）' };
  }
  if (originalBps !== undefined && trimmed === markupBpsToMultiplierText(originalBps)) {
    return { ok: true, bps: originalBps };
  }
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < 1 || val > 100) {
    return { ok: false, error: '加价倍率须在 1.00 ~ 100.00 倍之间' };
  }
  return { ok: true, bps: Math.round(val * 10_000) };
}

/** 根据倍率实时计算平台毛利率百分比文本（如 2.5 -> "60.0"） */
export function computeGrossMarginPercent(multiplierRaw: string): string | null {
  const val = Number(multiplierRaw.trim());
  if (!Number.isFinite(val) || val < 1) return null;
  return (((val - 1) / val) * 100).toFixed(1);
}

/** 将套餐折扣万分比转为折数文本（如 8500 -> "8.5"、8750 -> "8.75"、8555 -> "8.555"） */
export function discountBpsToFoldText(bps: number | undefined): string {
  if (!bps || bps >= 10_000) return '';
  return Number((bps / 1_000).toFixed(3)).toString();
}

/** 将折数文本无损解析为整数万分比 planDiscountBps（未改动回显文本时原样保留 originalBps） */
export function parseFoldToDiscountBps(
  raw: string,
  originalBps?: number,
): { readonly ok: true; readonly bps: number | undefined } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, bps: undefined };
  if (originalBps !== undefined && trimmed === discountBpsToFoldText(originalBps)) {
    return { ok: true, bps: originalBps };
  }
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    return { ok: false, error: '套餐折数最多支持 2 位小数（如 8.5 或 8.75 折）' };
  }
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < 0.1 || val > 10) {
    return { ok: false, error: '套餐折数须在 0.1 ~ 10.0 折之间' };
  }
  const bps = Math.round(val * 1_000);
  return { ok: true, bps: bps >= 10_000 ? undefined : bps };
}

/** 毫秒转秒文本 */
export function msToSecondsText(ms: number): string {
  return String(Math.max(1, Math.round(ms / 1_000)));
}

/** 秒文本解析为毫秒（校验范围与整数） */
export function parseSecondsToMs(raw: string, minSec: number, maxSec: number, label: string): number {
  const sec = Number(raw.trim());
  if (!Number.isFinite(sec) || !Number.isInteger(sec) || sec < minSec || sec > maxSec) {
    throw new Error(`${label}须为 ${minSec} ~ ${maxSec} 秒之间的整数`);
  }
  return sec * 1_000;
}

/** 解析 FLAT_UNIT 计价基数分母（1 ~ 10,000,000 正整数，留空默认 1） */
export function parsePriceBasisUnits(
  raw: string,
): { readonly ok: true; readonly basis: number } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, basis: 1 };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: '计价基数须为 1 ~ 10,000,000 之间的正整数' };
  }
  const val = Number(trimmed);
  if (!Number.isSafeInteger(val) || val < 1 || val > 10_000_000) {
    return { ok: false, error: '计价基数须为 1 ~ 10,000,000 之间的正整数' };
  }
  return { ok: true, basis: val };
}

/** 格式化大基数单价人话预览（如「按每 150,000 次 ¥10.00 计价，折合每次约 ¥0.000067」） */
export function formatUnitBasisCostPreview(
  yuanRaw: string,
  basisRaw: string,
  unitName: string,
): string | null {
  const parsedBasis = parsePriceBasisUnits(basisRaw);
  if (!parsedBasis.ok || parsedBasis.basis <= 1) return null;
  const yuan = Number(yuanRaw.trim());
  if (!Number.isFinite(yuan) || yuan < 0 || yuanRaw.trim() === '') return null;
  const unit = unitName.trim() || '次';
  const perUnit = yuan / parsedBasis.basis;
  const perUnitText = perUnit === 0 ? '0' : Number(perUnit.toFixed(6)).toString();
  return `按每 ${parsedBasis.basis.toLocaleString()} ${unit} ¥${yuanRaw.trim()} 计价，折合每${unit}约 ¥${perUnitText}`;
}
