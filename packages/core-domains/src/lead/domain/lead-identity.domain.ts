import { createCipheriv, createDecipheriv, createHmac, createHash, randomBytes } from 'node:crypto';
import type { TenantId } from '@lingshu/shared';

const DEV_FALLBACK_SEED = 'lingshu-lead-pii-dev-only-key-v1';

/** 解析手机号加密与哈希主密钥（32 字节）：优先 LEAD_PII_ENCRYPTION_KEY，次选 CREDENTIAL_ENCRYPTION_KEY */
export function resolveLeadPiiKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw = env.LEAD_PII_ENCRYPTION_KEY?.trim() || env.CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (!raw) {
    if (env.NODE_ENV === 'production') {
      throw new Error('生产环境必须配置 LEAD_PII_ENCRYPTION_KEY 或 CREDENTIAL_ENCRYPTION_KEY');
    }
    return createHash('sha256').update(DEV_FALLBACK_SEED).digest();
  }
  return createHash('sha256').update(raw).digest();
}

/** 归一化中国大陆及常见手机号：去除空格、短横线、括号及 +86/86 前缀 */
export function normalizeLeadPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (cleaned.startsWith('+86')) cleaned = cleaned.slice(3);
  else if (cleaned.startsWith('0086')) cleaned = cleaned.slice(4);
  else if (cleaned.length === 13 && cleaned.startsWith('86')) cleaned = cleaned.slice(2);
  if (!/^\d{7,15}$/.test(cleaned)) return null;
  return cleaned;
}

/** 脱敏展示手机号（保留前 3 后 4，短号码保留前 2 后 2） */
export function maskLeadPhone(normalizedPhone: string): string {
  if (normalizedPhone.length >= 11) {
    return `${normalizedPhone.slice(0, 3)}****${normalizedPhone.slice(-4)}`;
  }
  if (normalizedPhone.length >= 5) {
    return `${normalizedPhone.slice(0, 2)}***${normalizedPhone.slice(-2)}`;
  }
  return '***';
}

/** 租户加盐 HMAC-SHA256 检索哈希（支持精确查重与搜索，防跨租户彩虹表关联） */
export function hashLeadPhone(tenantId: TenantId, normalizedPhone: string, key: Buffer): string {
  return createHmac('sha256', key).update(`${tenantId}:${normalizedPhone}`).digest('hex');
}

/** AES-256-GCM 加密手机号（格式 v1:<ivHex>:<tagHex>:<ctHex>） */
export function encryptLeadPhone(normalizedPhone: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(normalizedPhone, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${ct.toString('hex')}`;
}

/** AES-256-GCM 解密手机号 */
export function decryptLeadPhone(ciphertext: string, key: Buffer): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('无效的线索手机号密文格式');
  }
  const iv = Buffer.from(parts[1]!, 'hex');
  const tag = Buffer.from(parts[2]!, 'hex');
  const ct = Buffer.from(parts[3]!, 'hex');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/** 计算用于 Redis 身份去重锁的稳定键（仅对具有唯一身份标识的线索返回非空） */
export function buildLeadDedupLockKey(input: {
  readonly phoneHash?: string | null;
  readonly wecomExternalUserId?: string | null;
  readonly externalPlatform?: string | null;
  readonly externalAccountId?: string | null;
}): string | null {
  if (input.phoneHash) return `phone:${input.phoneHash}`;
  if (input.wecomExternalUserId?.trim()) return `wecom:${input.wecomExternalUserId.trim()}`;
  if (input.externalPlatform?.trim() && input.externalAccountId?.trim()) {
    return `ext:${input.externalPlatform.trim().toUpperCase()}:${input.externalAccountId.trim()}`;
  }
  return null;
}
