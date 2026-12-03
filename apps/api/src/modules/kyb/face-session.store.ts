import type { RedisHandle } from '@lingshu/redis';
import { RedisKeys, type TenantId } from '@lingshu/shared';

export type FaceSessionPollStatus = 'PENDING' | 'PASSED' | 'FAILED';

export interface FaceSessionRecord {
  readonly faceSessionId: string;
  readonly tenantId: TenantId;
  readonly legalPersonName: string;
  readonly legalPersonIdHash: string;
  readonly providerCode: string;
  readonly status: FaceSessionPollStatus;
  readonly failureReason?: string;
  readonly lastPolledAt: string | null;
  readonly expiresAt: string;
  readonly consumedAt: string | null;
}

/** 人脸核身会话防重放与 PC 扫码轮询缓存（唯一真实 Redis 7 实现，严禁新增 in-memory 假实现） */
export interface FaceSessionStore {
  save(record: FaceSessionRecord, ttlSeconds: number): Promise<void>;
  get(tenantId: TenantId, faceSessionId: string): Promise<FaceSessionRecord | null>;
  updatePollState(
    tenantId: TenantId,
    faceSessionId: string,
    patch: { status: FaceSessionPollStatus; failureReason?: string; lastPolledAt: Date },
  ): Promise<void>;
  markConsumed(tenantId: TenantId, faceSessionId: string, consumedAt: Date): Promise<void>;
}

export function createRedisFaceSessionStore(redis: RedisHandle['client']): FaceSessionStore {
  return {
    async save(record, ttlSeconds) {
      const key = RedisKeys.kybFaceSession(record.tenantId, record.faceSessionId);
      const ttl = Math.max(60, Math.ceil(ttlSeconds));
      await redis.set(key, JSON.stringify(record), 'EX', ttl);
    },

    async get(tenantId, faceSessionId) {
      const key = RedisKeys.kybFaceSession(tenantId, faceSessionId);
      const raw = await redis.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as FaceSessionRecord;
    },

    async updatePollState(tenantId, faceSessionId, patch) {
      const key = RedisKeys.kybFaceSession(tenantId, faceSessionId);
      const [raw, ttl] = await Promise.all([redis.get(key), redis.ttl(key)]);
      if (!raw) return;
      const current = JSON.parse(raw) as FaceSessionRecord;
      const updated: FaceSessionRecord = {
        ...current,
        status: patch.status,
        failureReason: patch.failureReason,
        lastPolledAt: patch.lastPolledAt.toISOString(),
      };
      await redis.set(key, JSON.stringify(updated), 'EX', ttl > 0 ? ttl : 300);
    },

    async markConsumed(tenantId, faceSessionId, consumedAt) {
      const key = RedisKeys.kybFaceSession(tenantId, faceSessionId);
      const [raw, ttl] = await Promise.all([redis.get(key), redis.ttl(key)]);
      if (!raw) return;
      const current = JSON.parse(raw) as FaceSessionRecord;
      const updated: FaceSessionRecord = {
        ...current,
        consumedAt: consumedAt.toISOString(),
      };
      await redis.set(key, JSON.stringify(updated), 'EX', ttl > 0 ? ttl : 300);
    },
  };
}
