import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keyLen: 64 } as const;

/** 密码强度规则（BR-03）：8~32 位，且同时包含英文字母和数字 */
export function isStrongPassword(plain: string): boolean {
  if (plain.length < 8 || plain.length > 32) return false;
  return /[A-Za-z]/.test(plain) && /\d/.test(plain);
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
