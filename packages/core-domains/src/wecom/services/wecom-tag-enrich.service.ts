import type { DistributedLockPort } from '@lingshu/redis';
import {
  wecomActionJobRepository,
  wecomConnectionRepository,
  wecomIdentityRepository,
  wecomMessageRepository,
  wecomSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  type JobQueuePort,
  type Logger,
  type TenantContext,
  type WecomActionJobId,
  type WecomSessionId,
  type WecomTagTrigger,
} from '@lingshu/shared';
import type { MeteringService } from '../../catalog-pricing/metering.service.js';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import type { LeadEnrichmentPort } from '../../lead/ports.js';
import type { WecomGatewayPort, WecomModelPort } from '../ports.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';

export interface WecomTagEnrichServiceDeps {
  readonly db: LingShuDb;
  readonly lock?: DistributedLockPort;
  readonly jobQueue?: JobQueuePort;
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly leadEnrichmentPort: LeadEnrichmentPort;
  readonly creditQueryPort: CreditQueryPort;
  readonly meteringService: Pick<MeteringService, 'estimateAndHold' | 'settleAggregatedCommit' | 'releaseHold'>;
  readonly modelPort: WecomModelPort;
  readonly logger: Logger;
}

interface PersistedEnrichSnapshot {
  readonly settled: true;
  readonly intentLevel?: 'A' | 'B' | 'C';
  readonly intentTag?: string | null;
  readonly summaryNote?: string;
  readonly matchedTagIds: readonly string[];
}

/** 固定规则优先 + AI 补充 + 互斥组只追加不删改的纯函数计算（v1.4 §2.3.7） */
export function computeWecomTagAdditions(input: {
  readonly fixedTagIds: readonly string[];
  readonly aiTagIds: readonly string[];
  readonly existingTagIds: ReadonlySet<string>;
  readonly isExclusiveGroup: boolean;
}): { readonly status: 'READY' | 'CONFLICT'; readonly addTagIds: readonly string[] } {
  const candidates = [
    ...new Set(
      input.isExclusiveGroup && input.fixedTagIds.length > 0
        ? input.fixedTagIds
        : [...input.fixedTagIds, ...input.aiTagIds],
    ),
  ];
  if (input.isExclusiveGroup) {
    const union = new Set([...input.existingTagIds, ...candidates]);
    if (union.size > 1) return { status: 'CONFLICT', addTagIds: [] };
  }
  return {
    status: 'READY',
    addTagIds: candidates.filter((id) => !input.existingTagIds.has(id)),
  };
}

/**
 * 独立非透支意向抽取与企微原生标签同步服务（FR-06 / v1.4 §2.3.7 / P0-8 / R3-01 / R3-03 / R3-04）
 */
export function createWecomTagEnrichService(deps: WecomTagEnrichServiceDeps) {
  return {
    /** 消费 ENRICH 任务：最新轮次校验 -> 独立非透支预冻结 -> 抽取 -> 结算并落快照 -> 回写 944 -> 登记并入队 TAG */
    async executeEnrichJob(ctx: TenantContext, jobId: WecomActionJobId): Promise<void> {
      const now = new Date();
      const leaseToken = IdFactory.trace();

      const claimed = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomActionJobRepository.claimLeaseAtomically(tx, ctx.tenantId, {
          jobId,
          allowedStatuses: ['READY', 'PENDING'],
          nextStatus: 'INVOKING',
          leaseToken,
          leaseMs: 30_000,
          now,
        }),
      );
      if (!claimed) return;

      const sessionId = claimed.subjectId as WecomSessionId;

      // P0-8：若已有更新轮次 ENRICH 任务，跳过旧轮次避免旧结果覆盖新意向
      const hasNewer = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomActionJobRepository.hasNewerJobForSubject(tx, ctx.tenantId, {
          connectionId: claimed.connectionId,
          subjectId: claimed.subjectId,
          kind: 'ENRICH',
          afterSourceSeq: claimed.sourceSeq,
        }),
      );
      if (hasNewer) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'SKIPPED',
            expectedLeaseToken: leaseToken,
            lastErrorCode: 'SUPERSEDED_BY_NEWER_TURN',
            clearLease: true,
          }),
        );
        return;
      }

      const prep = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const session = await wecomSessionRepository.findById(tx, ctx.tenantId, sessionId);
        if (!session || !session.leadId) return null;
        const conn = await wecomConnectionRepository.findById(tx, ctx.tenantId, session.connectionId);
        if (!conn || conn.status !== 'ACTIVE') return null;
        const msgs = await wecomMessageRepository.listBySession(tx, ctx.tenantId, sessionId, 16);
        const authorizedTags =
          conn.tagPolicyJson.groupIds.length === 0
            ? []
            : await wecomConnectionRepository.listCorpTags(tx, ctx.tenantId, conn.id, {
                groupIds: conn.tagPolicyJson.groupIds,
              });
        return { session, conn, msgs, authorizedTags };
      });

      if (!prep) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'SKIPPED',
            expectedLeaseToken: leaseToken,
            clearLease: true,
          }),
        );
        return;
      }

      // P0-8：若已持久化结算后的抽取快照，直接复用快照续跑下游（不重复扣费）
      let snap: PersistedEnrichSnapshot | null = null;
      if (claimed.snapshotCipher) {
        try {
          const parsed = JSON.parse(claimed.snapshotCipher) as Partial<PersistedEnrichSnapshot>;
          if (parsed.settled) {
            snap = {
              settled: true,
              intentLevel: parsed.intentLevel,
              intentTag: parsed.intentTag,
              summaryNote: parsed.summaryNote,
              matchedTagIds: Array.isArray(parsed.matchedTagIds) ? parsed.matchedTagIds : [],
            };
          }
        } catch {
          snap = null;
        }
      }

      if (!snap) {
        // 查 PG 真源可用余额 > 0 才执行抽取（透支态跳过不占透支额）
        const summary = await deps.creditQueryPort.getAccountSummary(ctx);
        if (summary.signedNetAvailablePoints <= 0) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
              status: 'SKIPPED',
              expectedLeaseToken: leaseToken,
              lastErrorCode: 'OVERDRAFT_SKIP_ENRICH',
              clearLease: true,
            }),
          );
          return;
        }

        const bizKey = `wecom:lead-enrich:${claimed.id}`;
        let holdId: import('@lingshu/shared').HoldId;
        try {
          const hold = await deps.meteringService.estimateAndHold(ctx, {
            meterKey: 'wecom.lead_enrich',
            estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
            idempotencyKey: bizKey,
            allowOverdraft: false,
            overdraftLimitPoints: 0,
            ttlSeconds: 120,
          });
          holdId = hold.holdId;
        } catch {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
              status: 'SKIPPED',
              expectedLeaseToken: leaseToken,
              lastErrorCode: 'INSUFFICIENT_CREDITS',
              clearLease: true,
            }),
          );
          return;
        }

        let modelCallInitiated = false;
        let settled = false;
        try {
          const conversationSummary = prep.msgs
            .map((m) => `${m.origin === 3 ? '客户' : '客服'}: ${m.contentText}`)
            .join('\n')
            .slice(0, 3000);

          modelCallInitiated = true;
          const extracted = await deps.modelPort.extractLeadEnrichment(ctx, {
            conversationSummary,
            candidateTags: prep.authorizedTags.slice(0, 50).map((t) => ({
              tagId: t.wecomTagId,
              tagName: t.tagName,
              groupName: t.groupName,
            })),
            billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey: bizKey, parentHoldId: holdId },
          });

          await deps.meteringService.settleAggregatedCommit(ctx, {
            holdId,
            actualPoints: extracted.usage.points,
            costCnyMicros: extracted.usage.costCnyMicros,
            breakdown: [extracted.usage],
          });
          settled = true;

          snap = {
            settled: true,
            intentLevel: extracted.intentLevel,
            intentTag: extracted.intentTag,
            summaryNote: extracted.summaryNote,
            matchedTagIds: extracted.matchedTagIds,
          };
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
              status: 'INVOKING',
              expectedLeaseToken: leaseToken,
              snapshotCipher: JSON.stringify(snap),
            }),
          );
        } catch (err) {
          if (!modelCallInitiated) {
            await deps.meteringService
              .releaseHold(ctx, { holdId, failureReason: 'wecom_lead_enrich_pre_call_error' })
              .catch(() => undefined);
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
                status: 'FAILED',
                expectedLeaseToken: leaseToken,
                lastErrorCode: 'ENRICH_FAILED',
                clearLease: true,
              }),
            );
          } else if (!settled) {
            // 规则 09 / P0-8：模型调用结果未知时严禁盲目 releaseHold，标 UNKNOWN 交对账
            deps.logger.error(
              { traceId: ctx.traceId, tenantId: ctx.tenantId, jobId, holdId, err },
              'wecom_enrich_unknown: 模型调用或结算异常，保留 Hold 标记 UNKNOWN 等待对账',
            );
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
                status: 'UNKNOWN',
                expectedLeaseToken: leaseToken,
                lastErrorCode: 'ENRICH_MODEL_UNKNOWN',
                clearLease: true,
              }),
            );
          }
          throw err;
        }
      }

      const enrichRes = await deps.leadEnrichmentPort.enrichLeadFromAgent(ctx, {
        leadId: prep.session.leadId!,
        intentLevel: snap.intentLevel,
        intentTag: snap.intentTag,
        summaryNote: snap.summaryNote,
      });

      // 仅允许合法授权的候选标签 ID（拒绝模型自造名称/越权 ID）
      const validTagSet = new Set(prep.authorizedTags.map((t) => t.wecomTagId));
      const filteredAiTagIds = snap.matchedTagIds.filter((id) => validTagSet.has(id));
      const effectiveIntent = enrichRes.effectiveIntentLevel ?? snap.intentLevel ?? 'B';

      const readyTagJobId = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        let createdReadyId: WecomActionJobId | null = null;
        const identity = await wecomIdentityRepository.findById(
          tx,
          ctx.tenantId,
          prep.session.contactIdentityId,
        );
        if (identity) {
          const hasFriend = Boolean(identity.isFriend && identity.contactExternalUserId);
          const tagJob = await wecomActionJobRepository.createOrGet(tx, ctx.tenantId, {
            connectionId: prep.conn.id,
            storeId: prep.session.storeId,
            subjectId: identity.id,
            kind: 'TAG',
            sourceSeq: claimed.sourceSeq,
            idempotencyKey: `tag:enrich:${claimed.id}:${effectiveIntent}`,
            status: hasFriend ? 'READY' : 'WAIT_FRIEND',
            snapshotCipher: JSON.stringify({ trigger: effectiveIntent, aiTagIds: filteredAiTagIds }),
            nextRunAt: now,
          });
          if (hasFriend) {
            createdReadyId = tagJob.row.id;
          } else {
            await wecomIdentityRepository.setPendingTagSync(tx, ctx.tenantId, identity.id, true);
          }
        }
        await wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
          status: 'DONE',
          expectedLeaseToken: leaseToken,
          clearLease: true,
        });
        return createdReadyId;
      });

      // P0-8：登记 READY TAG 后主动入队，避免依赖扫表延迟
      if (readyTagJobId && deps.jobQueue) {
        await deps.jobQueue.enqueue(
          JOB_QUEUES.ASYNC_WORKLOAD,
          ASYNC_WORKLOAD_JOB_NAMES.WECOM_TAG,
          {
            traceId: ctx.traceId,
            tenantId: ctx.tenantId,
            idempotencyKey: `wecom:tag:${readyTagJobId}`,
            deliveryId: IdFactory.trace(),
            triggerSource: 'event',
            payload: { actionJobId: readyTagJobId },
          },
          { attempts: 3, backoffDelayMs: 3_000 },
        );
      }
    },

    /** 消费 TAG 任务：PG 真源余额复核 + 连接级撤权协调锁 + 本店有效成员交集过滤 + 仅追加批量 mark_tag */
    async executeTagJob(ctx: TenantContext, jobId: WecomActionJobId): Promise<void> {
      const now = new Date();
      const leaseToken = IdFactory.trace();

      const claimed = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomActionJobRepository.claimLeaseAtomically(tx, ctx.tenantId, {
          jobId,
          allowedStatuses: ['READY', 'PENDING'],
          nextStatus: 'SENDING',
          leaseToken,
          leaseMs: 20_000,
          now,
        }),
      );
      if (!claimed) return;

      // P0-8：PG 真源余额 > 0 复核（透支态跳过外写企微标签，严守 BR-09）
      const creditSummary = await deps.creditQueryPort.getAccountSummary(ctx);
      if (creditSummary.signedNetAvailablePoints <= 0) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'SKIPPED',
            expectedLeaseToken: leaseToken,
            lastErrorCode: 'OVERDRAFT_SKIP_TAG',
            clearLease: true,
          }),
        );
        return;
      }

      // P0-8：与 updateTagPolicy 共用连接级协调锁，防止撤权后在途任务写入已撤销标签
      const policyLease = deps.lock
        ? await deps.lock.acquire({
            target: {
              scope: 'tenant',
              tenantId: ctx.tenantId,
              resource: `wecom:tag-policy:${claimed.connectionId}`,
            },
            ttlMs: 15_000,
          })
        : null;
      if (deps.lock && !policyLease) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'READY',
            expectedLeaseToken: leaseToken,
            nextRunAt: new Date(Date.now() + 3_000),
            clearLease: true,
          }),
        );
        return;
      }

      try {
        const data = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
          if (!connCtx || connCtx.connection.id !== claimed.connectionId) return null;
          const identity = await wecomIdentityRepository.findById(
            tx,
            ctx.tenantId,
            claimed.subjectId as import('@lingshu/shared').WecomContactIdentityId,
          );
          if (!identity?.isFriend || !identity.contactExternalUserId) return { waitFriend: true as const };

          const policy = connCtx.connection.tagPolicyJson;
          if (policy.groupIds.length === 0) return { skip: true as const };

          const [authTags, members] = await Promise.all([
            wecomConnectionRepository.listCorpTags(tx, ctx.tenantId, connCtx.connection.id, {
              groupIds: policy.groupIds,
            }),
            wecomConnectionRepository.listMembers(tx, ctx.tenantId, connCtx.connection.id),
          ]);
          const scopeKeys = claimed.storeId ? ['TENANT', claimed.storeId] : ['TENANT'];
          const mappings = await wecomConnectionRepository.listTagMappings(
            tx,
            ctx.tenantId,
            connCtx.connection.id,
            scopeKeys,
          );
          return {
            waitFriend: false as const,
            skip: false as const,
            connCtx,
            identity,
            policy,
            authTags,
            members,
            mappings,
          };
        });

        if (!data || ('skip' in data && data.skip)) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
              status: 'SKIPPED',
              expectedLeaseToken: leaseToken,
              clearLease: true,
            }),
          );
          return;
        }

        if (data.waitFriend) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
              status: 'WAIT_FRIEND',
              expectedLeaseToken: leaseToken,
              clearLease: true,
            }),
          );
          return;
        }

        const snap = claimed.snapshotCipher
          ? (JSON.parse(claimed.snapshotCipher) as { trigger?: WecomTagTrigger; aiTagIds?: string[] })
          : { trigger: 'HANDOFF' as WecomTagTrigger, aiTagIds: [] };
        const trigger: WecomTagTrigger = snap.trigger ?? 'HANDOFF';

        // 门店显式覆盖优先，否则继承企业默认
        const hasStoreEmptyOverride =
          Boolean(claimed.storeId) &&
          data.policy.overrides.some((o) => o.storeId === claimed.storeId && o.trigger === trigger);
        const storeFixed = claimed.storeId
          ? data.mappings
              .filter((m) => m.scopeKey === claimed.storeId && m.matchValue === trigger)
              .map((m) => m.wecomTagId)
          : [];
        const tenantFixed = data.mappings
          .filter((m) => m.scopeKey === 'TENANT' && m.matchValue === trigger)
          .map((m) => m.wecomTagId);
        const fixedTagIds = hasStoreEmptyOverride
          ? []
          : storeFixed.length > 0
            ? storeFixed
            : tenantFixed;

        // P0-8：仅对本店有效 wecom_members 取交集（若本店已绑定成员则严限本店，否则限本连接活跃成员）
        const activeMembers = data.members.filter((m) => m.isActive);
        const storeScopedMembers = claimed.storeId
          ? activeMembers.filter((m) => m.storeId === claimed.storeId)
          : [];
        const allowedMemberSet = new Set(
          (storeScopedMembers.length > 0 ? storeScopedMembers : activeMembers).map((m) => m.wecomUserId),
        );

        const tagToGroup = new Map(data.authTags.map((t) => [t.wecomTagId, t.wecomGroupId]));
        const detail = await deps.gateway.getExternalContactDetail(
          ctx.tenantId,
          data.connCtx.connection.id,
          data.connCtx.creds,
          data.identity.contactExternalUserId!,
        );

        const targetFollowUsers = detail.followUsers
          .filter((fu) => allowedMemberSet.size === 0 || allowedMemberSet.has(fu.wecomUserId))
          .slice(0, 20);

        for (const fu of targetFollowUsers) {
          const existingSet = new Set(fu.tagIds);
          // 超过 100 个标签保护（v1.4 §2.3.7）
          if (existingSet.size >= 100) continue;

          const addIds: string[] = [];
          for (const groupId of data.policy.groupIds) {
            const groupFixed = fixedTagIds.filter((id) => tagToGroup.get(id) === groupId);
            const groupAi = (snap.aiTagIds ?? []).filter((id) => tagToGroup.get(id) === groupId);
            const groupExisting = new Set([...existingSet].filter((id) => tagToGroup.get(id) === groupId));
            const res = computeWecomTagAdditions({
              fixedTagIds: groupFixed,
              aiTagIds: groupAi,
              existingTagIds: groupExisting,
              isExclusiveGroup: data.policy.exclusiveGroupId === groupId,
            });
            if (res.status === 'READY') addIds.push(...res.addTagIds);
          }

          if (addIds.length > 0 && existingSet.size + addIds.length <= 100) {
            try {
              await deps.gateway.markExternalContactTag(
                ctx.tenantId,
                data.connCtx.connection.id,
                data.connCtx.creds,
                {
                  wecomUserId: fu.wecomUserId,
                  externalUserId: data.identity.contactExternalUserId!,
                  addTagIds: addIds,
                },
              );
            } catch (err) {
              deps.logger.warn(
                { traceId: ctx.traceId, tenantId: ctx.tenantId, jobId, wecomUserId: fu.wecomUserId, err },
                '单个跟进人 mark_tag 失败，已隔离继续',
              );
            }
          }
        }

        await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          await wecomIdentityRepository.setPendingTagSync(tx, ctx.tenantId, data.identity.id, false);
          await wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'DONE',
            expectedLeaseToken: leaseToken,
            clearLease: true,
          });
        });
      } finally {
        await policyLease?.release().catch(() => undefined);
      }
    },
  };
}
