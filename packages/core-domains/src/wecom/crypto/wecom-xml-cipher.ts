import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError } from '@lingshu/shared';

/**
 * 企业微信官方回调加解密与签名校验（WXBizMsgCrypt 标准实现，零外部依赖）
 * - 签名算法：SHA1(sort([token, timestamp, nonce, encrypt]).join(''))
 * - 加密算法：AES-256-CBC（无原生 padding，采用 32 字节块 PKCS#7 填充），IV 为 AESKey 前 16 字节
 * - 明文结构：16 字节随机串 + 4 字节网络字节序长度 + 明文消息 + corpId（严格校验防串租）
 */

function computeSignature(token: string, timestamp: string, nonce: string, encrypted: string): string {
  const sorted = [token, timestamp, nonce, encrypted].sort().join('');
  return createHash('sha1').update(sorted, 'utf8').digest('hex');
}

export function verifyWecomSignature(input: {
  readonly token: string;
  readonly timestamp: string;
  readonly nonce: string;
  readonly encrypted: string;
  readonly msgSignature: string;
}): boolean {
  const expected = computeSignature(input.token, input.timestamp, input.nonce, input.encrypted);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(input.msgSignature.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function decodeAesKey(encodingAesKey: string): { readonly key: Buffer; readonly iv: Buffer } {
  const key = Buffer.from(`${encodingAesKey}=`, 'base64');
  if (key.length !== 32) {
    throw AppError.of({
      code: 'WECOM_WEBHOOK_SIGNATURE_INVALID',
      httpStatus: 403,
      message: '企微 EncodingAESKey 格式非法',
    });
  }
  return { key, iv: key.subarray(0, 16) };
}

function pkcs7Pad(buf: Buffer, blockSize = 32): Buffer {
  const padLen = blockSize - (buf.length % blockSize);
  const pad = Buffer.alloc(padLen, padLen);
  return Buffer.concat([buf, pad]);
}

function pkcs7Unpad(buf: Buffer, blockSize = 32): Buffer {
  if (buf.length === 0) {
    throw AppError.of({
      code: 'WECOM_WEBHOOK_SIGNATURE_INVALID',
      httpStatus: 403,
      message: '企微解密内容为空',
    });
  }
  const padLen = buf[buf.length - 1]!;
  if (padLen < 1 || padLen > blockSize || padLen > buf.length) {
    throw AppError.of({
      code: 'WECOM_WEBHOOK_SIGNATURE_INVALID',
      httpStatus: 403,
      message: '企微解密 PKCS#7 填充非法',
    });
  }
  return buf.subarray(0, buf.length - padLen);
}

export function encryptWecomMessage(input: {
  readonly encodingAesKey: string;
  readonly corpId: string;
  readonly plaintext: string;
}): string {
  const { key, iv } = decodeAesKey(input.encodingAesKey);
  const random16 = randomBytes(16);
  const msgBuf = Buffer.from(input.plaintext, 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(msgBuf.length, 0);
  const corpBuf = Buffer.from(input.corpId, 'utf8');
  const padded = pkcs7Pad(Buffer.concat([random16, lenBuf, msgBuf, corpBuf]), 32);

  const cipher = createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');
}

export function decryptWecomMessage(input: {
  readonly encodingAesKey: string;
  readonly expectedCorpId: string;
  readonly encrypted: string;
}): string {
  const { key, iv } = decodeAesKey(input.encodingAesKey);
  let raw: Buffer;
  try {
    const decipher = createDecipheriv('aes-256-cbc', key, iv);
    decipher.setAutoPadding(false);
    raw = Buffer.concat([
      decipher.update(Buffer.from(input.encrypted, 'base64')),
      decipher.final(),
    ]);
  } catch {
    throw AppError.of({
      code: 'WECOM_WEBHOOK_SIGNATURE_INVALID',
      httpStatus: 403,
      message: '企微回调密文解密失败',
    });
  }
  const unpadded = pkcs7Unpad(raw, 32);
  if (unpadded.length < 20) {
    throw AppError.of({
      code: 'WECOM_WEBHOOK_SIGNATURE_INVALID',
      httpStatus: 403,
      message: '企微解密明文长度异常',
    });
  }
  const msgLen = unpadded.readUInt32BE(16);
  const msgEnd = 20 + msgLen;
  if (msgEnd > unpadded.length) {
    throw AppError.of({
      code: 'WECOM_WEBHOOK_SIGNATURE_INVALID',
      httpStatus: 403,
      message: '企微解密消息长度越界',
    });
  }
  const msg = unpadded.subarray(20, msgEnd).toString('utf8');
  const corpId = unpadded.subarray(msgEnd).toString('utf8');
  if (corpId !== input.expectedCorpId) {
    throw AppError.of({
      code: 'WECOM_WEBHOOK_SIGNATURE_INVALID',
      httpStatus: 403,
      message: '企微解密 CorpID 不匹配，已拦截跨企业请求',
    });
  }
  return msg;
}

/** 构造企微回调签名（便于集成测试模拟企微官方推送） */
export function signWecomCallback(input: {
  readonly token: string;
  readonly timestamp: string;
  readonly nonce: string;
  readonly encrypted: string;
}): string {
  return computeSignature(input.token, input.timestamp, input.nonce, input.encrypted);
}

/** 提取企微扁平 XML 回调载荷字段（兼容 CDATA 与纯文本节点） */
export function extractXmlTag(xml: string, tagName: string): string | null {
  const cdataRe = new RegExp(`<${tagName}>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>\\s*</${tagName}>`, 'i');
  const cdataMatch = cdataRe.exec(xml);
  if (cdataMatch) return cdataMatch[1] ?? null;

  const plainRe = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, 'i');
  const plainMatch = plainRe.exec(xml);
  return plainMatch ? (plainMatch[1]?.trim() ?? null) : null;
}
