# 905 供评审代码设计附录（CODE_DESIGN）

> 关联主文：[TECH_DESIGN.md](TECH_DESIGN.md)（v1.1） | 状态：修订版设计示意（已对齐真实代码底座契约，尚未写入生产源码）

本文档承载 Feature 905 跨模块的核心类型契约、纯领域算法、状态机不变量与 UI 组件边界骨架，避免主文过度冗长。所有代码片段均为**设计示意（未运行、未落盘生产源码）**，不包含外围样板。

---

## 1. 共享契约与权限（`packages/shared`）

**拟修改文件**：`packages/shared/src/permissions.ts`、`packages/shared/src/a2ui-actions.ts`、`packages/shared/src/a2ui-catalog.ts`、`packages/shared/src/capability.ts`

```ts
// [设计示意] packages/shared/src/permissions.ts（增量片段）
export const LEGAL_PERMISSION_CODES = [
  'legal.marketing.audit',   // 营销图文深审、留痕查看、企业词库只读与试跑、基础客诉话术
  'legal.contract.review',   // 合同审查/防篡改/背调、门店客诉、入职考勤常识、删本人本门店记录
  'legal.sensitive.manage',  // 全租户法务档案管理与任意删除、辞退/降薪/赔偿测算与解除协议
] as const;

// ROLE_PERMISSIONS 增量映射：
// - tenant_owner:   [...existing, 'legal.marketing.audit', 'legal.contract.review', 'legal.sensitive.manage']
// - store_manager:  [...existing, 'legal.marketing.audit', 'legal.contract.review']
// - store_operator: [...existing, 'legal.marketing.audit']
```

```ts
// [设计示意] packages/shared/src/a2ui-actions.ts（增量片段）
// 1) ALLOWED_MERCHANT_ROUTE_PREFIXES 追加：'/legal'
// 2) LIQUID_INSPECT_MODAL_KINDS 追加：
export const LEGAL_INSPECT_MODAL_KINDS = [
  'legal_contract_review',
  'legal_company_risk',
  'legal_citation_detail',
  'legal_push_words_confirm',
] as const;

// 3) A2UI_DIRECT_API_KEYS 追加：
export const LEGAL_DIRECT_API_KEYS = [
  'legal.export_docx',
  'legal.export_case_docx',
  'legal.export_lawyer_pack',
  'legal.company_refresh',
  'legal.marketing_push_words',
] as const;
```

> **审查关注点**：确认 `store_operator` 仅拥有 `legal.marketing.audit`，既可只读查看 980 企业词库与试跑，又无法通过任意 API 或 `sys_legal` 工具触碰合同、背调与辞退测算。

---

## 2. 平台内置连接器调度器与端口解耦

**拟新增文件**：
- `packages/core-domains/src/legal/ports.ts`（定义出站端口，**彻底消除 `core-domains ↔ capability-hub` 循环依赖**）
- `packages/capability-hub/src/services/platform-connector-invoker.service.ts`（实现端口，由顶层应用 `apps/api` / `apps/job-worker` / `apps/agent-worker` 装配注入）

**复用依赖**：`capabilityConnectorRepository`（`findSystemInternalBySlugPlatform`、`listVisibleInTenant` 等全路径 `MARKETPLACE` 过滤）、`capabilityCredentialRepository`、`capabilityAuditRepository`、`createResilienceExecutor`（`ResilienceExecutor`）、`callMcpTool`、`executeHttpBridgeTool`、`decryptCredentialPayload`、`PLATFORM_TENANT_ID`

```ts
// [设计示意] packages/core-domains/src/legal/ports.ts（零外部包反向依赖）
export interface PlatformInvokeInput {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly traceId: string;
  readonly connectorSlug: 'pkulaw_mcp' | 'qcc_mcp' | string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly cacheTtlSeconds?: number; // 默认 86400 (24h)；传 0 跳过缓存（如强制刷新工商）
  readonly timeoutMs?: number;       // 默认 10_000
  readonly billingMode: 'SKIP_BY_PARENT' | 'INDEPENDENT';
}

export type PlatformInvokeResult<T = unknown> =
  | { readonly ok: true; readonly data: T; readonly cacheHit: boolean; readonly durationMs: number; readonly estimatedCostMicros: number }
  | { readonly ok: false; readonly degraded: true; readonly reason: 'NOT_CONFIGURED' | 'CIRCUIT_OPEN' | 'TIMEOUT' | 'UPSTREAM_ERROR'; readonly message: string };

export interface PlatformConnectorInvokerPort {
  invoke<T = unknown>(input: PlatformInvokeInput): Promise<PlatformInvokeResult<T>>;
}
```

```ts
// [设计示意] packages/capability-hub/src/services/platform-connector-invoker.service.ts
export function createPlatformConnectorInvoker(deps: {
  db: DbPool;
  redis: RedisClient;
  resilience: ResilienceExecutor; // 直接复用既有 createResilienceExecutor(redis)
  logger: Logger;
  mcpCaller: typeof callMcpTool;
  httpCaller: typeof executeHttpBridgeTool;
}): PlatformConnectorInvokerPort {
  return {
    async invoke<T>(input: PlatformInvokeInput): Promise<PlatformInvokeResult<T>> {
      const startedAt = Date.now();
      const cacheKey = buildCanonicalCacheKey(input.connectorSlug, input.toolName, input.args);
      const ttl = input.cacheTtlSeconds ?? 86_400;

      // 1. 优先命中 24h 平台级脱敏缓存（0 上游成本，写 cacheHit=true 审计供 7d 命中率统计）
      if (ttl > 0) {
        const cached = await deps.redis.get(cacheKey);
        if (cached) {
          const durationMs = Date.now() - startedAt;
          await recordAuditSafe(deps, input, {
            status: 'SUCCESS',
            cacheHit: true,
            estimatedCostMicros: 0,
            durationMs,
          });
          return { ok: true, data: JSON.parse(cached) as T, cacheHit: true, durationMs, estimatedCostMicros: 0 };
        }
      }

      // 2. 查 PLATFORM + SYSTEM_INTERNAL 连接器（平台事务只读配置，不接触租户业务表）
      const connector = await withPlatformAdminTransaction(deps.db, (tx) =>
        capabilityConnectorRepository.findSystemInternalBySlugPlatform(tx, input.connectorSlug),
      );
      if (!connector || connector.status !== 'ACTIVE') {
        return { ok: false, degraded: true, reason: 'NOT_CONFIGURED', message: '平台内置连接器未启用' };
      }

      // 3. 解密 PLATFORM_SHARED 凭证，事务外经既有 ResilienceExecutor 执行超时与熔断保护
      try {
        const secret = await resolvePlatformSharedCredential(deps.db, connector);
        const raw = await deps.resilience.execute({
          tenantId: PLATFORM_TENANT_ID,
          connectorId: connector.id,
          timeoutMs: input.timeoutMs ?? 10_000,
          fn: (signal) => dispatchTransport(connector, secret, input.toolName, input.args, deps, signal),
        });
        const estimatedCostMicros = resolveConnectorToolCostMicros(connector, input.toolName);
        if (ttl > 0) {
          await deps.redis.set(cacheKey, JSON.stringify(raw), 'EX', ttl);
        }
        const durationMs = Date.now() - startedAt;
        await recordAuditSafe(deps, input, {
          status: 'SUCCESS',
          cacheHit: false,
          estimatedCostMicros,
          durationMs,
        });
        return { ok: true, data: raw as T, cacheHit: false, durationMs, estimatedCostMicros };
      } catch (err) {
        const durationMs = Date.now() - startedAt;
        const isCircuitOpen = err instanceof AppError && err.code === 'CONNECTOR_CIRCUIT_OPEN';
        const isTimeout = !isCircuitOpen && isTimeoutError(err);
        // 严格对齐 packages/shared/src/capability.ts CONNECTOR_AUDIT_STATUSES（无 'ERROR'）
        const auditStatus: ConnectorAuditStatus = isCircuitOpen ? 'CIRCUIT_OPEN' : isTimeout ? 'TIMEOUT' : 'FAILED';
        await recordAuditSafe(deps, input, {
          status: auditStatus,
          cacheHit: false,
          estimatedCostMicros: 0,
          durationMs,
          errorCode: extractErrorCode(err),
        });
        return {
          ok: false,
          degraded: true,
          reason: isCircuitOpen ? 'CIRCUIT_OPEN' : isTimeout ? 'TIMEOUT' : 'UPSTREAM_ERROR',
          message: isCircuitOpen ? '上游通道熔断中' : isTimeout ? '上游检索超时' : '上游服务异常',
        };
      }
    },
  };
}
```

> **审查关注点**：① `core-domains` 仅依赖自身 `PlatformConnectorInvokerPort`，杜绝包循环依赖；② 复用 `ResilienceExecutor`（`tenantId: PLATFORM_TENANT_ID`），与管理端熔断共用同一 Redis 键 `${cbKey}:open`；③ 审计错误态严格使用 `'FAILED' | 'TIMEOUT' | 'CIRCUIT_OPEN'` 并记录 `cacheHit` 与 `estimatedCostMicros`。

---

## 3. 双核适配纯领域逻辑（`packages/core-domains`）

**拟新增文件**：`packages/core-domains/src/legal/domain/citation-sanitizer.ts`、`packages/core-domains/src/legal/domain/company-risk-scorer.ts`

```ts
// [设计示意] 正文/法源结构化分离与零幻觉防残句纯函数（零 I/O，100% 单元测试覆盖）
export interface RawModelFinding {
  clauseId: string;
  severity: 'REDLINE' | 'NEGOTIABLE' | 'MISSING';
  explanation: string;          // 要求 LLM 仅输出白话业务解释，不内嵌 [法:N]
  citationKeys: string[];       // 模型声称引用的 key，如 ['law_1', 'case_2']
  assertsStatutoryRule: boolean; // 是否声称“法定无效/法定赔偿/行政罚款”
  suggestedText: string;
  negotiationScript: string;
}

export interface VerifiedLegalCitation {
  key: string;                  // 'law_1' | 'case_1' | 'penalty_1' | 'company_1'
  kind: 'law' | 'case' | 'penalty' | 'company';
  badgeLabel: string;           // '法:1' | '案:1' | '罚:1' | '企:1'
  title: string;
  excerpt: string;
  effectiveStatus?: 'EFFECTIVE' | 'REPEALED';
}

export function sanitizeFindingCitations(
  raw: RawModelFinding,
  verifiedRegistry: ReadonlyMap<string, VerifiedLegalCitation>,
) {
  // 1. 防御性剥离 LLM 偶发偷塞进正文的裸标记，杜绝残句与空泡泡
  const cleanExplanation = raw.explanation
    .replace(/[\[【](法|案|罚|企)[:：]\d+[\]】]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // 2. 严格白名单交集 + 强制现行有效核验
  const verifiedCitations = raw.citationKeys
    .map((k) => verifiedRegistry.get(k))
    .filter((c): c is VerifiedLegalCitation => {
      if (!c) return false;
      if (c.kind === 'law' && c.effectiveStatus !== 'EFFECTIVE') return false;
      return true;
    });

  // 3. 证据等级兜底：声称法定强制规则但未命中任何有效法条 → 降级标注实务谈判建议
  const hasEffectiveLaw = verifiedCitations.some((c) => c.kind === 'law');
  const evidenceLevel: 'STATUTORY_VERIFIED' | 'PRACTICE_SUGGESTION' =
    raw.assertsStatutoryRule && !hasEffectiveLaw ? 'PRACTICE_SUGGESTION' : 'STATUTORY_VERIFIED';

  return {
    ...raw,
    explanation: cleanExplanation,
    verifiedCitations,
    evidenceLevel,
  };
}
```

```ts
// [设计示意] 企查查防小微误杀组合风控引擎 + 加盟商标 3 维核验（纯函数）
export function evaluateCompanyRisk(input: {
  regStatus: string;            // 存续 / 在业 / 吊销 / 注销
  establishedMonths: number;
  paidInCapitalYuan: number;
  insuredCount: number | null;
  inAbnormalList: boolean;
  isDishonestExecutor: boolean; // 失信被执行人（老赖）
  isHighConsumptionLimited: boolean;
  majorExecutionAmountYuan: number;
  equityFrozenOrPledged: boolean;
  recentLegalRepChanges6m: number;
  trademarkCheck?: {
    checked: boolean;
    status: 'REGISTERED' | 'PENDING' | 'REJECTED' | 'INVALID' | 'NOT_FOUND';
    classMatched: boolean;
    holderMatchesCounterparty: boolean;
  };
}): { riskLevel: 'RED' | 'YELLOW' | 'GREEN'; triggers: string[]; autoClauseAdvices: string[] } {
  const triggers: string[] = [];
  const autoClauseAdvices: string[] = [];

  // 红灯高危（一票否决）
  if (/吊销|注销/.test(input.regStatus)) triggers.push('企业已吊销或注销，不具备合法履约主体资格');
  if (input.isDishonestExecutor) triggers.push('已被列入失信被执行人（老赖）名单');
  if (input.isHighConsumptionLimited) triggers.push('法定代表人或企业被限制高消费');
  if (input.majorExecutionAmountYuan >= 500_000) triggers.push('存在大额被执行标的');
  if (triggers.length > 0) {
    autoClauseAdvices.push('建议暂缓预付款，或要求法定代表人/实控人签署个人连带保证责任条款');
    return { riskLevel: 'RED', triggers, autoClauseAdvices };
  }

  // 黄灯提醒：空壳组合特征（严禁单因实缴为 0 误杀存续多年的正常小微/个体户）
  const isShellCombo =
    input.paidInCapitalYuan === 0 &&
    (input.establishedMonths < 12 || input.insuredCount === 0 || input.inAbnormalList);
  if (isShellCombo) triggers.push('实缴资本为 0 且存在成立不足 1 年/零参保/经营异常等空壳组合特征');
  if (input.equityFrozenOrPledged) triggers.push('存在股权冻结或高比例质押');
  if (input.recentLegalRepChanges6m >= 2) triggers.push('近 6 个月频繁变更法定代表人');

  // 加盟/品牌授权商标 3 维核验
  if (input.trademarkCheck?.checked) {
    if (input.trademarkCheck.status !== 'REGISTERED') triggers.push('授权商标尚未核准注册或已失效');
    if (!input.trademarkCheck.classMatched) triggers.push('商标核定类别与当前加盟经营行业不匹配');
    if (!input.trademarkCheck.holderMatchesCounterparty) {
      triggers.push('商标权利人与签约公司不一致');
      autoClauseAdvices.push('须在合同附件补充商标权利人出具的正式《品牌独占/转授权书》');
    }
  }

  return {
    riskLevel: triggers.length > 0 ? 'YELLOW' : 'GREEN',
    triggers,
    autoClauseAdvices,
  };
}
```

---

## 4. 合同深审异步状态机、行级防越权与折后阶段实耗结算

**拟新增文件**：`apps/job-worker/src/handlers/legal-contract-review.handler.ts`、`packages/core-domains/src/legal/domain/access-guard.ts`、`packages/core-domains/src/legal/services/contract-review.service.ts`

```ts
// [设计示意] 统一单记录行级门店防越权守卫（packages/core-domains/src/legal/domain/access-guard.ts）
export function assertLegalRecordAccess(
  ctx: TenantContext,
  record: { readonly storeId: string | null; readonly createdBy: string },
  action: 'READ' | 'WRITE' | 'DELETE',
): void {
  if (ctx.role === 'tenant_owner') return;
  if (ctx.role === 'store_manager') {
    const inStoreScope = record.storeId
      ? ctx.storeIds.includes(record.storeId)
      : record.createdBy === ctx.userId;
    if (!inStoreScope) {
      throw AppError.forbidden('无权访问其他门店的法务档案');
    }
    if (action === 'DELETE' && record.createdBy !== ctx.userId) {
      throw AppError.forbidden('店长仅可删除本人发起的本门店法务记录');
    }
    return;
  }
  throw AppError.forbidden('当前角色无权访问该法务资源');
}
```

```ts
// [设计示意] 折后阶段实耗结算不变量（严格对齐 985 MeteringService.settleAggregatedCommit / releaseHold）
function computeCancelledPoints(row: {
  readonly isTrialFree: boolean;
  readonly billingStage: 'NONE' | 'QCC_DONE' | 'REVIEW_STARTED';
  readonly heldPoints: number;     // estimateAndHold 返回的真实折后预冻结积分
  readonly qccStagePoints: number; // 预冻结时按同折扣率锁定的企查查阶段实耗上限（≤ heldPoints）
}): number {
  if (row.isTrialFree || row.billingStage === 'NONE') return 0;
  if (row.billingStage === 'QCC_DONE') return Math.min(row.heldPoints, row.qccStagePoints);
  return row.heldPoints; // REVIEW_STARTED 封顶为真实折后预冻结积分，绝不击穿套餐折扣上限
}

async function tryHandleUserCancel(ctx: {
  db: DbPool;
  metering: MeteringService;
  tenantCtx: TenantContext;
  reviewId: LegalContractReviewId;
  accumulatedCostMicros: number;
}): Promise<{ cancelled: boolean }> {
  // 在租户事务内加行锁（FOR UPDATE）读取当前状态与 billing_stage，消除 Worker 与取消接口的竞态
  const decision = await withTenantTransaction(ctx.db, ctx.tenantCtx.tenantId, async (tx) => {
    const row = await legalContractReviewRepo.lockByIdForUpdate(tx, ctx.tenantCtx.tenantId, ctx.reviewId);
    if (!row || !row.cancelRequestedAt) return { cancelled: false as const };
    const settledPoints = computeCancelledPoints(row);
    await legalContractReviewRepo.markCancelled(tx, ctx.tenantCtx.tenantId, ctx.reviewId, {
      chargedPoints: settledPoints,
    });
    return {
      cancelled: true as const,
      holdId: row.billingHoldId,
      isTrialFree: row.isTrialFree,
      billingStage: row.billingStage,
      settledPoints,
    };
  });

  if (!decision.cancelled) return { cancelled: false };

  // 事务外执行 985 积分释放或聚合部分结算（传完整 TenantContext）
  if (!decision.isTrialFree && decision.holdId) {
    if (decision.settledPoints === 0) {
      await ctx.metering.releaseHold(ctx.tenantCtx, {
        holdId: decision.holdId,
        failureReason: 'USER_CANCELLED_IN_QUEUE',
        forceCancel: true,
      });
    } else {
      await ctx.metering.settleAggregatedCommit(ctx.tenantCtx, {
        holdId: decision.holdId,
        actualPoints: decision.settledPoints,
        costCnyMicros: ctx.accumulatedCostMicros,
        breakdown: [
          {
            invocationId: `${ctx.reviewId}:${decision.billingStage}`,
            modelKey: decision.billingStage === 'QCC_DONE' ? 'qcc_mcp' : 'legal_contract_review',
            capabilityFamily: 'legal',
            points: decision.settledPoints,
            costCnyMicros: ctx.accumulatedCostMicros,
          },
        ],
        meta: { reason: `USER_CANCELLED_AT_${decision.billingStage}` },
      });
    }
  } else if (decision.isTrialFree && decision.billingStage === 'NONE') {
    // TRIAL 仅在排队未进入执行时回滚体验次数；一旦进入执行阶段取消不回滚（防白嫖）
    await legalTrialQuotaRepo.rollbackOne(ctx.db, ctx.tenantCtx.tenantId, 'legal.contract_review');
  }
  return { cancelled: true };
}
```

> **审查关注点**：① 全面使用 `settleAggregatedCommit` + `heldPoints` 折后封顶，确保 `PRO`/`ENTERPRISE` 套餐折扣场景下绝不超额扣分；② `releaseHold` 传完整 `TenantContext` 与 `forceCancel: true`；③ 在 `QCC_DONE` 阶段取消时完整保留已落库的 `company_check_id` 背调档案。

---

## 5. OOXML 原位导出与 `InlineSource` 复用扩展骨架

**拟新增/修改文件**：`packages/core-domains/src/legal/services/docx-redline-exporter.service.ts`、`packages/ui/src/ai/ai-markdown.tsx`、`packages/ui/src/ai/inline-source.tsx`

```ts
// [设计示意] OOXML 内存原位修订导出（零容器磁盘残留 + 未匹配锚点安全降级）
export async function exportContractDocxBuffer(params: {
  sourceFormat: 'DOCX' | 'PDF' | 'IMAGE_SET';
  sourceBuffer?: Buffer;
  mode: 'DOCX_REDLINE' | 'DOCX_CLEAN';
  acceptedFindings: AcceptedFindingPatch[];
  preSignChecklist: readonly string[]; // 动态 3 步防坑自查
  disclaimer: string;                  // COPY-06
}): Promise<{ buffer: Buffer; degradedAnchorsCount: number }> {
  if (params.sourceFormat !== 'DOCX' || !params.sourceBuffer) {
    return {
      buffer: await buildStructuredFallbackDocx(params.acceptedFindings, params.preSignChecklist, params.disclaimer),
      degradedAnchorsCount: 0,
    };
  }
  const zip = await JSZip.loadAsync(params.sourceBuffer);
  const docXml = await zip.file('word/document.xml')?.async('string');
  if (!docXml) {
    return {
      buffer: await buildStructuredFallbackDocx(params.acceptedFindings, params.preSignChecklist, params.disclaimer),
      degradedAnchorsCount: params.acceptedFindings.length,
    };
  }
  const { patchedXml, commentsXml, unmatched } = applyOoxmlParagraphPatches(docXml, params.acceptedFindings, params.mode);
  const finalXml = appendPreSignChecklistAndUnmatchedTable(patchedXml, unmatched, params.preSignChecklist, params.disclaimer);
  zip.file('word/document.xml', finalXml);
  if (params.mode === 'DOCX_REDLINE' && commentsXml) {
    zip.file('word/comments.xml', commentsXml);
    ensureCommentsContentTypeAndRel(zip);
  }
  return {
    buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    degradedAnchorsCount: unmatched.length,
  };
}
```

```tsx
// [设计示意] 扩展既有 packages/ui/src/ai/ai-markdown.tsx & inline-source.tsx（不另造平行气泡组件）
export type InlineCitationKind = 'kb' | 'web' | 'law' | 'case' | 'penalty' | 'company';

export interface InlineCitationEntry {
  readonly kind: InlineCitationKind;
  readonly index: number;
  readonly key: string;
  readonly shortLabel: string;       // 如 "法:1" / "案:1" / "罚:1" / "企:1"
  readonly title: string;
  readonly meta?: string;
  readonly snippet?: string;
  readonly url?: string;
  readonly verifiedEffective?: boolean; // 法规核验通过时展示「现行有效 ✓」绿标
  readonly unavailableReason?: string;
}
// 复用规范：
// - /legal 审阅台与工作台对话流统一复用 <SourceScope inspect={onInspect}><InlineSource entry={...} /></SourceScope>
// - 四类法务样式在 packages/ui/src/legal-stage.css 以 [data-source="law|case|penalty|company"] 声明，
//   零 #hex/rgb()/hsl() 字面量，100% 经 var(--color-*) / var(--ref-*) 表达（严守 U1-hex）
```

> **审查关注点**：`packages/ui/src/ai/legal-*.tsx` 三张工作台业务卡全部包裹 `<LiquidSurfaceFrame>`，所有交互经 `<LiquidActionButton action={LiquidActionSpec} />` 派发；法源泡泡直接复用扩展 `InlineSource`，组件内零 `fetch`、零 `Drawer`、零硬编码色值，100% 通过 `pnpm check:constraints`（U1–U8）。
