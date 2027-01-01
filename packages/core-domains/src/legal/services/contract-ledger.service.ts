import { invalidateDashboardSnapshotCache, type RedisHandle } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  LEGAL_COPY,
  hasPermission,
  type CreateLegalLedgerBody,
  type ExtractLegalLedgerBody,
  type FileId,
  type LegalContractLedgerDto,
  type LegalContractLedgerId,
  type LegalContractType,
  type LegalDisputeCaseId,
  type LegalDisputeDetailDto,
  type LegalLedgerExtractResultDto,
  type LegalLedgerNodeDto,
  type LegalLedgerNodeId,
  type LegalLedgerNodeInput,
  type LegalLedgerSummaryCountsDto,
  type ListLegalLedgersQuery,
  type ResolveLegalDisputeBody,
  type ResolveLegalLedgerNodeBody,
  type StoreId,
  type TenantContext,
  type UpdateLegalLedgerBody,
} from '@lingshu/shared';
import {
  addDaysToDateKey,
  diffDateKeys,
  legalContractReviewRepository,
  legalDisputeCaseRepository,
  legalLedgerRepository,
  legalTemplateDraftRepository,
  storeRepository,
  withTenantTransaction,
  type LegalContractLedgerRow,
  type LegalLedgerNodeRow,
  type LingShuDb,
} from '@lingshu/db';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import { assertLegalRecordAccess } from '../domain/access-guard.js';
import { assertLegalPrecheckCredits } from '../domain/credit-precheck.js';
import {
  buildAutoNodesForLedger,
  computeLedgerStatus,
  formatShanghaiDateKey,
} from '../domain/ledger-status.js';
import type { LegalAsyncJobPort, LegalFileStoragePort, LegalLlmPort } from '../ports.js';
import { parseContractBuffer } from './document-parser.service.js';

type ScopedLegalCtx = TenantContext & { readonly storeIds?: readonly StoreId[] };

function toNodeDto(n: LegalLedgerNodeRow, todayCn: string): LegalLedgerNodeDto {
  return {
    id: n.id as LegalLedgerNodeId,
    ledgerId: n.ledgerId as LegalContractLedgerId,
    nodeType: n.nodeType,
    label: n.label,
    dueDate: n.dueDate,
    daysLeft: diffDateKeys(n.dueDate, todayCn),
    amountCents: n.amountCents ?? null,
    status: n.status,
    alertD30SentAt: n.alertD30SentAt ? n.alertD30SentAt.toISOString() : null,
    alertD15SentAt: n.alertD15SentAt ? n.alertD15SentAt.toISOString() : null,
    alertD7SentAt: n.alertD7SentAt ? n.alertD7SentAt.toISOString() : null,
    resolvedAt: n.resolvedAt ? n.resolvedAt.toISOString() : null,
  };
}

function toLedgerDto(
  row: LegalContractLedgerRow,
  nodes: readonly LegalLedgerNodeRow[],
  storeNameMap: ReadonlyMap<string, string>,
  todayCn: string,
): LegalContractLedgerDto {
  const nodeDtos = nodes.map((n) => toNodeDto(n, todayCn));
  const pendingNodes = nodeDtos.filter((n) => n.status === 'PENDING').sort((a, b) => a.daysLeft - b.daysLeft);
  return {
    id: row.id as LegalContractLedgerId,
    storeId: (row.storeId as StoreId | null) ?? null,
    storeName: row.storeId ? (storeNameMap.get(row.storeId) ?? '已归档门店') : '总部级',
    sourceType: row.sourceType,
    sourceReviewId: (row.sourceReviewId as LegalContractLedgerDto['sourceReviewId']) ?? null,
    sourceDraftId: (row.sourceDraftId as LegalContractLedgerDto['sourceDraftId']) ?? null,
    renewedFromLedgerId: (row.renewedFromLedgerId as LegalContractLedgerId | null) ?? null,
    title: row.title,
    contractType: row.contractType,
    counterpartyName: row.counterpartyName,
    amountCents: row.amountCents ?? null,
    amountText: row.amountText ?? null,
    effectiveDate: row.effectiveDate ?? null,
    expiryDate: row.expiryDate ?? null,
    autoRenew: row.autoRenew,
    autoRenewNoticeDays: row.autoRenewNoticeDays ?? null,
    status: computeLedgerStatus({
      currentStatus: row.status,
      expiryDate: row.expiryDate ?? null,
      nodes,
      todayCn,
    }),
    sourceFileIds: row.sourceFileIds ?? [],
    notes: row.notes ?? null,
    nextNode: pendingNodes[0] ?? null,
    nodes: nodeDtos,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function resolveManagerAllowedStoreIds(ctx: ScopedLegalCtx): readonly StoreId[] {
  if (ctx.storeIds && ctx.storeIds.length > 0) return ctx.storeIds;
  return ctx.storeId ? [ctx.storeId] : [];
}

/**
 * Feature 903：合同履约台账全生命周期服务 + PC 端客诉急救详情闭环
 */
export function createContractLedgerService(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly creditQuery?: Pick<CreditQueryPort, 'getSpendableSummary'>;
  readonly fileStorage?: LegalFileStoragePort;
  readonly asyncJobs?: LegalAsyncJobPort;
  readonly llm?: LegalLlmPort;
}) {
  function assertLedgerPermission(ctx: ScopedLegalCtx) {
    if (!hasPermission(ctx.role, 'legal.contract.review')) {
      throw AppError.forbidden(LEGAL_COPY.ROLE_DENIED);
    }
  }

  function assertLedgerRecordScope(ctx: ScopedLegalCtx, storeId: string | null) {
    if (ctx.role === 'tenant_owner') return;
    if (ctx.role === 'store_operator') throw AppError.forbidden(LEGAL_COPY.ROLE_DENIED);
    const allowed = resolveManagerAllowedStoreIds(ctx);
    if (!storeId || !allowed.includes(storeId as StoreId)) {
      throw AppError.forbidden('当前账号仅可访问所属门店的合同与客诉记录');
    }
  }

  async function loadStoreNameMap(tenantId: TenantContext['tenantId']): Promise<Map<string, string>> {
    const stores = await withTenantTransaction(deps.db, tenantId, (tx) =>
      storeRepository.listByTenant(tx, tenantId),
    );
    return new Map(stores.map((s) => [s.id, s.name]));
  }

  return {
    async listLedgers(
      ctx: ScopedLegalCtx,
      query: ListLegalLedgersQuery,
    ): Promise<{
      readonly items: LegalContractLedgerDto[];
      readonly total: number;
      readonly summary: LegalLedgerSummaryCountsDto;
    }> {
      assertLedgerPermission(ctx);
      const todayCn = formatShanghaiDateKey();
      const isOwner = ctx.role === 'tenant_owner';
      let storeIds: readonly StoreId[] | undefined;
      let includeNullStore = isOwner;

      if (isOwner) {
        if (query.storeId) {
          storeIds = [query.storeId];
          includeNullStore = false;
        }
      } else {
        const allowed = resolveManagerAllowedStoreIds(ctx);
        if (query.storeId && !allowed.includes(query.storeId)) {
          throw AppError.forbidden('无权筛选其他门店合同台账');
        }
        storeIds = query.storeId ? [query.storeId] : allowed;
        includeNullStore = false;
      }

      const [listRes, summary, storeNameMap] = await Promise.all([
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalLedgerRepository.list(tx, ctx.tenantId, {
            storeIds,
            includeNullStore,
            status: query.status,
            expiringOnly: query.expiringOnly,
            todayCn,
            keyword: query.keyword,
            page: query.page,
            pageSize: query.pageSize,
          }),
        ),
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalLedgerRepository.getSummaryCounts(tx, ctx.tenantId, {
            storeIds,
            includeNullStore,
            todayCn,
          }),
        ),
        loadStoreNameMap(ctx.tenantId),
      ]);

      const ledgerIds = listRes.items.map((r) => r.id as LegalContractLedgerId);
      const allNodes = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalLedgerRepository.listNodesByLedgerIds(tx, ctx.tenantId, ledgerIds),
      );
      const nodesByLedger = new Map<string, LegalLedgerNodeRow[]>();
      for (const n of allNodes) {
        const bucket = nodesByLedger.get(n.ledgerId) ?? [];
        bucket.push(n);
        nodesByLedger.set(n.ledgerId, bucket);
      }

      return {
        items: listRes.items.map((r) => toLedgerDto(r, nodesByLedger.get(r.id) ?? [], storeNameMap, todayCn)),
        total: listRes.total,
        summary,
      };
    },

    async getLedgerDetail(ctx: ScopedLegalCtx, ledgerId: LegalContractLedgerId): Promise<LegalContractLedgerDto> {
      assertLedgerPermission(ctx);
      const todayCn = formatShanghaiDateKey();
      const [row, nodes, storeNameMap] = await Promise.all([
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalLedgerRepository.findById(tx, ctx.tenantId, ledgerId),
        ),
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalLedgerRepository.listNodesByLedgerIds(tx, ctx.tenantId, [ledgerId]),
        ),
        loadStoreNameMap(ctx.tenantId),
      ]);
      if (!row) throw AppError.notFound('合同履约台账不存在');
      assertLedgerRecordScope(ctx, row.storeId);
      return toLedgerDto(row, nodes, storeNameMap, todayCn);
    },

    /** 4 种入账路径统一收敛（0 积分，严格防重复关联 905/903 记录） */
    async createLedger(ctx: ScopedLegalCtx, input: CreateLegalLedgerBody): Promise<LegalContractLedgerDto> {
      assertLedgerPermission(ctx);
      const todayCn = formatShanghaiDateKey();
      let resolvedStoreId: StoreId | null = input.storeId ?? null;
      if (ctx.role !== 'tenant_owner') {
        const allowed = resolveManagerAllowedStoreIds(ctx);
        resolvedStoreId = resolvedStoreId ?? allowed[0] ?? null;
        assertLedgerRecordScope(ctx, resolvedStoreId);
      }

      const nodes = buildAutoNodesForLedger({
        expiryDate: input.expiryDate,
        autoRenew: input.autoRenew,
        autoRenewNoticeDays: input.autoRenewNoticeDays,
        existingNodes: input.nodes,
      });

      const initialStatus = computeLedgerStatus({
        expiryDate: input.expiryDate ?? null,
        nodes: nodes.map((n) => ({ status: 'PENDING', dueDate: n.dueDate })),
        todayCn,
      });

      const created = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        if (input.sourceReviewId) {
          const review = await legalContractReviewRepository.findById(tx, ctx.tenantId, input.sourceReviewId);
          if (!review) throw AppError.notFound('关联的合同审查记录不存在');
          assertLegalRecordAccess(ctx, review, 'READ');
          const dup = await legalLedgerRepository.findBySourceReviewId(tx, ctx.tenantId, input.sourceReviewId);
          if (dup) {
            throw AppError.of({
              code: 'RESOURCE_CONFLICT',
              httpStatus: 409,
              message: '该合同审查记录已转入履约台账，请勿重复创建',
              meta: { existingLedgerId: dup.id },
            });
          }
        }
        if (input.sourceDraftId) {
          const draft = await legalTemplateDraftRepository.findById(tx, ctx.tenantId, input.sourceDraftId);
          if (!draft) throw AppError.notFound('关联的模板起草记录不存在');
          assertLedgerRecordScope(ctx, draft.storeId);
          const dup = await legalLedgerRepository.findBySourceDraftId(tx, ctx.tenantId, input.sourceDraftId);
          if (dup) {
            throw AppError.of({
              code: 'RESOURCE_CONFLICT',
              httpStatus: 409,
              message: '该模板起草文书已转入履约台账，请勿重复创建',
              meta: { existingLedgerId: dup.id },
            });
          }
        }

        const ledgerId = IdFactory.legalContractLedger();
        const res = await legalLedgerRepository.createWithNodes(tx, ctx.tenantId, {
          id: ledgerId,
          storeId: resolvedStoreId,
          createdBy: ctx.userId,
          sourceType: input.sourceType,
          sourceReviewId: input.sourceReviewId ?? null,
          sourceDraftId: input.sourceDraftId ?? null,
          renewedFromLedgerId: input.renewedFromLedgerId ?? null,
          title: input.title,
          contractType: input.contractType,
          counterpartyName: input.counterpartyName,
          amountCents: input.amountCents ?? null,
          amountText: input.amountText ?? null,
          effectiveDate: input.effectiveDate ?? null,
          expiryDate: input.expiryDate ?? null,
          autoRenew: input.autoRenew,
          autoRenewNoticeDays: input.autoRenewNoticeDays ?? null,
          status: initialStatus,
          sourceFileIds: input.sourceFileIds,
          notes: input.notes ?? null,
          nodes,
        });

        if (input.sourceDraftId) {
          await legalTemplateDraftRepository.setLinkedLedgerId(tx, ctx.tenantId, input.sourceDraftId, ledgerId);
        }
        return res;
      });

      await invalidateDashboardSnapshotCache(deps.redis, ctx.tenantId).catch(() => undefined);
      const storeNameMap = await loadStoreNameMap(ctx.tenantId);
      return toLedgerDto(created.ledger, created.nodes, storeNameMap, todayCn);
    },

    /** 历史已签合同上传 AI 抽要素预填（最前置余额预检 + LLM_TOKEN 按实耗，不直接入账） */
    async extractFromFiles(ctx: ScopedLegalCtx, input: ExtractLegalLedgerBody): Promise<LegalLedgerExtractResultDto> {
      assertLedgerPermission(ctx);
      await assertLegalPrecheckCredits(deps.creditQuery, ctx, 1);

      let buffer: Buffer = Buffer.from(input.rawText ?? '', 'utf8');
      let derivedTitle = '历史已签合同';
      if (!input.rawText && input.sourceFileIds[0] && deps.fileStorage) {
        const dl = await deps.fileStorage.downloadFileBuffer(ctx.tenantId, input.sourceFileIds[0]);
        buffer = dl.buffer;
        if (dl.fileName) derivedTitle = dl.fileName.replace(/\.[^.]+$/, '');
      }

      const parsed = await parseContractBuffer({
        fileFormat: input.fileFormat,
        buffer,
        fallbackText: input.rawText,
      });

      let title = derivedTitle;
      let contractType: LegalContractType = parsed.contractType;
      let counterpartyName = parsed.parties[1] ?? parsed.parties[0] ?? '';
      let amountCents: number | null = null;
      let amountText: string | null = parsed.coreElements.amount ?? null;
      let effectiveDate: string | null = null;
      let expiryDate: string | null =
        parsed.coreElements.expiryDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.coreElements.expiryDate)
          ? parsed.coreElements.expiryDate
          : null;
      let autoRenew = /自动续约|自动顺延/.test(parsed.fullText);
      let autoRenewNoticeDays: number | null = autoRenew ? 30 : null;
      let suggestedNodes: LegalLedgerNodeInput[] = [];
      let chargedPoints = 0;
      let degraded = false;

      if (deps.llm?.generateJsonWithUsage) {
        const llmRes = await deps.llm.generateJsonWithUsage<{
          readonly title?: string;
          readonly contractType?: LegalContractType;
          readonly counterpartyName?: string;
          readonly amountCents?: number | null;
          readonly amountText?: string | null;
          readonly effectiveDate?: string | null;
          readonly expiryDate?: string | null;
          readonly autoRenew?: boolean;
          readonly autoRenewNoticeDays?: number | null;
          readonly suggestedNodes?: LegalLedgerNodeInput[];
        }>({
          ctx,
          systemPrompt:
            '你是畅营家 AI 法务官。请从已签合同正文中提取履约台账核心要素，严格返回 JSON：{ title, contractType, counterpartyName, amountCents, amountText, effectiveDate(YYYY-MM-DD|null), expiryDate(YYYY-MM-DD|null), autoRenew(boolean), autoRenewNoticeDays(int|null), suggestedNodes:[{ nodeType, label, dueDate(YYYY-MM-DD), amountCents }] }。',
          userPrompt: parsed.fullText.slice(0, 12_000),
        });
        if (llmRes) {
          chargedPoints = llmRes.chargedPoints;
          const d = llmRes.data;
          if (d.title?.trim()) title = d.title.trim();
          if (d.contractType) contractType = d.contractType;
          if (d.counterpartyName?.trim()) counterpartyName = d.counterpartyName.trim();
          if (typeof d.amountCents === 'number' && Number.isFinite(d.amountCents)) amountCents = Math.round(d.amountCents);
          if (d.amountText !== undefined) amountText = d.amountText;
          if (d.effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(d.effectiveDate)) effectiveDate = d.effectiveDate;
          if (d.expiryDate && /^\d{4}-\d{2}-\d{2}$/.test(d.expiryDate)) expiryDate = d.expiryDate;
          if (typeof d.autoRenew === 'boolean') autoRenew = d.autoRenew;
          if (typeof d.autoRenewNoticeDays === 'number') autoRenewNoticeDays = d.autoRenewNoticeDays;
          if (Array.isArray(d.suggestedNodes)) {
            suggestedNodes = d.suggestedNodes.filter((n) => n && /^\d{4}-\d{2}-\d{2}$/.test(n.dueDate)).slice(0, 12);
          }
        } else {
          degraded = true;
        }
      } else {
        degraded = true;
      }

      suggestedNodes = buildAutoNodesForLedger({
        expiryDate,
        autoRenew,
        autoRenewNoticeDays,
        existingNodes: suggestedNodes,
      });

      return {
        title,
        contractType,
        counterpartyName: counterpartyName || '待核对相对方',
        amountCents,
        amountText,
        effectiveDate,
        expiryDate,
        autoRenew,
        autoRenewNoticeDays,
        suggestedNodes,
        chargedPoints,
        degraded,
      };
    },

    /** 更新台账与节点；标记 RENEWED/TERMINATED 时即时消警并支持顺手创建新续约台账 */
    async updateLedger(
      ctx: ScopedLegalCtx,
      ledgerId: LegalContractLedgerId,
      input: UpdateLegalLedgerBody,
    ): Promise<{ readonly ledger: LegalContractLedgerDto; readonly renewedCopy?: LegalContractLedgerDto }> {
      assertLedgerPermission(ctx);
      const todayCn = formatShanghaiDateKey();
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalLedgerRepository.findById(tx, ctx.tenantId, ledgerId),
      );
      if (!existing) throw AppError.notFound('合同履约台账不存在');
      assertLedgerRecordScope(ctx, existing.storeId);
      if (input.storeId !== undefined && ctx.role !== 'tenant_owner') {
        assertLedgerRecordScope(ctx, input.storeId);
      }

      const result = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const isClosing = input.status === 'RENEWED' || input.status === 'TERMINATED';
        const nextExpiry = input.expiryDate !== undefined ? input.expiryDate : existing.expiryDate;
        const nextAutoRenew = input.autoRenew !== undefined ? input.autoRenew : existing.autoRenew;
        const nextAutoRenewNoticeDays =
          input.autoRenewNoticeDays !== undefined ? input.autoRenewNoticeDays : existing.autoRenewNoticeDays;
        const scheduleChanged =
          input.expiryDate !== undefined ||
          input.autoRenew !== undefined ||
          input.autoRenewNoticeDays !== undefined;

        let nextNodes: LegalLedgerNodeRow[];
        if (input.nodes !== undefined) {
          nextNodes = await legalLedgerRepository.syncNodes(tx, ctx.tenantId, ledgerId, input.nodes);
        } else if (!isClosing && scheduleChanged) {
          // 补填或修改到期日/自动续约配置时，自动同步/补齐 CONTRACT_EXPIRY 与 AUTO_RENEW_NOTICE 节点，防止 PENDING_DATE 补日期后漏警
          const currentNodes = await legalLedgerRepository.listNodesByLedgerIds(tx, ctx.tenantId, [ledgerId]);
          const desiredPending: LegalLedgerNodeInput[] = [];
          for (const n of currentNodes) {
            if (n.status !== 'PENDING') continue;
            if (n.nodeType === 'CONTRACT_EXPIRY') {
              if (nextExpiry) {
                desiredPending.push({
                  id: n.id as LegalLedgerNodeId,
                  nodeType: n.nodeType,
                  label: n.label,
                  dueDate: nextExpiry,
                  amountCents: n.amountCents ?? null,
                });
              }
              continue;
            }
            if (n.nodeType === 'AUTO_RENEW_NOTICE') {
              if (nextExpiry && nextAutoRenew && nextAutoRenewNoticeDays && nextAutoRenewNoticeDays > 0) {
                desiredPending.push({
                  id: n.id as LegalLedgerNodeId,
                  nodeType: n.nodeType,
                  label: `自动续约解约通知截止（提前 ${nextAutoRenewNoticeDays} 天）`,
                  dueDate: addDaysToDateKey(nextExpiry, -nextAutoRenewNoticeDays),
                  amountCents: n.amountCents ?? null,
                });
              }
              continue;
            }
            desiredPending.push({
              id: n.id as LegalLedgerNodeId,
              nodeType: n.nodeType,
              label: n.label,
              dueDate: n.dueDate,
              amountCents: n.amountCents ?? null,
            });
          }
          const syncedDesired = buildAutoNodesForLedger({
            expiryDate: nextExpiry,
            autoRenew: nextAutoRenew,
            autoRenewNoticeDays: nextAutoRenewNoticeDays,
            existingNodes: desiredPending,
          });
          nextNodes = await legalLedgerRepository.syncNodes(tx, ctx.tenantId, ledgerId, syncedDesired);
        } else {
          nextNodes = await legalLedgerRepository.listNodesByLedgerIds(tx, ctx.tenantId, [ledgerId]);
        }

        if (isClosing) {
          await legalLedgerRepository.resolveAllPendingNodesForLedger(tx, ctx.tenantId, ledgerId, ctx.userId);
        }

        const refreshedNodes = isClosing
          ? await legalLedgerRepository.listNodesByLedgerIds(tx, ctx.tenantId, [ledgerId])
          : nextNodes;

        const nextStatus = computeLedgerStatus({
          currentStatus: input.status ?? existing.status,
          expiryDate: nextExpiry ?? null,
          nodes: refreshedNodes,
          todayCn,
        });

        const updated = (await legalLedgerRepository.updateLedger(tx, ctx.tenantId, ledgerId, {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.contractType !== undefined ? { contractType: input.contractType } : {}),
          ...(input.counterpartyName !== undefined ? { counterpartyName: input.counterpartyName } : {}),
          ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
          ...(input.amountCents !== undefined ? { amountCents: input.amountCents } : {}),
          ...(input.amountText !== undefined ? { amountText: input.amountText } : {}),
          ...(input.effectiveDate !== undefined ? { effectiveDate: input.effectiveDate } : {}),
          ...(input.expiryDate !== undefined ? { expiryDate: input.expiryDate } : {}),
          ...(input.autoRenew !== undefined ? { autoRenew: input.autoRenew } : {}),
          ...(input.autoRenewNoticeDays !== undefined ? { autoRenewNoticeDays: input.autoRenewNoticeDays } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          status: nextStatus,
        }))!;

        let renewedCopyRes: { readonly ledger: LegalContractLedgerRow; readonly nodes: LegalLedgerNodeRow[] } | undefined;
        if (input.status === 'RENEWED' && input.createRenewedCopy) {
          const copy = input.createRenewedCopy;
          const copyAutoRenew = copy.autoRenew ?? existing.autoRenew;
          const copyNoticeDays = copy.autoRenewNoticeDays ?? existing.autoRenewNoticeDays;
          const copyNodes = buildAutoNodesForLedger({
            expiryDate: copy.expiryDate ?? null,
            autoRenew: copyAutoRenew,
            autoRenewNoticeDays: copyNoticeDays,
            existingNodes: [],
          });
          renewedCopyRes = await legalLedgerRepository.createWithNodes(tx, ctx.tenantId, {
            id: IdFactory.legalContractLedger(),
            storeId: (existing.storeId as StoreId | null) ?? null,
            createdBy: ctx.userId,
            sourceType: 'MANUAL',
            sourceReviewId: null,
            sourceDraftId: null,
            renewedFromLedgerId: ledgerId,
            title: copy.title?.trim() || `${existing.title}（续约）`,
            contractType: existing.contractType,
            counterpartyName: existing.counterpartyName,
            amountCents: copy.amountCents ?? existing.amountCents ?? null,
            amountText: copy.amountText ?? existing.amountText ?? null,
            effectiveDate: copy.effectiveDate ?? null,
            expiryDate: copy.expiryDate ?? null,
            autoRenew: copyAutoRenew,
            autoRenewNoticeDays: copyNoticeDays ?? null,
            status: computeLedgerStatus({
              expiryDate: copy.expiryDate ?? null,
              nodes: copyNodes.map((n) => ({ status: 'PENDING', dueDate: n.dueDate })),
              todayCn,
            }),
            sourceFileIds: [],
            notes: `由台账「${existing.title}」续约衔接生成`,
            nodes: copyNodes,
          });
        }

        return { updated, refreshedNodes, renewedCopyRes };
      });

      await invalidateDashboardSnapshotCache(deps.redis, ctx.tenantId).catch(() => undefined);
      const storeNameMap = await loadStoreNameMap(ctx.tenantId);
      return {
        ledger: toLedgerDto(result.updated, result.refreshedNodes, storeNameMap, todayCn),
        renewedCopy: result.renewedCopyRes
          ? toLedgerDto(result.renewedCopyRes.ledger, result.renewedCopyRes.nodes, storeNameMap, todayCn)
          : undefined,
      };
    },

    /** 节点即时消警并自动重算台账状态 + 失效 908 驾驶舱快照缓存 */
    async resolveNode(
      ctx: ScopedLegalCtx,
      ledgerId: LegalContractLedgerId,
      nodeId: LegalLedgerNodeId,
      input: ResolveLegalLedgerNodeBody,
    ): Promise<LegalContractLedgerDto> {
      assertLedgerPermission(ctx);
      const todayCn = formatShanghaiDateKey();
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalLedgerRepository.findById(tx, ctx.tenantId, ledgerId),
      );
      if (!existing) throw AppError.notFound('合同履约台账不存在');
      assertLedgerRecordScope(ctx, existing.storeId);

      const { updated, nodes } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const resolved = await legalLedgerRepository.resolveNode(
          tx,
          ctx.tenantId,
          ledgerId,
          nodeId,
          input.action,
          ctx.userId,
        );
        if (!resolved) throw AppError.notFound('未找到该履约期限节点');
        const allNodes = await legalLedgerRepository.listNodesByLedgerIds(tx, ctx.tenantId, [ledgerId]);
        const nextStatus = computeLedgerStatus({
          currentStatus: existing.status,
          expiryDate: existing.expiryDate ?? null,
          nodes: allNodes,
          todayCn,
        });
        const nextLedger =
          nextStatus !== existing.status
            ? (await legalLedgerRepository.updateLedger(tx, ctx.tenantId, ledgerId, { status: nextStatus }))!
            : existing;
        return { updated: nextLedger, nodes: allNodes };
      });

      await invalidateDashboardSnapshotCache(deps.redis, ctx.tenantId).catch(() => undefined);
      const storeNameMap = await loadStoreNameMap(ctx.tenantId);
      return toLedgerDto(updated, nodes, storeNameMap, todayCn);
    },

    /** 软删除台账并复用 LEGAL_FILE_PURGE 异步物理销毁关联 COS 原件 */
    async softDeleteLedger(ctx: ScopedLegalCtx, ledgerId: LegalContractLedgerId): Promise<{ readonly deleted: true }> {
      assertLedgerPermission(ctx);
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalLedgerRepository.findById(tx, ctx.tenantId, ledgerId),
      );
      if (!existing) throw AppError.notFound('合同履约台账不存在');
      assertLedgerRecordScope(ctx, existing.storeId);

      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalLedgerRepository.softDelete(tx, ctx.tenantId, ledgerId),
      );

      const fileIds = (existing.sourceFileIds ?? []) as FileId[];
      if (fileIds.length > 0) {
        if (deps.asyncJobs) {
          await deps.asyncJobs.enqueueFilePurge({
            tenantId: ctx.tenantId,
            traceId: ctx.traceId,
            entityId: ledgerId,
            fileIds,
          });
        } else if (deps.fileStorage) {
          await deps.fileStorage.purgeFiles(ctx.tenantId, fileIds).catch(() => undefined);
        }
      }

      await invalidateDashboardSnapshotCache(deps.redis, ctx.tenantId).catch(() => undefined);
      return { deleted: true };
    },

    /** PC 端客诉急救与研判详情弹窗查询（运营 403，店长限本门店） */
    async getDisputeDetail(ctx: ScopedLegalCtx, disputeId: LegalDisputeCaseId): Promise<LegalDisputeDetailDto> {
      assertLedgerPermission(ctx);
      const [row, storeNameMap] = await Promise.all([
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalDisputeCaseRepository.findById(tx, ctx.tenantId, disputeId),
        ),
        loadStoreNameMap(ctx.tenantId),
      ]);
      if (!row) throw AppError.notFound('客诉研判记录不存在');
      if (row.caseType === 'LABOR_DISMISS' && ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('员工辞退赔偿与解除合同纠纷仅限企业主理人查看');
      }
      assertLedgerRecordScope(ctx, row.storeId);

      const facts = row.facts ?? {};
      const factSummary = String(facts.customerMessage ?? facts.summary ?? row.title);
      return {
        id: row.id as LegalDisputeCaseId,
        caseType: row.caseType,
        status: row.status,
        sourceChannel: row.sourceChannel,
        storeId: (row.storeId as StoreId | null) ?? null,
        storeName: row.storeId ? (storeNameMap.get(row.storeId) ?? '已归档门店') : '总部级',
        customerName: row.customerName ?? '企微客户',
        title: row.title,
        city: row.city ?? null,
        factSummary,
        riskAssessment: row.playbookPayload.riskAssessment,
        safeScripts: row.playbookPayload.safeScripts,
        forbiddenPhrases: row.playbookPayload.forbiddenPhrases,
        evidenceChecklist: row.playbookPayload.evidenceChecklist,
        resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      };
    },

    /** 标记客诉研判已妥善处理并即时失效 908 驾驶舱快照缓存 */
    async resolveDispute(
      ctx: ScopedLegalCtx,
      disputeId: LegalDisputeCaseId,
      input: ResolveLegalDisputeBody,
    ): Promise<LegalDisputeDetailDto> {
      assertLedgerPermission(ctx);
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalDisputeCaseRepository.findById(tx, ctx.tenantId, disputeId),
      );
      if (!existing) throw AppError.notFound('客诉研判记录不存在');
      if (existing.caseType === 'LABOR_DISMISS' && ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('员工辞退赔偿与解除合同纠纷仅限企业主理人处理');
      }
      assertLedgerRecordScope(ctx, existing.storeId);

      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalDisputeCaseRepository.markResolved(tx, ctx.tenantId, disputeId, ctx.userId, input.resolutionNote),
      );
      await invalidateDashboardSnapshotCache(deps.redis, ctx.tenantId).catch(() => undefined);
      return this.getDisputeDetail(ctx, disputeId);
    },
  };
}

export type ContractLedgerService = ReturnType<typeof createContractLedgerService>;
