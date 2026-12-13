import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { AppError } from '@lingshu/shared';

const CIPHER_PREFIX = 'v1';
const IV_BYTES = 12;

function deriveKey32(secret: string): Buffer {
  if (!secret || secret.length < 16) {
    throw AppError.of({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 500,
      message: '模型凭证加密主密钥未正确配置',
    });
  }
  return createHash('sha256').update(secret, 'utf8').digest();
}

/**
 * NFR-03：使用 Node 原生 AES-256-GCM 加密上游渠道 API Key（格式 v1:<iv>:<tag>:<ciphertext>）
 */
export function encryptApiKey(plainKey: string, secret: string): string {
  const key = deriveKey32(secret);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainKey, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/** 解密上游渠道 API Key 密文 */
export function decryptApiKey(cipherText: string, secret: string): string {
  const parts = cipherText.split(':');
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) {
    throw AppError.of({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 500,
      message: '模型渠道凭证密文格式损坏',
    });
  }
  const key = deriveKey32(secret);
  const iv = Buffer.from(parts[1]!, 'base64');
  const tag = Buffer.from(parts[2]!, 'base64');
  const encrypted = Buffer.from(parts[3]!, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

/** 构造脱敏后的 API Key / AK 掩码（如 sk-****7a9f 或 AK:LTAI****7a9f），永不返回明文或 SK */
export function maskApiKey(plainKey: string): string {
  const trimmed = plainKey.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { accessKeyId?: unknown };
      if (typeof parsed.accessKeyId === 'string' && parsed.accessKeyId.trim().length > 0) {
        const ak = parsed.accessKeyId.trim();
        return ak.length <= 8 ? 'AK:****' : `AK:${ak.slice(0, 4)}****${ak.slice(-4)}`;
      }
    } catch {
      // 凭证 JSON 的尾部可能含有 Secret，统一遮蔽。
    }
    return '****';
  }
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0 && /^[A-Za-z0-9]+$/.test(trimmed.slice(0, colonIdx))) {
    const ak = trimmed.slice(0, colonIdx);
    return ak.length <= 8 ? 'AK:****' : `AK:${ak.slice(0, 4)}****${ak.slice(-4)}`;
  }
  if (trimmed.length <= 8) return '****';
  const prefix = trimmed.slice(0, Math.min(4, trimmed.indexOf('-') > 0 ? trimmed.indexOf('-') + 1 : 3));
  const suffix = trimmed.slice(-4);
  return `${prefix}****${suffix}`;
}
