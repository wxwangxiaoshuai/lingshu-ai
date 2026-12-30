import {
  AppError,
  IdFactory,
  LEGAL_COPY,
  type LegalCompanyCheckId,
  type LegalCompanyRiskLevel,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import {
  legalCompanyCheckRepository,
  withTenantTransaction,
  type LegalCompanyCheckRow,
  type LingShuDb,
} from '@lingshu/db';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import {
  evaluateCompanyRisk,
  type CompanyRiskEvaluationInput,
} from '../domain/company-risk-scorer.js';
import { assertLegalPrecheckCredits } from '../domain/credit-precheck.js';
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
      readonly chargedPoints: number;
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
 * 905/903 签约合作方工商与司法风控背调服务（全站统一按量计费收口）：
 * - 自然人直接跳过企查查并落库核对清单（0 积分）；
 * - 非自然人发起核查前执行最前置只读积分余额预检；
 * - 彻底移除 cacheFreeUntil 24h 免费重查跳过：只要发起工具调用，由 PlatformConnectorInvoker 按工具 meterKey 结算（命中 24h 缓存仍正常扣分，仅降级/失败 0 扣分）；查看历史档案纯读库仍 0 积分。
 */
export function createCounterpartyRiskService(deps: {
  readonly db: LingShuDb;
  readonly invoker: PlatformConnectorInvokerPort;
  readonly creditQuery?: Pick<CreditQueryPort, 'getSpendableSummary'>;
}) {
  return {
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
        readonly idempotencyKey?: string;
      },
    ): Promise<CounterpartyCheckOutcome> {
      const normalizedName = input.companyName.trim();
      if (!normalizedName) {
        throw AppError.validation({ companyName: ['请输入签约对方企业全称或姓名'] });
      }

      const isNaturalPerson = input.isNaturalPersonHint || isLikelyNaturalPerson(normalizedName);
      const cacheFreeUntil = new Date();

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
        return { status: 'RESOLVED', record, autoClauseAdvices: [], cacheFreeHit: false, chargedPoints: 0 };
      }

      // 2. 最前置只读积分余额预检
      await assertLegalPrecheckCredits(deps.creditQuery, ctx, 1);

      // 3. 调度企查查 MCP（由 PlatformConnectorInvoker 按工具 meterKey 独立结算，命中 24h 缓存正常扣分）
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
      });

      if (!qccRes.ok) {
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
            cacheFreeUntil,
          }),
        );
        return { status: 'RESOLVED', record: degradedRow, autoClauseAdvices: [], cacheFreeHit: false, chargedPoints: 0 };
      }

      let chargedPoints = qccRes.chargedPoints ?? 0;
      const parsed = parseQccSearchPayload(qccRes.data);
      if (!parsed.exactMatch && parsed.candidates.length > 0) {
        return { status: 'AMBIGUOUS', candidates: parsed.candidates };
      }

      const rawCompany = parsed.exactMatch ?? {};
      // 4. 加盟/品牌授权场景按需触发 qcc-ipr 商标 3 维核验（独立按 mcp.qcc.qcc_ipr 计费）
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
        });
        if (iprRes.ok && iprRes.data) {
          chargedPoints += iprRes.chargedPoints ?? 0;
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
        chargedPoints,
      };
    },

    async getById(ctx: TenantContext, checkId: LegalCompanyCheckId): Promise<LegalCompanyCheckRow | null> {
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalCompanyCheckRepository.findById(tx, ctx.tenantId, checkId),
      );
    },
  };
}

export type CounterpartyRiskService = ReturnType<typeof createCounterpartyRiskService>;
