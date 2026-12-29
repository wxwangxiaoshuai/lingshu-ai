import {
  AppError,
  IdFactory,
  LEGAL_COPY,
  LEGAL_METER_KEYS,
  type LegalCompanyCheckId,
  type LegalCompanyRiskLevel,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import {
  legalCompanyCheckRepository,
  legalTrialQuotaRepository,
  withTenantTransaction,
  type LegalCompanyCheckRow,
  type LingShuDb,
} from '@lingshu/db';
import type { MeteringService } from '../../catalog-pricing/index.js';
import {
  evaluateCompanyRisk,
  type CompanyRiskEvaluationInput,
} from '../domain/company-risk-scorer.js';
import {
  isLikelyNaturalPerson,
  NATURAL_PERSON_CHECKLIST,
} from '../domain/entity-classifier.js';
import type { PlatformConnectorInvokerPort } from '../ports.js';

export interface CounterpartyCandidate {
  readonly name: string;
  readonly creditCode?: string;
  readonly regStatus?: string;
  readonly legalRep?: string;
}

export type CounterpartyCheckOutcome =
  | {
      readonly status: 'RESOLVED';
      readonly record: LegalCompanyCheckRow;
      readonly autoClauseAdvices: string[];
      readonly cacheFreeHit: boolean;
    }
  | {
      readonly status: 'AMBIGUOUS';
      readonly candidates: CounterpartyCandidate[];
    };

/** 从企查查 MCP 返回载荷中提取候选企业或标准风控输入 */
function parseQccSearchPayload(data: unknown): {
  exactMatch?: Record<string, unknown>;
  candidates: CounterpartyCandidate[];
} {
  if (!data || typeof data !== 'object') return { candidates: [] };
  const obj = data as Record<string, unknown>;
  if (Array.isArray(obj.candidates)) {
    const candidates = (obj.candidates as Array<Record<string, unknown>>)
      .slice(0, 3)
      .map((c) => ({
        name: String(c.name ?? c.companyName ?? '').trim(),
        creditCode: c.creditCode ? String(c.creditCode) : undefined,
        regStatus: c.regStatus ? String(c.regStatus) : undefined,
        legalRep: c.legalRep ? String(c.legalRep) : undefined,
      }))
      .filter((c) => c.name.length > 0);
    if (obj.exactMatch && typeof obj.exactMatch === 'object') {
      return { exactMatch: obj.exactMatch as Record<string, unknown>, candidates };
    }
    return { candidates };
  }
  if (typeof obj.companyName === 'string' || typeof obj.regStatus === 'string') {
    return { exactMatch: obj, candidates: [] };
  }
  return { candidates: [] };
}

function toRiskInput(
  raw: Record<string, unknown>,
  trademark?: CompanyRiskEvaluationInput['trademarkCheck'],
): CompanyRiskEvaluationInput {
  return {
    regStatus: String(raw.regStatus ?? '存续'),
    establishedMonths: Number(raw.establishedMonths ?? 24),
    paidInCapitalYuan: Number(raw.paidInCapitalYuan ?? 0),
    insuredCount: raw.insuredCount === null || raw.insuredCount === undefined ? null : Number(raw.insuredCount),
    inAbnormalList: Boolean(raw.inAbnormalList),
    isDishonestExecutor: Boolean(raw.isDishonestExecutor),
    isHighConsumptionLimited: Boolean(raw.isHighConsumptionLimited),
    majorExecutionAmountYuan: Number(raw.majorExecutionAmountYuan ?? 0),
    equityFrozenOrPledged: Boolean(raw.equityFrozenOrPledged),
    recentLegalRepChanges6m: Number(raw.recentLegalRepChanges6m ?? 0),
    trademarkCheck: trademark,
  };
}

/**
 * 905 签约合作方工商与司法风控背调服务（企查查 MCP 适配）
 */
export function createCounterpartyRiskService(deps: {
  readonly db: LingShuDb;
  readonly invoker: PlatformConnectorInvokerPort;
  readonly meteringService?: MeteringService;
}) {
  return {
    /**
     * 执行合作方核验：
     * - 自然人直接跳过企查查并落库核对清单（0 积分）；
     * - 非强制刷新时优先命中同租户 24h 免费回看（0 积分）；
     * - 独立发起且需扣费时，最前置校验 TRIAL 配额或 985 积分余额；
     * - 企查查不可用/超时返回 UNVERIFIED 降级档案，不阻塞合同审查主流程。
     */
    async checkCounterparty(
      ctx: TenantContext,
      input: {
        readonly companyName: string;
        readonly creditCode?: string | null;
        readonly storeId?: StoreId | null;
        readonly isNaturalPersonHint?: boolean;
        readonly enableTrademarkCheck?: boolean;
        readonly brandName?: string;
        readonly forceRefresh?: boolean;
        readonly billingMode: 'SKIP_BY_PARENT' | 'INDEPENDENT';
        readonly idempotencyKey?: string;
      },
    ): Promise<CounterpartyCheckOutcome> {
      const normalizedName = input.companyName.trim();
      if (!normalizedName) {
        throw AppError.validation({ companyName: ['请输入签约对方企业全称或姓名'] });
      }

      const isNaturalPerson = input.isNaturalPersonHint || isLikelyNaturalPerson(normalizedName);
      const cacheFreeUntil = new Date(Date.now() + 24 * 60 * 60 * 1000);

      // 1. 自然人直接跳过企查查（0 误报、0 积分）
      if (isNaturalPerson) {
        const record = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalCompanyCheckRepository.create(tx, ctx.tenantId, {
            id: IdFactory.legalCompanyCheck(),
            storeId: input.storeId ?? ctx.storeId ?? null,
            createdBy: ctx.userId,
            companyName: normalizedName,
            isNaturalPerson: true,
            riskLevel: 'GREEN',
            riskSnapshot: { entityType: 'NATURAL_PERSON', checklist: NATURAL_PERSON_CHECKLIST },
            triggers: [],
            suggestedTerms: [...NATURAL_PERSON_CHECKLIST],
            degraded: false,
            chargedPoints: 0,
            cacheFreeUntil,
          }),
        );
        return { status: 'RESOLVED', record, autoClauseAdvices: [], cacheFreeHit: false };
      }

      // 2. 同租户 24 小时免费回看（非强制刷新）
      if (!input.forceRefresh) {
        const cached = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalCompanyCheckRepository.findRecentFreeCache(tx, ctx.tenantId, normalizedName),
        );
        if (cached && (!input.enableTrademarkCheck || cached.trademarkChecked)) {
          return { status: 'RESOLVED', record: cached, autoClauseAdvices: [], cacheFreeHit: true };
        }
      }

      // 3. 独立背调模式：最前置预检并冻结（TRIAL 优先消耗 2 次免费配额，付费版走 985 积分）
      let holdId: string | null = null;
      let usedTrialQuota = false;
      let chargedPoints = 0;

      if (input.billingMode === 'INDEPENDENT' && deps.meteringService) {
        if (ctx.entitlements?.planCode === 'TRIAL') {
          const trialRes = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalTrialQuotaRepository.tryConsumeOne(tx, ctx.tenantId, LEGAL_METER_KEYS.COMPANY_RISK_CHECK),
          );
          usedTrialQuota = trialRes.consumed;
        }
        if (!usedTrialQuota) {
          const holdRes = await deps.meteringService.estimateAndHold(ctx, {
            meterKey: LEGAL_METER_KEYS.COMPANY_RISK_CHECK,
            estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
            idempotencyKey: input.idempotencyKey ?? `legal_qcc:${ctx.tenantId}:${normalizedName}:${Date.now()}`,
          });
          holdId = holdRes.holdId;
        }
      }

      try {
        // 4. 调度企查查 MCP（强制刷新时传 cacheTtlSeconds: 0 绕过 24h 平台缓存）
        const qccRes = await deps.invoker.invoke<unknown>({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          traceId: ctx.traceId,
          connectorSlug: 'qcc_mcp',
          toolName: 'get_company_risk',
          args: {
            companyName: normalizedName,
            creditCode: input.creditCode ?? '',
          },
          cacheTtlSeconds: input.forceRefresh ? 0 : 86_400,
          timeoutMs: 10_000,
          billingMode: input.billingMode,
        });

        // 企查查未配置/熔断/超时：降级返回 UNVERIFIED 并退还独立预冻结积分
        if (!qccRes.ok) {
          if (holdId && deps.meteringService) {
            await deps.meteringService
              .releaseHold(ctx, { holdId: holdId as never, failureReason: qccRes.reason })
              .catch(() => undefined);
          }
          if (usedTrialQuota) {
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              legalTrialQuotaRepository.rollbackOne(tx, ctx.tenantId, LEGAL_METER_KEYS.COMPANY_RISK_CHECK),
            ).catch(() => undefined);
          }
          const degradedRow = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalCompanyCheckRepository.create(tx, ctx.tenantId, {
              id: IdFactory.legalCompanyCheck(),
              storeId: input.storeId ?? ctx.storeId ?? null,
              createdBy: ctx.userId,
              companyName: normalizedName,
              creditCode: input.creditCode ?? null,
              isNaturalPerson: false,
              riskLevel: 'UNVERIFIED',
              riskSnapshot: { reason: qccRes.reason, message: LEGAL_COPY.COMPANY_DEGRADED },
              triggers: [],
              suggestedTerms: ['上游工商核验服务暂时繁忙，建议先在国家企业信用信息公示系统人工核对对方营业执照与失信状态。'],
              degraded: true,
              chargedPoints: 0,
              cacheFreeUntil: new Date(),
            }),
          );
          return { status: 'RESOLVED', record: degradedRow, autoClauseAdvices: [], cacheFreeHit: false };
        }

        const parsed = parseQccSearchPayload(qccRes.data);
        // 简称模糊未命中精准企业但有候选列表 → 返回 AMBIGUOUS 供前端 3 选 1
        if (!parsed.exactMatch && parsed.candidates.length > 0) {
          if (holdId && deps.meteringService) {
            await deps.meteringService
              .releaseHold(ctx, { holdId: holdId as never, failureReason: 'AMBIGUOUS_COUNTERPARTY', forceCancel: true })
              .catch(() => undefined);
          }
          if (usedTrialQuota) {
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              legalTrialQuotaRepository.rollbackOne(tx, ctx.tenantId, LEGAL_METER_KEYS.COMPANY_RISK_CHECK),
            ).catch(() => undefined);
          }
          return { status: 'AMBIGUOUS', candidates: parsed.candidates };
        }

        const rawCompany = parsed.exactMatch ?? {};
        // 5. 加盟/品牌授权场景按需触发 qcc-ipr 商标 3 维核验
        let trademarkCheck: CompanyRiskEvaluationInput['trademarkCheck'] | undefined;
        let trademarkSummary: LegalCompanyCheckRow['trademarkSummary'] = null;
        if (input.enableTrademarkCheck) {
          const iprRes = await deps.invoker.invoke<Record<string, unknown>>({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            traceId: ctx.traceId,
            connectorSlug: 'qcc_mcp',
            toolName: 'qcc-ipr',
            args: { companyName: normalizedName, brandName: input.brandName ?? normalizedName },
            cacheTtlSeconds: input.forceRefresh ? 0 : 86_400,
            timeoutMs: 10_000,
            billingMode: 'SKIP_BY_PARENT',
          });
          if (iprRes.ok && iprRes.data) {
            const tmStatus = (iprRes.data.status as 'REGISTERED' | 'PENDING' | 'REJECTED' | 'INVALID' | 'NOT_FOUND') ?? 'NOT_FOUND';
            trademarkCheck = {
              checked: true,
              status: tmStatus,
              classMatched: Boolean(iprRes.data.classMatched),
              holderMatchesCounterparty: Boolean(iprRes.data.holderMatchesCounterparty),
            };
            trademarkSummary = {
              status: tmStatus,
              classMatched: trademarkCheck.classMatched,
              holderMatchesCounterparty: trademarkCheck.holderMatchesCounterparty,
              notes: iprRes.data.notes ? String(iprRes.data.notes) : undefined,
            };
          }
        }

        const evalRes = evaluateCompanyRisk(toRiskInput(rawCompany, trademarkCheck));

        if (holdId && deps.meteringService) {
          const settled = await deps.meteringService.settleCommit(ctx, {
            holdId: holdId as never,
            actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
          });
          chargedPoints = settled.actualPoints;
        }

        const record = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalCompanyCheckRepository.create(tx, ctx.tenantId, {
            id: IdFactory.legalCompanyCheck(),
            storeId: input.storeId ?? ctx.storeId ?? null,
            createdBy: ctx.userId,
            companyName: String(rawCompany.companyName ?? normalizedName),
            creditCode: rawCompany.creditCode ? String(rawCompany.creditCode) : (input.creditCode ?? null),
            isNaturalPerson: false,
            riskLevel: evalRes.riskLevel as LegalCompanyRiskLevel,
            trademarkChecked: Boolean(trademarkCheck?.checked),
            trademarkSummary,
            riskSnapshot: rawCompany,
            triggers: evalRes.triggers,
            suggestedTerms: evalRes.suggestedTerms,
            degraded: false,
            chargedPoints,
            cacheFreeUntil,
          }),
        );

        return {
          status: 'RESOLVED',
          record,
          autoClauseAdvices: evalRes.autoClauseAdvices,
          cacheFreeHit: false,
        };
      } catch (err) {
        if (holdId && deps.meteringService) {
          await deps.meteringService
            .releaseHold(ctx, { holdId: holdId as never, failureReason: 'COMPANY_CHECK_ERROR' })
            .catch(() => undefined);
        }
        if (usedTrialQuota) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalTrialQuotaRepository.rollbackOne(tx, ctx.tenantId, LEGAL_METER_KEYS.COMPANY_RISK_CHECK),
          ).catch(() => undefined);
        }
        throw err;
      }
    },

    async getById(ctx: TenantContext, checkId: LegalCompanyCheckId): Promise<LegalCompanyCheckRow | null> {
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalCompanyCheckRepository.findById(tx, ctx.tenantId, checkId),
      );
    },
  };
}

export type CounterpartyRiskService = ReturnType<typeof createCounterpartyRiskService>;
