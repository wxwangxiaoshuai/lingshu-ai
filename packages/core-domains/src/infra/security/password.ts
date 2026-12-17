import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keyLen: 64 } as const;

const UPPER_NO_AMBIGUOUS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // 去除 O, I
const LOWER_NO_AMBIGUOUS = 'abcdefghijkmnpqrstuvwxyz'; // 去除 o, l
const DIGIT_NO_AMBIGUOUS = '23456789';                 // 去除 0, 1
const ALL_NO_AMBIGUOUS = UPPER_NO_AMBIGUOUS + LOWER_NO_AMBIGUOUS + DIGIT_NO_AMBIGUOUS;

/** 密码强度规则（BR-03）：8~32 位，且同时包含英文字母和数字 */
export function isStrongPassword(plain: string): boolean {
  if (plain.length < 8 || plain.length > 32) return false;
  return /[A-Za-z]/.test(plain) && /\d/.test(plain);
}

/**
 * 系统自动生成 10 位无易混淆字符（剔除 0/O/o/1/l/I）强密码（BR-04）：
 * 必含大写字母、小写字母与数字，使用密码学安全随机数 crypto.randomInt
 */
export function generateReadableInitialPassword(length = 10): string {
  const safeLen = Math.max(8, length);
  const chars: string[] = [
    UPPER_NO_AMBIGUOUS[randomInt(0, UPPER_NO_AMBIGUOUS.length)]!,
    LOWER_NO_AMBIGUOUS[randomInt(0, LOWER_NO_AMBIGUOUS.length)]!,
    DIGIT_NO_AMBIGUOUS[randomInt(0, DIGIT_NO_AMBIGUOUS.length)]!,
  ];
  for (let i = chars.length; i < safeLen; i += 1) {
    chars.push(ALL_NO_AMBIGUOUS[randomInt(0, ALL_NO_AMBIGUOUS.length)]!);
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}

/** 基于 Node 24 内置 crypto.scrypt + 16 字节随机盐计算密码哈希（零原生编译依赖） */
export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scryptAsync(plain, salt, SCRYPT_PARAMS.keyLen)) as Buffer;
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt}$${derived.toString('hex')}`;
}

/** 恒定时间密码核验，防时序侧信道攻击 */
export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, , , , salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length === 0) return false;
  const actual = (await scryptAsync(plain, salt, expected.length)) as Buffer;
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

// 每次改密都会生成全新随机盐。仅对盐做单向摘要作为不透明版本，不向会话或审计记录写入密码及其校验值。
export function credentialVersion(stored: string): string {
  const salt = stored.split('$')[4];
  if (!salt) return createHash('sha256').update('legacy-credential:' + stored).digest('hex');
  return createHash('sha256').update('credential-version:' + salt).digest('hex');
}
