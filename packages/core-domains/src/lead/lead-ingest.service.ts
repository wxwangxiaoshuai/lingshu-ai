import {
  AppError,
  IdFactory,
  LeadSourceChannelCodeSchema,
  RedisKeys,
  registerLeadSourceChannelLabel,
  type HandoffId,
  type LeadAttributionRuleId,
  type LeadHandoffDegradedCode,
  type LeadHandoffState,
  type LeadId,
  type LeadIntentLevel,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import {
  leadConfigRepository,
  leadNurtureRepository,
  leadRepository,
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import { createRedisLock, type RedisHandle } from '@lingshu/redis';
import { resolveLeadAttribution, type AttributionRuleCandidate } from './domain/lead-attribution.domain.js';
import {
  buildLeadDedupLockKey,
  encryptLeadPhone,
  hashLeadPhone,
  maskLeadPhone,
  normalizeLeadPhone,
  resolveLeadPiiKey,
} from './domain/lead-identity.domain.js';
import { assertLeadStoreAccess, decideMergeBehavior } from './domain/lead-lifecycle.domain.js';
import type { LeadDomainEventBus } from './lead-event-bus.js';
import type {
  AppendTouchpointToLeadInput,
  HandoffBusPort,
  ImportLeadsCsvInput,
  ImportLeadsCsvResult,
  ImportLeadsStructuredInput,
  IngestLeadInput,
  IngestLeadResult,
  IngestLeadsBatchItem,
  IngestLeadsBatchResult,
  LeadIngestPort,
} from './ports.js';

const CSV_MAX_ROWS = 500;

export interface LeadIngestServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly handoffBus: HandoffBusPort;
  readonly eventBus?: LeadDomainEventBus;
  readonly piiKey?: Buffer;
}

async function resolveTargetStoreId(
  tx: TenantTx,
  ctx: TenantContext,
  requestedStoreId?: StoreId | null,
  ruleStoreId?: StoreId | null,
): Promise<StoreId> {
  const candidate = requestedStoreId ?? ruleStoreId ?? ctx.storeId ?? null;
  if (candidate) {
    assertLeadStoreAccess(ctx, candidate);
    return candidate;
  }
  const activeStores = await storeRepository.listActiveByTenant(tx, ctx.tenantId);
  if (activeStores[0]) return activeStores[0].id as StoreId;
  const allStores = await storeRepository.listByTenant(tx, ctx.tenantId);
  if (allStores[0]) return allStores[0].id as StoreId;
  throw AppError.validation({ storeId: ['当前租户缺少可用门店，无法归属线索'] });
}

function parseSimpleCsvLines(csvContent: string): string[][] {
  return csvContent
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const cols: string[] = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i]!;
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (ch === ',' && !inQuotes) {
          cols.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      cols.push(cur.trim());
      return cols;
    });
}

/**
 * 统一线索入池服务（LeadIngestPort）：
 * - 先取租户级身份去重短锁（5s）串行化同身份并发合拢，配合 PG 部分唯一索引终极兜底；
 * - 独立事务原子落盘 leads + lead_touchpoints；
 * - 事务提交后直调 HandoffBusPort，交接失败绝不回滚已落盘线索。
 */
/** 识别 PostgreSQL 23505 唯一约束冲突（兼容 DrizzleQueryError cause 嵌套包装） */
function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  return e.code === '23505' || e.cause?.code === '23505';
}

export function createLeadIngestService(deps: LeadIngestServiceDeps): LeadIngestPort {
  const piiKey = deps.piiKey ?? resolveLeadPiiKey();
  const lockPort = createRedisLock(deps.redis);

  async function ingestLead(ctx: TenantContext, input: IngestLeadInput): Promise<IngestLeadResult> {
    const normalizedPhone = normalizeLeadPhone(input.phone);
    if (input.phone?.trim() && !normalizedPhone) {
      throw AppError.validation({ phone: ['手机号格式无效，请输入有效数字号码'] });
    }
    const wecomUid = input.wecomExternalUserId?.trim() || null;
    const extPlatform = input.externalPlatform?.trim()?.toUpperCase() || null;
    const extAccountId = input.externalAccountId?.trim() || null;
    const contactNote = input.contactNote?.trim() || null;

    if (!normalizedPhone && !wecomUid && !(extPlatform && extAccountId) && !contactNote) {
      throw AppError.validation({
        contactNote: ['请至少填写手机号、企微/外部平台账号或补充联系方式之一'],
      });
    }

    if (input.sourceChannel) {
      LeadSourceChannelCodeSchema.parse(input.sourceChannel);
    }

    const phoneHash = normalizedPhone ? hashLeadPhone(ctx.tenantId, normalizedPhone, piiKey) : null;
    const phoneMasked = normalizedPhone ? maskLeadPhone(normalizedPhone) : null;
    const phoneCiphertext = normalizedPhone ? encryptLeadPhone(normalizedPhone, piiKey) : null;

    const dedupKey = buildLeadDedupLockKey({
      phoneHash,
      wecomExternalUserId: wecomUid,
      externalPlatform: extPlatform,
      externalAccountId: extAccountId,
    });

    const executeTx = async (lease?: import('@lingshu/redis').LeaseGuard) =>
      withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        // 1. 幂等键检查（防重放产生双触点）
        await lease?.checkpoint('remote');
        const existingTp = await leadRepository.findTouchpointByIdempotencyKey(
          tx,
          ctx.tenantId,
          input.idempotencyKey,
        );
        if (existingTp) {
          const existingLead = await leadRepository.findById(tx, ctx.tenantId, existingTp.leadId as LeadId);
          return {
            leadId: existingTp.leadId as LeadId,
            storeId: existingTp.storeId as StoreId,
            isMerged: false,
            isReactivated: false,
            isIdempotentReplay: true,
            matchedRuleId: (existingTp.matchedRuleId as LeadAttributionRuleId | null) ?? null,
            sourceChannel: existingTp.sourceChannel,
            intentLevel: (existingLead?.intentLevel ?? 'B') as LeadIntentLevel,
            shouldTriggerHandoff: false,
            handoffState: (existingLead?.handoffState ?? 'NONE') as LeadHandoffState,
            handoffId: (existingLead?.latestHandoffId as HandoffId | null) ?? null,
            affectedAttributionObjectIds: [] as string[],
          };
        }

        // 2. 加载租户启用归因规则并做确定性优先级裁决
        const rawRules = await leadConfigRepository.listAttributionRules(tx, ctx.tenantId, { enabledOnly: true });
        const ruleCandidates: AttributionRuleCandidate[] = rawRules.map((r) => ({
          id: r.id as LeadAttributionRuleId,
          ruleType: r.ruleType,
          matchValue: r.matchValue,
          targetChannel: r.targetChannel,
          storeId: (r.storeId as StoreId | null) ?? null,
          sourceObjectType: r.sourceObjectType,
          sourceObjectId: r.sourceObjectId,
          sourceObjectName: r.sourceObjectName,
          sourceEngine: r.sourceEngine,
          defaultIntentTag: r.defaultIntentTag,
          defaultIntentLevel: r.defaultIntentLevel,
          defaultPromisedOffer: r.defaultPromisedOffer,
          defaultAgentCode: r.defaultAgentCode,
        }));

        const resolved = resolveLeadAttribution(
          {
            pageParam: input.pageParam,
            qrcodeValue: input.qrcodeValue,
            secretCode: input.secretCode,
            explicitChannel: input.sourceChannel,
          },
          ruleCandidates,
        );
        const rule = resolved.matchedRule;
        const storeId = await resolveTargetStoreId(tx, ctx, input.storeId, rule?.storeId);
        const now = new Date();
        const eventTime = input.touchedAt ?? now;
        const sourceObjectType = input.sourceObjectType?.trim() || rule?.sourceObjectType || null;
        const sourceObjectId = input.sourceObjectId?.trim() || rule?.sourceObjectId || null;
        const sourceObjectName = input.sourceObjectName?.trim() || rule?.sourceObjectName || null;
        const sourceEngine = input.sourceEngine?.trim() || rule?.sourceEngine || null;
        const intentTag = input.intentTag?.trim() || rule?.defaultIntentTag || null;
        const promisedOffer = input.promisedOffer?.trim() || rule?.defaultPromisedOffer || null;
        const intentLevel: LeadIntentLevel = input.intentLevel ?? rule?.defaultIntentLevel ?? 'B';

        // 解析自动交接开关：CSV_IMPORT 默认 false；显式传参优先；否则查路由配置默认 true
        const routingCfg =
          (await leadConfigRepository.findRoutingConfig(tx, ctx.tenantId, storeId)) ??
          (await leadConfigRepository.findRoutingConfig(tx, ctx.tenantId, null));
        const defaultAutoHandoff =
          resolved.sourceChannel === 'CSV_IMPORT'
            ? false
            : (routingCfg?.autoHandoffEnabled ?? true);
        const autoHandoff = input.autoHandoff ?? defaultAutoHandoff;

        // 3. 租户内身份去重查找
        const existingLead = dedupKey
          ? await leadRepository.findByIdentity(tx, ctx.tenantId, {
              phoneHash,
              wecomExternalUserId: wecomUid,
              externalPlatform: extPlatform,
              externalAccountId: extAccountId,
            })
          : null;

        if (!existingLead) {
          const leadId = IdFactory.lead();
          await lease?.checkpoint('remote');
          await leadRepository.create(tx, ctx.tenantId, {
            id: leadId,
            storeId,
            customerName: input.customerName?.trim() || '未知潜客',
            phoneCiphertext,
            phoneMasked,
            phoneHash,
            wecomExternalUserId: wecomUid,
            externalPlatform: extPlatform,
            externalAccountId: extAccountId,
            contactNote,
            status: input.initialStatus ?? 'NEW',
            intentLevel,
            assigneeUserId: input.assigneeUserId ?? null,
            firstTouchChannel: resolved.sourceChannel,
            firstTouchAttributionMode: resolved.attributionMode,
            firstTouchObjectType: sourceObjectType,
            firstTouchObjectId: sourceObjectId,
            firstTouchObjectName: sourceObjectName,
            firstTouchEngine: sourceEngine,
            firstTouchIntentTag: intentTag,
            firstTouchRuleId: rule?.id ?? null,
            firstTouchAt: eventTime,
            lastTouchChannel: resolved.sourceChannel,
            lastTouchAttributionMode: resolved.attributionMode,
            lastTouchObjectType: sourceObjectType,
            lastTouchObjectId: sourceObjectId,
            lastTouchObjectName: sourceObjectName,
            lastTouchEngine: sourceEngine,
            lastTouchIntentTag: intentTag,
            promisedOffer,
            touchpointCount: 1,
            lastTouchAt: eventTime,
            handoffState: 'NONE',
            metadataJson: input.metadata ?? {},
            createdAt: now,
            updatedAt: now,
          });
          await leadRepository.createTouchpoint(tx, ctx.tenantId, {
            leadId,
            storeId,
            idempotencyKey: input.idempotencyKey,
            sourceChannel: resolved.sourceChannel,
            attributionMode: resolved.attributionMode,
            matchedRuleId: rule?.id ?? null,
            rawCodeOrParam: resolved.rawCodeOrParam,
            sourceObjectType,
            sourceObjectId,
            sourceObjectName,
            sourceEngine,
            intentTag,
            promisedOffer,
            metadataJson: input.metadata ?? {},
            touchedAt: eventTime,
          });
          return {
            leadId,
            storeId,
            isMerged: false,
            isReactivated: false,
            isIdempotentReplay: false,
            matchedRuleId: rule?.id ?? null,
            sourceChannel: resolved.sourceChannel,
            intentLevel,
            shouldTriggerHandoff: autoHandoff,
            handoffState: 'NONE' as LeadHandoffState,
            handoffId: null as HandoffId | null,
            affectedAttributionObjectIds: [] as string[],
          };
        }

        // 4. 命中已有线索：锁定 firstTouch 永不覆盖；首次 WON 后不迁移末次归因，迟到事件按 eventTime 判定是否晚于原 lastTouchAt 且早于 wonAt
        const decision = decideMergeBehavior(existingLead.status, autoHandoff);
        const leadId = existingLead.id as LeadId;
        const prevWonAt = existingLead.wonAt ? new Date(existingLead.wonAt) : null;
        const prevLastTouchAt = new Date(existingLead.lastTouchAt);
        const canMigrateLastTouch =
          eventTime >= prevLastTouchAt &&
          (existingLead.status !== 'WON' || (prevWonAt !== null && eventTime < prevWonAt));
        const affectedAttributionObjectIds: string[] = [];
        if (
          canMigrateLastTouch &&
          sourceObjectId &&
          existingLead.lastTouchObjectId &&
          existingLead.lastTouchObjectId !== sourceObjectId
        ) {
          affectedAttributionObjectIds.push(existingLead.lastTouchObjectId, sourceObjectId);
        }

        await leadRepository.updateById(tx, ctx.tenantId, leadId, {
          status: decision.nextStatus,
          ...(decision.clearCloseFields
            ? { lostReason: null, invalidReason: null, closeNote: null, lastFollowedAt: null, slaAlertedAt: null }
            : {}),
          ...(input.customerName?.trim() && existingLead.customerName === '未知潜客'
            ? { customerName: input.customerName.trim() }
            : {}),
          ...(wecomUid && !existingLead.wecomExternalUserId ? { wecomExternalUserId: wecomUid } : {}),
          ...(extPlatform && extAccountId && !existingLead.externalAccountId
            ? { externalPlatform: extPlatform, externalAccountId: extAccountId }
            : {}),
          ...(canMigrateLastTouch
            ? {
                lastTouchChannel: resolved.sourceChannel,
                lastTouchAttributionMode: resolved.attributionMode,
                lastTouchObjectType: sourceObjectType ?? existingLead.lastTouchObjectType,
                lastTouchObjectId: sourceObjectId ?? existingLead.lastTouchObjectId,
                lastTouchObjectName: sourceObjectName ?? existingLead.lastTouchObjectName,
                lastTouchEngine: sourceEngine ?? existingLead.lastTouchEngine,
                lastTouchIntentTag: intentTag ?? existingLead.lastTouchIntentTag,
                lastTouchAt: eventTime,
              }
            : {}),
          promisedOffer: promisedOffer ?? existingLead.promisedOffer,
          touchpointCount: existingLead.touchpointCount + 1,
          updatedAt: now,
        });
        await leadRepository.createTouchpoint(tx, ctx.tenantId, {
          leadId,
          storeId: existingLead.storeId as StoreId,
          idempotencyKey: input.idempotencyKey,
          sourceChannel: resolved.sourceChannel,
          attributionMode: resolved.attributionMode,
          matchedRuleId: rule?.id ?? null,
          rawCodeOrParam: resolved.rawCodeOrParam,
          sourceObjectType,
          sourceObjectId,
          sourceObjectName,
          sourceEngine,
          intentTag,
          promisedOffer,
          metadataJson: input.metadata ?? {},
          touchedAt: eventTime,
        });

        if (decision.recordWonRepeatInquiry) {
          await leadRepository.createActivity(tx, ctx.tenantId, {
            leadId,
            activityType: 'REPEAT_INQUIRY_WON',
            actorType: 'SYSTEM',
            actorId: 'lead_ingest',
            actorName: '线索中心',
            summary: `已成交老客通过「${resolved.sourceChannel}」再次咨询，请评估是否追加复购成交`,
            payloadJson: { sourceChannel: resolved.sourceChannel, intentTag },
            createdAt: now,
          });
        }

        return {
          leadId,
          storeId: existingLead.storeId as StoreId,
          isMerged: true,
          isReactivated: decision.clearCloseFields,
          isIdempotentReplay: false,
          matchedRuleId: rule?.id ?? null,
          sourceChannel: resolved.sourceChannel,
          intentLevel: existingLead.intentLevel,
          shouldTriggerHandoff: decision.shouldTriggerHandoff,
          handoffState: existingLead.handoffState,
          handoffId: (existingLead.latestHandoffId as HandoffId | null) ?? null,
          affectedAttributionObjectIds,
        };
      });

    // 并发去重短锁（5s）：有唯一身份键时串行化合拢；捕获 PG 23505 唯一约束冲突并最多重试 1 次（NFR-01）
    const runOnce = () =>
      dedupKey
        ? lockPort.withLock(
            {
              target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `lead:dedup:${dedupKey}` },
              ttlMs: 5_000,
              autoRenew: true,
              waitTimeoutMs: 3_000,
              retryIntervalMs: 60,
              traceId: ctx.traceId,
            },
            executeTx,
          )
        : executeTx();

    let persisted: Awaited<ReturnType<typeof executeTx>>;
    try {
      persisted = await runOnce();
    } catch (err) {
      if (!isPgUniqueViolation(err)) throw err;
      persisted = await runOnce();
    }

    if (persisted.isIdempotentReplay) {
      return {
        leadId: persisted.leadId,
        isMerged: false,
        isIdempotentReplay: true,
        matchedRuleId: persisted.matchedRuleId,
        handoffState: persisted.handoffState,
        handoffId: persisted.handoffId,
      };
    }

    const triggerSource = input.triggerSource ?? 'AUTO_CAPTURE';
    let handoffState: LeadHandoffState = persisted.handoffState;
    let handoffId: HandoffId | null = persisted.handoffId;
    let degradedCode: LeadHandoffDegradedCode | null = null;
    let degradedReasonZh: string | null = null;

    // 事务提交后直调 HandoffBusPort，任何交接异常兜底降级绝不回滚线索
    if (persisted.shouldTriggerHandoff) {
      const dispatchRes = await deps.handoffBus.dispatchLeadHandoff(ctx, {
        leadId: persisted.leadId,
        triggerSource,
        idempotencyKey: `ld_hnd:${persisted.leadId}:${input.idempotencyKey}`,
      });
      handoffState = dispatchRes.handoffState;
      handoffId = dispatchRes.handoffId;
      degradedCode = dispatchRes.degradedCode;
      degradedReasonZh = dispatchRes.degradedReasonZh;
    }

    if (deps.eventBus) {
      await deps.eventBus.emitCaptured({
        tenantId: ctx.tenantId,
        storeId: persisted.storeId,
        leadId: persisted.leadId,
        isMerged: persisted.isMerged,
        isReactivated: persisted.isReactivated,
        sourceChannel: persisted.sourceChannel,
        intentLevel: persisted.intentLevel,
        autoHandoff: persisted.shouldTriggerHandoff,
        triggerSource,
        traceId: ctx.traceId,
      });
      if (persisted.affectedAttributionObjectIds.length > 0) {
        await deps.eventBus.emitAttributionChanged({
          tenantId: ctx.tenantId,
          storeId: persisted.storeId,
          leadId: persisted.leadId,
          affectedSourceObjectIds: persisted.affectedAttributionObjectIds,
          occurredAtIso: new Date().toISOString(),
        });
      }
    }

    return {
      leadId: persisted.leadId,
      isMerged: persisted.isMerged,
      isIdempotentReplay: false,
      matchedRuleId: persisted.matchedRuleId,
      handoffState,
      handoffId,
      degradedCode,
      degradedReasonZh,
    };
  }

  async function importLeadsCsv(
    ctx: TenantContext,
    input: ImportLeadsCsvInput,
  ): Promise<ImportLeadsCsvResult> {
    const rows = parseSimpleCsvLines(input.csvContent);
    if (rows.length === 0) {
      return { totalRows: 0, createdCount: 0, mergedCount: 0, failedRows: [] };
    }

    // 首行若为中文/英文表头则跳过
    const firstCell = rows[0]?.[0]?.toLowerCase() ?? '';
    const hasHeader =
      firstCell.includes('姓名') ||
      firstCell.includes('称呼') ||
      firstCell.includes('客户') ||
      firstCell === 'name' ||
      firstCell === 'customer_name';
    const dataRows = hasHeader ? rows.slice(1) : rows;
    if (dataRows.length > CSV_MAX_ROWS) {
      throw AppError.of({
        code: 'LEAD_CSV_IMPORT_LIMIT_EXCEEDED',
        httpStatus: 422,
        message: `单次 CSV 导入最多支持 ${CSV_MAX_ROWS} 行，当前为 ${dataRows.length} 行`,
      });
    }

    let createdCount = 0;
    let mergedCount = 0;
    const failedRows: Array<{ readonly rowNumber: number; readonly reason: string }> = [];

    for (let idx = 0; idx < dataRows.length; idx += 1) {
      const cols = dataRows[idx]!;
      const rowNumber = hasHeader ? idx + 2 : idx + 1;
      const [customerName, phone, intentTag, intentLevelRaw, sourceChannelRaw, contactNote] = cols;
      try {
        const intentLevel =
          intentLevelRaw && ['A', 'B', 'C'].includes(intentLevelRaw.toUpperCase())
            ? (intentLevelRaw.toUpperCase() as LeadIntentLevel)
            : 'B';
        const sourceChannel =
          sourceChannelRaw && /^[A-Z][A-Z0-9_]{1,47}$/.test(sourceChannelRaw.toUpperCase())
            ? sourceChannelRaw.toUpperCase()
            : 'CSV_IMPORT';
        const res = await ingestLead(ctx, {
          idempotencyKey: `${input.idempotencyPrefix}:r${rowNumber}`,
          storeId: input.storeId,
          customerName: customerName || undefined,
          phone: phone || undefined,
          intentTag: intentTag || undefined,
          intentLevel,
          sourceChannel,
          contactNote: contactNote || undefined,
          autoHandoff: false, // BR-02：CSV 批量导入默认不自动交接，防并发风暴
          triggerSource: 'MANUAL_UI',
        });
        if (res.isIdempotentReplay) {
          // 幂等重放不重复计入新建或合拢数
        } else if (res.isMerged) {
          mergedCount += 1;
        } else {
          createdCount += 1;
        }
      } catch (err) {
        const reason = err instanceof AppError ? err.message : '行格式或数据无效';
        failedRows.push({ rowNumber, reason });
      }
    }

    return {
      totalRows: dataRows.length,
      createdCount,
      mergedCount,
      failedRows,
    };
  }

  /** 批量入池（928 存量外部联系人同步专用：单页 <=100 按 externalUserId 排序一次性 IN 查重+批量写，autoHandoff=false，P1-4J） */
  async function ingestLeadsBatch(
    ctx: TenantContext,
    items: readonly IngestLeadsBatchItem[],
  ): Promise<IngestLeadsBatchResult> {
    const leadIdByExternalUserId = new Map<string, LeadId>();
    if (items.length === 0) {
      return { createdCount: 0, mergedCount: 0, leadIdByExternalUserId };
    }
    const deduped = new Map<string, IngestLeadsBatchItem>();
    for (const item of items) {
      if (!deduped.has(item.wecomExternalUserId)) deduped.set(item.wecomExternalUserId, item);
    }
    const sorted = [...deduped.values()].sort((a, b) => a.wecomExternalUserId.localeCompare(b.wecomExternalUserId));
    const extIds = sorted.map((i) => i.wecomExternalUserId);

    try {
      let createdCount = 0;
      let mergedCount = 0;
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existingMap = await leadNurtureRepository.findByWecomExternalUserIds(tx, ctx.tenantId, extIds);
        const toCreate: Array<{
          readonly storeId: StoreId;
          readonly customerName: string;
          readonly wecomExternalUserId: string;
          readonly idempotencyKey: string;
          readonly sourceChannel: string;
          readonly intentTag?: string | null;
          readonly touchedAt: Date;
        }> = [];
        for (const item of sorted) {
          const hit = existingMap.get(item.wecomExternalUserId);
          if (hit) {
            leadIdByExternalUserId.set(item.wecomExternalUserId, hit.id);
            mergedCount += 1;
          } else {
            toCreate.push({
              storeId: item.storeId,
              customerName: item.customerName,
              wecomExternalUserId: item.wecomExternalUserId,
              idempotencyKey: item.idempotencyKey,
              sourceChannel: item.sourceChannel,
              intentTag: item.intentTag ?? null,
              touchedAt: item.touchedAt ?? new Date(),
            });
          }
        }
        if (toCreate.length > 0) {
          const createdMap = await leadNurtureRepository.insertSyncedLeadsBatch(tx, ctx.tenantId, toCreate);
          for (const [extId, leadId] of createdMap.entries()) {
            leadIdByExternalUserId.set(extId, leadId);
          }
          createdCount = createdMap.size;
        }
      });
      return { createdCount, mergedCount, leadIdByExternalUserId };
    } catch (err) {
      if (!isPgUniqueViolation(err)) throw err;
      // 并发唯一冲突（23505）降级为单条幂等重试，确保零失败丢单
      let createdCount = 0;
      let mergedCount = 0;
      for (const item of sorted) {
        const res = await ingestLead(ctx, {
          idempotencyKey: item.idempotencyKey,
          storeId: item.storeId,
          customerName: item.customerName,
          wecomExternalUserId: item.wecomExternalUserId,
          sourceChannel: item.sourceChannel,
          intentTag: item.intentTag ?? undefined,
          autoHandoff: false,
          triggerSource: 'AUTO_CAPTURE',
          touchedAt: item.touchedAt,
        });
        leadIdByExternalUserId.set(item.wecomExternalUserId, res.leadId);
        if (res.isMerged) mergedCount += 1;
        else if (!res.isIdempotentReplay) createdCount += 1;
      }
      return { createdCount, mergedCount, leadIdByExternalUserId };
    }
  }

  async function appendTouchpointToLead(
    tx: TenantTx,
    tenantId: TenantId,
    input: AppendTouchpointToLeadInput,
  ): Promise<{ readonly isIdempotentReplay: boolean; readonly touchpointId: string }> {
    const existingTp = await leadRepository.findTouchpointByIdempotencyKey(tx, tenantId, input.idempotencyKey);
    if (existingTp) {
      return { isIdempotentReplay: true, touchpointId: existingTp.id };
    }
    const lead = await leadRepository.findByIdForUpdate(tx, tenantId, input.leadId);
    if (!lead) {
      throw AppError.notFound('目标线索不存在或已删除');
    }
    const now = new Date();
    const touchedAt = input.touchedAt ?? now;
    const tp = await leadRepository.createTouchpoint(tx, tenantId, {
      leadId: input.leadId,
      storeId: lead.storeId as StoreId,
      idempotencyKey: input.idempotencyKey,
      sourceChannel: input.sourceChannel,
      attributionMode: input.attributionMode,
      sourceObjectType: input.sourceObjectType ?? 'SOCIAL_WORK',
      sourceObjectId: input.sourceObjectId ?? null,
      sourceObjectName: input.sourceObjectName ?? null,
      intentTag: input.intentTag ?? null,
      metadataJson: input.metadata ?? {},
      touchedAt,
    });
    await leadRepository.updateById(tx, tenantId, input.leadId, {
      touchpointCount: lead.touchpointCount + 1,
      updatedAt: now,
    });
    return { isIdempotentReplay: false, touchpointId: tp.id };
  }

  /** 913 结构化批量导入（承接 Excel/CSV 预览确认后的有效行，固定 autoHandoff=false 防并发风暴） */
  async function importLeadsStructured(
    ctx: TenantContext,
    input: ImportLeadsStructuredInput,
  ): Promise<ImportLeadsCsvResult> {
    if (input.rows.length > 500) {
      throw AppError.validation({ rows: ['单次最多导入 500 条线索'] });
    }
    let createdCount = 0;
    let mergedCount = 0;
    const failedRows: Array<{ readonly rowNumber: number; readonly reason: string }> = [];

    for (let i = 0; i < input.rows.length; i += 1) {
      const row = input.rows[i]!;
      try {
        const res = await ingestLead(ctx, {
          idempotencyKey: `${input.idempotencyPrefix}:r${row.rowNumber}:${i}`,
          storeId: input.storeId,
          customerName: row.customerName,
          phone: row.phone,
          contactNote: row.contactNote,
          intentTag: row.intentTag,
          intentLevel: row.intentLevel ?? 'B',
          sourceChannel: row.sourceChannel ?? 'CSV_IMPORT',
          autoHandoff: false,
          triggerSource: 'MANUAL_UI',
        });
        if (res.isMerged) mergedCount += 1;
        else if (!res.isIdempotentReplay) createdCount += 1;
      } catch (err) {
        failedRows.push({
          rowNumber: row.rowNumber,
          reason: err instanceof Error ? err.message : '导入失败',
        });
      }
    }

    return {
      totalRows: input.rows.length,
      createdCount,
      mergedCount,
      failedRows,
    };
  }

  return {
    ingestLead,
    ingestLeadsBatch,
    appendTouchpointToLead,
    importLeadsCsv,
    importLeadsStructured,
    registerSourceChannel(spec) {
      registerLeadSourceChannelLabel(spec.code, spec.label);
    },
  };
}
