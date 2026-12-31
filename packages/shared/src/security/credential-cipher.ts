import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { AppError } from '../errors.js';

const CIPHER_PREFIX_V1 = 'v1';
const CIPHER_PREFIX_V2 = 'v2';
const IV_BYTES = 12;

export interface CredentialKeyRing {
  readonly activeVersion: string;
  readonly keys: Readonly<Record<string, string>>;
}

function deriveKey32(secret: string): Buffer {
  if (!secret || secret.length < 16) {
    throw AppError.of({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 500,
      message: '连接器凭证加密主密钥长度不足（至少 16 字符）',
    });
  }
  return createHash('sha256').update(secret, 'utf8').digest();
}

/**
 * 解析主密钥环环境变量（BR-04）：
 * 生产环境缺失必须 Fail-Fast；开发/测试环境允许回退 MODEL_CREDENTIAL_SECRET。
 * 严禁从 @lingshu/shared 主入口导出，仅允许经 @lingshu/shared/credential-cipher 在 Node 服务端引入。
 */
export function resolveCredentialKeyRing(env: NodeJS.ProcessEnv = process.env): CredentialKeyRing {
  const rawRing = env.CAPABILITY_CREDENTIAL_KEY_RING?.trim();
  if (rawRing) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawRing) as Record<string, unknown>;
    } catch {
      throw AppError.of({
        code: 'SYS_INTERNAL_ERROR',
        httpStatus: 500,
        message: 'CAPABILITY_CREDENTIAL_KEY_RING 必须为合法 JSON 对象',
      });
    }
    const keys: Record<string, string> = {};
    for (const [ver, secret] of Object.entries(parsed)) {
      if (typeof secret === 'string' && secret.length >= 16) {
        keys[ver] = secret;
      }
    }
    const versions = Object.keys(keys);
    if (versions.length === 0) {
      throw AppError.of({
        code: 'SYS_INTERNAL_ERROR',
        httpStatus: 500,
        message: 'CAPABILITY_CREDENTIAL_KEY_RING 缺少有效主密钥条目',
      });
    }
    const activeVersion = env.CAPABILITY_CREDENTIAL_ACTIVE_KEY_VERSION?.trim() || versions[0]!;
    if (!keys[activeVersion]) {
      throw AppError.of({
        code: 'SYS_INTERNAL_ERROR',
        httpStatus: 500,
        message: `CAPABILITY_CREDENTIAL_ACTIVE_KEY_VERSION (${activeVersion}) 不存在于密钥环中`,
      });
    }
    return { activeVersion, keys };
  }

  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  if (nodeEnv && nodeEnv !== 'development' && nodeEnv !== 'test') {
    throw AppError.of({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 500,
      message: `${env.NODE_ENV} 环境必须显式配置 CAPABILITY_CREDENTIAL_KEY_RING`,
    });
  }

  const fallback = env.MODEL_CREDENTIAL_SECRET?.trim() || 'dev-capability-hub-local-secret-key-32';
  return { activeVersion: 'k1', keys: { k1: fallback } };
}

/**
 * AES-256-GCM 密钥环信封加密：
 * - 未传 aad 时输出 v1:{keyVersion}:{iv}:{tag}:{ciphertext}
 * - 传入 aad 时绑定上下文防跨租户/跨连接器密文替换，输出 v2:{keyVersion}:{iv}:{tag}:{ciphertext}
 */
export function encryptCredentialPayload(
  payload: Record<string, unknown>,
  keyRing: CredentialKeyRing,
  aad?: string,
): { readonly encryptedPayload: string; readonly keyVersion: string } {
  const version = keyRing.activeVersion;
  const secret = keyRing.keys[version];
  if (!secret) {
    throw AppError.of({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 500,
      message: `未找到加密主密钥版本：${version}`,
    });
  }
  const key = deriveKey32(secret);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const prefix = aad ? CIPHER_PREFIX_V2 : CIPHER_PREFIX_V1;
  if (aad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const plain = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    keyVersion: version,
    encryptedPayload: `${prefix}:${version}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`,
  };
}

/** AES-256-GCM 密钥环解密（自动按密文头部版本兼容 v1 旧密文与 v2 AAD 绑定密文） */
export function decryptCredentialPayload<T = Record<string, unknown>>(
  cipherText: string,
  keyRing: CredentialKeyRing,
  aad?: string,
): T {
  const parts = cipherText.split(':');
  const prefix = parts[0];
  if (parts.length !== 5 || (prefix !== CIPHER_PREFIX_V1 && prefix !== CIPHER_PREFIX_V2)) {
    throw AppError.of({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 500,
      message: '连接器凭证密文格式损坏',
    });
  }
  if (prefix === CIPHER_PREFIX_V2 && !aad) {
    throw AppError.of({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 500,
      message: 'v2 凭证密文解密缺少必需的上下文 AAD 绑定参数',
    });
  }
  const version = parts[1]!;
  const secret = keyRing.keys[version];
  if (!secret) {
    throw AppError.of({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 500,
      message: `密文对应的加密主密钥版本已缺失：${version}`,
    });
  }
  const key = deriveKey32(secret);
  const iv = Buffer.from(parts[2]!, 'base64');
  const tag = Buffer.from(parts[3]!, 'base64');
  const encrypted = Buffer.from(parts[4]!, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  if (prefix === CIPHER_PREFIX_V2 && aad) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  return JSON.parse(plain) as T;
}

/** 构造脱敏展示掩码，永不暴露明文凭证 */
export function maskSecretValue(rawSecret: string): string {
  const trimmed = rawSecret.trim();
  if (trimmed.length <= 8) return '****';
  const prefixLen = trimmed.includes('-') ? Math.min(4, trimmed.indexOf('-') + 1) : 3;
  return `${trimmed.slice(0, prefixLen)}****${trimmed.slice(-4)}`;
}
