import { createHash } from 'node:crypto';
import type { CommentPlatform } from '@lingshu/shared';
import { normalizeNickname } from './nickname-match.js';

/** 规范化评论正文（去首尾空白、折叠连续空白、小写化）用于无 commentId 时的去重指纹计算 */
export function normalizeCommentText(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

/**
 * 计算公域评论幂等去重指纹（SHA-256 截断 32 位 hex，BR-06）：
 * - 优先使用平台原生 externalCommentId；
 * - 缺失时降级为 platform + workId + (externalAccountId || authorNicknameNorm) + normalizedText。
 */
export function buildCommentDedupFingerprint(input: {
  readonly platform: CommentPlatform;
  readonly externalCommentId?: string | null;
  readonly workId: string;
  readonly externalAccountId?: string | null;
  readonly authorNickname: string;
  readonly commentText: string;
}): string {
  const extCid = input.externalCommentId?.trim();
  const rawKey = extCid
    ? `${input.platform}:cid:${extCid}`
    : `${input.platform}:w:${input.workId.trim()}:u:${
        input.externalAccountId?.trim() || normalizeNickname(input.authorNickname)
      }:t:${normalizeCommentText(input.commentText)}`;
  return createHash('sha256').update(rawKey).digest('hex').slice(0, 32);
}
