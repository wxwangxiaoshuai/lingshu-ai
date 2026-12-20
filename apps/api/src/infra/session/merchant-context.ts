import { createHash } from 'node:crypto';

/** 高熵随机会话的公开关联值，不返回 Cookie 本身。 */
export function merchantContext(sid: string): string {
  return createHash('sha256').update(sid).digest('base64url');
}
