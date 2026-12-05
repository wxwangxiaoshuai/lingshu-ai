/**
 * 金额微元（micros）与基点（bps）零浮点纯函数转换工具（前后端共用 SSOT）
 *
 * 约定：
 * - 1 元 = 1,000,000 微元（MICROS_PER_YUAN），1 分 = 10,000 微元（MICROS_PER_FEN）
 * - 100% / 1.0x = 10,000 bps（BPS_BASE），50% = 5,000 bps，2.5x = 25,000 bps
 * - 全程仅用字符串拆分与 BigInt/安全整数运算，彻底杜绝 parseFloat * 1e6 引发的浮点精度漂移
 */

export const MICROS_PER_YUAN = 1_000_000;
export const MICROS_PER_FEN = 10_000;
export const BPS_BASE = 10_000;

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
/** 仅允许无逗号纯数字，或整数部分严格按三位分组的千分位数字，禁止小数部分出现逗号 */
const STRICT_DECIMAL_PATTERN = /^([+-])?(?:(\d{1,3}(?:,\d{3})+)|(\d+))(?:\.(\d*))?$/;

export interface ParseDecimalToScaledOptions {
  /** 是否允许负数，默认 false */
  readonly allowNegative?: boolean;
}

export interface MicrosToYuanOptions {
  /** 最小保留小数位（默认 2，例如 9_900_000 -> "9.90"） */
  readonly minDecimals?: number;
  /** 最大保留小数位（0~6，默认 6；超出部分向零截断，推荐保持 6 不丢微元精度） */
  readonly maxDecimals?: number;
  /** 是否裁剪超过 minDecimals 的尾部无意义 0（默认 true，例如 15_000 -> "0.015"，299_000_000 -> "299.00"） */
  readonly trimTrailingZeros?: boolean;
  /** 可选货币前缀（如 "¥"），默认空字符串 */
  readonly currencySymbol?: string;
  /** 是否添加千分位逗号（如 "1,699.00"），默认 false */
  readonly useGrouping?: boolean;
}

/** 将十进制字符串按指定小数位数（scaleDecimals）精确转为安全整数；不合法返回 null */
function parseDecimalStringToScaledInt(
  raw: string,
  scaleDecimals: number,
  options: ParseDecimalToScaledOptions = {},
): number | null {
  const cleaned = raw.trim();
  const match = STRICT_DECIMAL_PATTERN.exec(cleaned);
  if (!match) return null;

  const sign = match[1] === '-' ? -1n : 1n;
  if (sign < 0n && !options.allowNegative) return null;

  const intPart = (match[2] ?? match[3]!).replace(/,/g, '');
  const fracPart = match[4] ?? '';
  if (fracPart.length > scaleDecimals) return null;

  const paddedFrac = fracPart.padEnd(scaleDecimals, '0');
  const scaleFactor = 10n ** BigInt(scaleDecimals);
  const absVal = BigInt(intPart) * scaleFactor + (paddedFrac.length > 0 ? BigInt(paddedFrac) : 0n);
  if (absVal > MAX_SAFE_BIGINT) return null;

  const signed = absVal === 0n ? 0n : sign * absVal;
  return Number(signed);
}

/** 为纯数字整数字符串添加千分位逗号 */
function formatIntegerWithGrouping(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 按指定小数位将整数格式化为十进制字符串（零浮点） */
function formatScaledIntToDecimalString(
  scaledValue: number,
  scaleDecimals: number,
  options: {
    readonly minDecimals: number;
    readonly maxDecimals: number;
    readonly trimTrailingZeros: boolean;
    readonly useGrouping?: boolean;
  },
): string {
  if (!Number.isSafeInteger(scaledValue)) {
    throw new RangeError(`数值必须是安全整数，收到: ${String(scaledValue)}`);
  }
  const minDec = Math.max(0, Math.min(scaleDecimals, Math.trunc(options.minDecimals)));
  const maxDec = Math.max(minDec, Math.min(scaleDecimals, Math.trunc(options.maxDecimals)));

  const negative = scaledValue < 0;
  const absBig = BigInt(scaledValue) < 0n ? -BigInt(scaledValue) : BigInt(scaledValue);
  const scaleFactor = 10n ** BigInt(scaleDecimals);
  const intDigits = (absBig / scaleFactor).toString();
  const fracFull = (absBig % scaleFactor).toString().padStart(scaleDecimals, '0');

  let frac = fracFull.slice(0, maxDec);
  if (options.trimTrailingZeros) {
    while (frac.length > minDec && frac.endsWith('0')) {
      frac = frac.slice(0, -1);
    }
  }

  // 截断后整数与小数均为 0 时（如 micros=-5, maxDecimals=2）不输出 "-0.00"
  const isEffectiveZero = intDigits === '0' && /^0*$/.test(frac);
  const formattedInt = options.useGrouping ? formatIntegerWithGrouping(intDigits) : intDigits;
  const signPrefix = negative && !isEffectiveZero ? '-' : '';
  return frac.length > 0 ? `${signPrefix}${formattedInt}.${frac}` : `${signPrefix}${formattedInt}`;
}

/** 剥离人民币符号，支持 "¥9.90"、"-¥9.90"、"¥-9.90" 往返解析 */
function stripYuanCurrencySymbol(raw: string): string {
  const trimmed = raw.trim();
  const negCurrency = /^([+-])\s*[¥￥]\s*(.+)$/.exec(trimmed);
  if (negCurrency) return `${negCurrency[1]}${negCurrency[2]}`;
  return trimmed.replace(/^[¥￥]\s*/, '');
}

/**
 * 容错版：将人民币“元”字符串精确解析为微元整数（1 元 = 1,000,000 微元）
 * 支持可选 `¥`/`￥`（含 `-¥9.90`）与标准三位千分位逗号，最多 6 位小数；非法或溢出返回 null
 */
export function parseYuanStringToMicros(
  input: string,
  options?: ParseDecimalToScaledOptions,
): number | null {
  return parseDecimalStringToScaledInt(stripYuanCurrencySymbol(input), 6, options);
}

/**
 * 严格版：将人民币“元”字符串精确解析为微元整数；非法时抛出 RangeError
 * 适用于表单提交转换、管理端定价配置与后端参数解析
 */
export function yuanStringToMicros(input: string, options?: ParseDecimalToScaledOptions): number {
  const result = parseYuanStringToMicros(input, options);
  if (result === null) {
    throw new RangeError(`金额格式无效（最多支持 6 位小数）: "${input}"`);
  }
  return result;
}

/**
 * 将整数微元精确格式化为人民币“元”字符串（零浮点）
 * 示例：
 * - `microsToYuanString(9_900_000)` -> `"9.90"`
 * - `microsToYuanString(15_000)` -> `"0.015"`
 * - `microsToYuanString(299_000_000, { currencySymbol: '¥' })` -> `"¥299.00"`
 * - `microsToYuanString(1_699_000_000, { useGrouping: true })` -> `"1,699.00"`
 */
export function microsToYuanString(micros: number, options: MicrosToYuanOptions = {}): string {
  const minDecimals = options.minDecimals ?? 2;
  const maxDecimals = options.maxDecimals ?? 6;
  const trimTrailingZeros = options.trimTrailingZeros ?? true;
  const symbol = options.currencySymbol ?? '';

  const formatted = formatScaledIntToDecimalString(micros, 6, {
    minDecimals,
    maxDecimals,
    trimTrailingZeros,
    useGrouping: options.useGrouping,
  });
  if (!symbol) return formatted;
  return formatted.startsWith('-') ? `-${symbol}${formatted.slice(1)}` : `${symbol}${formatted}`;
}

/** 将基点（bps，10000 = 100%）格式化为百分比字符串（如 5000 -> "50%"，8550 -> "85.5%"） */
export function bpsToPercentString(bps: number, maxDecimals = 2): string {
  const num = formatScaledIntToDecimalString(bps, 2, {
    minDecimals: 0,
    maxDecimals: Math.max(0, Math.min(2, maxDecimals)),
    trimTrailingZeros: true,
  });
  return `${num}%`;
}

/** 将百分比字符串（如 "50" 或 "85.5%"）精确解析为基点整数（最多 2 位小数）；非法抛 RangeError */
export function percentStringToBps(input: string, options?: ParseDecimalToScaledOptions): number {
  const normalized = input.trim().replace(/%$/, '');
  const result = parseDecimalStringToScaledInt(normalized, 2, options);
  if (result === null) {
    throw new RangeError(`百分比格式无效（最多支持 2 位小数）: "${input}"`);
  }
  return result;
}

/** 将基点（bps，10000 = 1.0x）格式化为倍率字符串（如 25000 -> "2.5x"，10000 -> "1x"） */
export function bpsToMultiplierString(bps: number, maxDecimals = 4): string {
  const num = formatScaledIntToDecimalString(bps, 4, {
    minDecimals: 0,
    maxDecimals: Math.max(0, Math.min(4, maxDecimals)),
    trimTrailingZeros: true,
  });
  return `${num}x`;
}

/** 将倍率字符串（如 "2.5" 或 "2.5x"）精确解析为基点整数（最多 4 位小数）；非法抛 RangeError */
export function multiplierStringToBps(input: string, options?: ParseDecimalToScaledOptions): number {
  const normalized = input.trim().replace(/[xX×]$/, '');
  const result = parseDecimalStringToScaledInt(normalized, 4, options);
  if (result === null) {
    throw new RangeError(`倍率格式无效（最多支持 4 位小数）: "${input}"`);
  }
  return result;
}
