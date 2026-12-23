import { asc, eq, inArray, isNull } from 'drizzle-orm';
import {
  IdFactory,
  type TenantId,
  type WecomMessageId,
  type WecomSessionId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import { wecomMessages, type WecomMessageRow } from '../schema/wecom.js';

/** 私域消息流水仓储（wecom_msg_id 强幂等去重 + 未回复部分索引拉取） */
export const wecomMessageRepository = {
  /** 幂等插入消息（若 wecom_msg_id 在同租户下已存在则静默忽略返回 null） */
  async insertIdempotent(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly sessionId: WecomSessionId;
      readonly wecomMsgId?: string | null;
      readonly origin: number;
      readonly direction: 'INBOUND' | 'OUTBOUND' | 'SYSTEM';
      readonly msgType: string;
      readonly contentText: string;
      readonly mediaMetaJson?: Record<string, unknown> | null;
      readonly aiCitationsJson?: Array<{ kind: 'KB' | 'ASSET'; id: string; title: string }> | null;
      readonly syncBadgesJson?: string[] | null;
      readonly sentAt: Date;
    },
  ): Promise<WecomMessageRow | null> {
    const rows = await tx
      .insert(wecomMessages)
      .values({
        id: IdFactory.wecomMessage(),
        tenantId,
        sessionId: input.sessionId,
        wecomMsgId: input.wecomMsgId ?? null,
        origin: input.origin,
        direction: input.direction,
        msgType: input.msgType,
        contentText: input.contentText,
        mediaMetaJson: input.mediaMetaJson ?? null,
        aiCitationsJson: input.aiCitationsJson ?? null,
        syncBadgesJson: input.syncBadgesJson ?? null,
        sentAt: input.sentAt,
      })
      .onConflictDoNothing()
      .returning();
    return rows[0] ?? null;
  },

  /** 按会话时间升序拉取消息流（托管台中栏展示与 LLM 历史上下文） */
  async listBySession(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: WecomSessionId,
    limit = 50,
  ): Promise<WecomMessageRow[]> {
    return tx
      .select()
      .from(wecomMessages)
      .where(tenantWhere(wecomMessages, tenantId, eq(wecomMessages.sessionId, sessionId)))
      .orderBy(asc(wecomMessages.sentAt))
      .limit(limit);
  },

  /** 走未回复客户消息部分索引，单批最多拉取 10 条（防抖合并） */
  async listUnrepliedCustomerMessages(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: WecomSessionId,
    limit = 10,
  ): Promise<WecomMessageRow[]> {
    return tx
      .select()
      .from(wecomMessages)
      .where(
        tenantWhere(
          wecomMessages,
          tenantId,
          eq(wecomMessages.sessionId, sessionId),
          eq(wecomMessages.origin, 3),
          isNull(wecomMessages.repliedByDebounceSeq),
        ),
      )
      .orderBy(asc(wecomMessages.sentAt))
      .limit(limit);
  },

  /** 主文本发出后立即原子标记本批客户消息已由该 debounceSeq 回复 */
  async markRepliedByDebounceSeq(
    tx: TenantTx,
    tenantId: TenantId,
    messageIds: readonly WecomMessageId[],
    debounceSeq: number,
  ): Promise<void> {
    if (messageIds.length === 0) return;
    await tx
      .update(wecomMessages)
      .set({ repliedByDebounceSeq: debounceSeq })
      .where(
        tenantWhere(
          wecomMessages,
          tenantId,
          inArray(wecomMessages.id, [...messageIds]),
          isNull(wecomMessages.repliedByDebounceSeq),
        ),
      );
  },
};
