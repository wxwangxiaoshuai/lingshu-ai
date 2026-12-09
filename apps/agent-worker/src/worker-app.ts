import {
  createComplianceGuardService,
  createVersionedSnapshotCache,
  type ComplianceGuardService,
  type DfaRuleEntry,
} from '@lingshu/compliance';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
} from '@lingshu/core-domains/file';
import {
  createMockTencentCosAdapter,
  createProdTencentCosAdapter,
  createStorageProviderRegistry,
  type StorageProviderPort,
} from '@lingshu/core-domains/infra/storage';
import {
  agentRunRepository,
  complianceEvolutionRepository,
  complianceRepository,
  createDbPool,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  coalesceQueuedMessages,
  createAgentRunExecutor,
  createBuiltinAgentTools,
  createNoopHitlGatePort,
  createRedisAgentCoordinator,
  createSessionPgCosStore,
  createToolPlane,
  type AgentSessionLauncherPort,
} from '@lingshu/dsh-plugins';
import type { KbSearchPort } from '@lingshu/kb';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  COMPLIANCE_LIMITS,
  createLogger,
  IdFactory,
  RedisKeys,
  resolveHarnessRunPolicy,
  type ComplianceWordId,
  type Logger,
  type TenantContext,
} from '@lingshu/shared';
import type { AgentWorkerEnv } from './config/env.js';
import { createInFlightRegistry } from './in-flight-registry.js';
import {
  startAgentWorkerInternalServer,
  type AgentWorkerInternalServer,
  type RunDispatchPayload,
} from './internal-server.js';

export interface BuildAgentWorkerAppOptions {
  readonly env: AgentWorkerEnv;
  readonly modelRuntime: ModelRuntimeClient;
  readonly kbSearchPort?: KbSearchPort;
  readonly complianceGuard?: ComplianceGuardService;
  readonly storageProviderOverride?: StorageProviderPort;
  readonly logger?: Logger;
}

export interface AgentWorkerApp {
  readonly logger: Logger;
  readonly launcher: AgentSessionLauncherPort;
  readonly port: number;
  isReady(): Promise<boolean>;
  dispatchPayload(payload: RunDispatchPayload): void;
  close(): Promise<void>;
}

/** 构建默认基于真实 PG 词库与 Redis 版本号的合规服务 */
function buildDefaultComplianceGuard(db: DbPoolHandle['db'], redis: RedisHandle['client'], logger: Logger): ComplianceGuardService {
  const snapshotCache = createVersionedSnapshotCache({
    redis,
    logger,
    loader: {
      async load(input) {
        return withTenantTransaction(db, input.tenantId, async (tx) => {
          const [entries, evolvedReplacements, policy] = await Promise.all([
            complianceRepository.loadEffectiveWordEntries(tx, input.tenantId, input.industry, input.channel),
            complianceEvolutionRepository.loadActiveEvolvedReplacements(tx, input.tenantId),
            complianceRepository.getTenantPolicy(tx, input.tenantId),
          ]);
          const nowMs = Date.now();
          const rules: DfaRuleEntry[] = [];
          const activeWhitelist = new Set<string>();
          for (const row of entries) {
            if (row.layer === 'TENANT_WHITELIST') {
              if (!row.expiresAt || row.expiresAt.getTime() > nowMs) {
                activeWhitelist.add(row.normalizedWord);
              }
              continue;
            }
            rules.push({
              wordId: row.id as ComplianceWordId,
              word: row.word,
              normalizedWord: row.normalizedWord,
              matchMode: row.matchMode,
              safePhrases: Array.isArray(row.safePhrases) ? row.safePhrases : [],
              severity: row.severity,
              allowTenantWhitelist: row.allowTenantWhitelist,
              layer: row.layer,
              category: row.category,
              legalBasis: row.legalBasis,
              suggestedReplacement: row.suggestedReplacement,
            });
          }
          return {
            rules,
            activeWhitelist,
            evolvedReplacements,
            reachStartMinute: policy?.reachStartMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_START_MINUTE,
            reachEndMinute: policy?.reachEndMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_END_MINUTE,
          };
        });
      },
    },
  });
  return createComplianceGuardService({ snapshotCache, logger });
}

/**
 * 组装无状态 apps/agent-worker 宿主应用：
 * - 真实 PG + Redis（general + pubsub 实时取消）+ 真实腾讯云 COS（TENCENT_COS_MODE=prod）；
 * - 严格执行 F-02 COALESCE_NEXT 顺序（先 INSERT agent_runs(nextRunId) + 首帧 step.update，再向原 Run 发 done(nextRunId)）；
 * - draining 停机期严禁原地拉起 nextRunId，改为内网转派健康 Worker 或回填队列释放锁/槽。
 */
export async function buildAgentWorkerApp(opts: BuildAgentWorkerAppOptions): Promise<AgentWorkerApp> {
  const logger = opts.logger ?? createLogger('agent-worker');
  const dbHandle = createDbPool({ connectionString: opts.env.DATABASE_URL, logger });
  const redisHandle = createRedisClient({ url: opts.env.REDIS_URL, purpose: 'general', logger });
  const pubsubHandle = createRedisClient({ url: opts.env.REDIS_URL, purpose: 'pubsub', logger });

  const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
  if (opts.storageProviderOverride) {
    storageRegistry.register(opts.storageProviderOverride);
  } else if (opts.env.TENCENT_COS_MODE === 'prod') {
    storageRegistry.register(
      createProdTencentCosAdapter({
        secretId: opts.env.TENCENT_COS_SECRET_ID!,
        secretKey: opts.env.TENCENT_COS_SECRET_KEY!,
        bucket: opts.env.TENCENT_COS_BUCKET!,
        region: opts.env.TENCENT_COS_REGION!,
        endpoint: opts.env.TENCENT_COS_ENDPOINT,
        logger,
      }),
    );
  } else {
    storageRegistry.register(createMockTencentCosAdapter().adapter);
  }

  const filePolicyRegistry = createFileScenePolicyRegistry();
  registerAgentFileScenePolicies(filePolicyRegistry);
  const fileStore = createPgFileStore(dbHandle.db);
  const fileService = createFileService({
    fileStore,
    policyRegistry: filePolicyRegistry,
    storageRegistry,
    logger,
  });
  const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

  const complianceGuard =
    opts.complianceGuard ?? buildDefaultComplianceGuard(dbHandle.db, redisHandle.client, logger);
  const coordinator = createRedisAgentCoordinator(redisHandle.client);
  const sessionStore = createSessionPgCosStore({
    db: dbHandle.db,
    fileService,
    fileQueryPort,
    coordinator,
    logger,
  });

  const toolPlane = createToolPlane({
    tools: createBuiltinAgentTools({
      kbSearchPort: opts.kbSearchPort,
      complianceGuard,
    }),
    complianceGuard,
    hitlGate: createNoopHitlGatePort(),
    fileService,
    spillThresholdChars: opts.env.AGENT_TOOL_SPILL_THRESHOLD_CHARS,
    logger,
  });

  const executor = createAgentRunExecutor({
    db: dbHandle.db,
    modelRuntime: opts.modelRuntime,
    complianceGuard,
    fileQueryPort,
    sessionStore,
    coordinator,
    toolPlane,
    logger,
  });

  const inFlight = createInFlightRegistry(opts.env.AGENT_WORKER_MAX_INFLIGHT);

  async function forwardNextRunDuringDrain(nextPayload: RunDispatchPayload): Promise<boolean> {
    try {
      const targetUrl = `${opts.env.AGENT_WORKER_INTERNAL_URL.replace(/\/+$/, '')}/internal/runs/dispatch`;
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-token': opts.env.AGENT_INTERNAL_TOKEN,
        },
        body: JSON.stringify(nextPayload),
        signal: AbortSignal.timeout(5_000),
      });
      return res.status === 202;
    } catch (err) {
      logger.warn({ err, runId: nextPayload.runId }, '停机排空期间转派 nextRunId 失败');
      return false;
    }
  }

  function scheduleRun(payload: RunDispatchPayload): void {
    const abortController = new AbortController();
    const cancelChannel = RedisKeys.agentRunCancelChannel(payload.tenantId, payload.runId);

    const onPubSubMessage = (channel: string) => {
      if (channel === cancelChannel) {
        abortController.abort('USER_ABORTED');
      }
    };

    const donePromise = (async () => {
      await pubsubHandle.client.subscribe(cancelChannel).catch(() => {});
      pubsubHandle.client.on('message', onPubSubMessage);

      try {
        const ctx: TenantContext = {
          traceId: payload.traceId,
          tenantId: payload.tenantId,
          storeId: payload.storeId,
          userId: payload.userId,
          role: payload.role,
        };

        const result = await executor.executeRun({
          ctx,
          sessionId: payload.sessionId,
          runId: payload.runId,
          agentCode: payload.agentCode,
          userText: payload.userText,
          fileIds: payload.fileIds,
          policy: payload.policy,
          streamTtlSeconds: opts.env.AGENT_STREAM_TTL_SECONDS,
          streamMaxLen: opts.env.AGENT_STREAM_MAXLEN,
          publishToStream: true,
          externalAbortSignal: abortController.signal,
        });

        const candidateNextRunId = IdFactory.agentRun();
        const finishOutcome = await coordinator.finishOrDequeue({
          tenantId: payload.tenantId,
          sessionId: payload.sessionId,
          currentRunId: payload.runId,
          nextRunId: candidateNextRunId,
          skipDequeue: result.turnEndReason === 'USER_ABORTED',
        });

        if (finishOutcome.outcome === 'COALESCE_NEXT') {
          const coalesced = coalesceQueuedMessages(payload.runId, finishOutcome.nextRunId, finishOutcome.items);
          const nextPolicy = resolveHarnessRunPolicy({
            ...payload.policy,
            thinkingMode: coalesced.thinkingMode,
          });

          // F-02 强顺序不变量 1：切换并发槽 runId
          await coordinator.swapConcurrencySlot({
            tenantId: payload.tenantId,
            oldRunId: payload.runId,
            nextRunId: finishOutcome.nextRunId,
          });

          // F-02 强顺序不变量 2：先落库 agent_runs(nextRunId, RUNNING) 并向 stream:{nextRunId} 写首帧占位
          await withTenantTransaction(dbHandle.db, payload.tenantId, (tx) =>
            agentRunRepository.create(tx, payload.tenantId, {
              id: finishOutcome.nextRunId,
              sessionId: payload.sessionId,
              storeId: payload.storeId ?? null,
              triggeredBy: coalesced.triggeredBy,
              traceId: coalesced.traceId,
              idempotencyKey: coalesced.idempotencyKey,
              agentCode: payload.agentCode,
              thinkingMode: nextPolicy.thinkingMode,
              outputComplianceMode: nextPolicy.outputComplianceMode,
              coalescedMessageCount: coalesced.coalescedMessageCount,
              maxSteps: nextPolicy.maxSteps,
              maxRunCredits: nextPolicy.maxRunCredits,
            }),
          );
          await coordinator.appendStreamEvent({
            tenantId: payload.tenantId,
            runId: finishOutcome.nextRunId,
            event: {
              event: 'step.update',
              data: { step: 'coalesce_start', status: 'running', summary: '正在处理合并后的新消息' },
            },
            maxLen: opts.env.AGENT_STREAM_MAXLEN,
            ttlSeconds: opts.env.AGENT_STREAM_TTL_SECONDS,
          });

          const nextPayload: RunDispatchPayload = {
            runId: finishOutcome.nextRunId,
            sessionId: payload.sessionId,
            tenantId: payload.tenantId,
            storeId: payload.storeId,
            userId: coalesced.triggeredBy,
            role: payload.role,
            traceId: coalesced.traceId,
            agentCode: payload.agentCode,
            userText: coalesced.content,
            fileIds: [...coalesced.fileIds],
            policy: {
              ...payload.policy,
              thinkingMode: coalesced.thinkingMode,
            },
            alreadyLocked: true,
          };

          if (!inFlight.isDraining()) {
            // F-02 强顺序不变量 3：最后才向原 Run 发送带 nextRunId 的 done 帧，随后原地执行
            await coordinator.appendStreamEvent({
              tenantId: payload.tenantId,
              runId: payload.runId,
              event: {
                event: 'done',
                data: {
                  runId: payload.runId,
                  turnEndReason: result.turnEndReason,
                  usagePoints: result.consumedCredits,
                  nextRunId: finishOutcome.nextRunId,
                },
              },
              maxLen: opts.env.AGENT_STREAM_MAXLEN,
              ttlSeconds: opts.env.AGENT_STREAM_TTL_SECONDS,
            });
            scheduleRun(nextPayload);
          } else {
            // F-02 draining 停机期：严禁原地拉起，转派健康 Worker；失败则回填队列释放锁/槽
            const forwarded = await forwardNextRunDuringDrain(nextPayload);
            if (forwarded) {
              await coordinator.appendStreamEvent({
                tenantId: payload.tenantId,
                runId: payload.runId,
                event: {
                  event: 'done',
                  data: {
                    runId: payload.runId,
                    turnEndReason: result.turnEndReason,
                    usagePoints: result.consumedCredits,
                    nextRunId: finishOutcome.nextRunId,
                  },
                },
                maxLen: opts.env.AGENT_STREAM_MAXLEN,
                ttlSeconds: opts.env.AGENT_STREAM_TTL_SECONDS,
              });
            } else {
              await coordinator.requeueHeadAndRelease({
                tenantId: payload.tenantId,
                sessionId: payload.sessionId,
                lockOwnerRunId: finishOutcome.nextRunId,
                items: finishOutcome.items,
              });
              await withTenantTransaction(dbHandle.db, payload.tenantId, (tx) =>
                agentRunRepository.completeRun(tx, payload.tenantId, finishOutcome.nextRunId, {
                  status: 'FAILED',
                  turnEndReason: 'INTERNAL_ERROR',
                  stepCount: 0,
                  totalDurationMs: 0,
                  toolCallCount: 0,
                  toolSuccessCount: 0,
                  toolErrorCount: 0,
                  toolTotalMs: 0,
                  inputTokens: 0,
                  outputTokens: 0,
                  cacheHitTokens: 0,
                  cacheHitRateBps: 0,
                  consumedCredits: 0,
                  wastedCredits: 0,
                  wastedCreditRatioBps: 0,
                  errorCode: 'AGENT_WORKER_UNAVAILABLE',
                }),
              );
              await coordinator.appendStreamEvent({
                tenantId: payload.tenantId,
                runId: payload.runId,
                event: {
                  event: 'done',
                  data: {
                    runId: payload.runId,
                    turnEndReason: result.turnEndReason,
                    usagePoints: result.consumedCredits,
                  },
                },
                maxLen: opts.env.AGENT_STREAM_MAXLEN,
                ttlSeconds: opts.env.AGENT_STREAM_TTL_SECONDS,
              });
            }
          }
          return;
        }

        // 队列为空：发终态 done 并释放租户并发槽
        await coordinator.appendStreamEvent({
          tenantId: payload.tenantId,
          runId: payload.runId,
          event: {
            event: 'done',
            data: {
              runId: payload.runId,
              turnEndReason: result.turnEndReason,
              usagePoints: result.consumedCredits,
            },
          },
          maxLen: opts.env.AGENT_STREAM_MAXLEN,
          ttlSeconds: opts.env.AGENT_STREAM_TTL_SECONDS,
        });
        await coordinator.releaseConcurrencySlot(payload.tenantId, payload.runId);
      } catch (err) {
        logger.error({ err, runId: payload.runId, tenantId: payload.tenantId }, 'Worker 执行/收尾 Run 异常');
        await coordinator.releaseConcurrencySlot(payload.tenantId, payload.runId).catch(() => {});
      } finally {
        pubsubHandle.client.off('message', onPubSubMessage);
        await pubsubHandle.client.unsubscribe(cancelChannel).catch(() => {});
      }
    })();

    inFlight.register(payload.runId, () => abortController.abort('WORKER_SHUTDOWN'), donePromise);
  }

  async function isReady(): Promise<boolean> {
    if (!inFlight.canAccept()) return false;
    const [pgOk, redisOk] = await Promise.all([
      dbHandle.pool.query('SELECT 1').then(() => true).catch(() => false),
      redisHandle.ping().catch(() => false),
    ]);
    return pgOk && redisOk;
  }

  const internalServer: AgentWorkerInternalServer = await startAgentWorkerInternalServer({
    host: opts.env.AGENT_WORKER_HOST,
    port: opts.env.AGENT_WORKER_PORT,
    internalToken: opts.env.AGENT_INTERNAL_TOKEN,
    isReady,
    canAccept: () => inFlight.canAccept(),
    inFlightCount: () => inFlight.count(),
    onDispatch: scheduleRun,
    logger,
  });

  return {
    logger,
    launcher: executor.launcher,
    port: internalServer.port,
    isReady,
    dispatchPayload: scheduleRun,
    async close() {
      await inFlight.beginGracefulDrain(opts.env.AGENT_SHUTDOWN_GRACE_MS);
      await internalServer.close();
      await pubsubHandle.close();
      await redisHandle.close();
      await dbHandle.close();
    },
  };
}
