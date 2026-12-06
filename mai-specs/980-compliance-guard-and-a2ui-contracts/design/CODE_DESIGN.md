# 代码设计附录（980：全域合规闸门、词库底座与双轨 A2UI/HITL 契约）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 验证状态：设计示意代码（未写入生产源码，供实现前架构与代码质量评审）

---

## 1. `packages/shared`：A2UI v1.0 流式解析器与统一黑名单护栏

**对应拟新增文件**：`packages/shared/src/a2ui.ts`、`a2ui-catalog.ts`、`a2ui-stream-parser.ts`

```ts
// 示意代码：A2UI v1.0 固定 catalogId + 独立 catalogVersion + 黑名单护栏
export const A2UI_CATALOG_IDS = ['lingshu.basic', 'lingshu.business'] as const;
export type A2UICatalogId = (typeof A2UI_CATALOG_IDS)[number];

/** 轨道 B 禁止直执的高危写域前缀黑名单（统一护栏 SSOT，覆盖点号/下划线/冒号/斜杠/连字符或裸域） */
export const A2UI_FORBIDDEN_ACTION_DOMAINS = [
  'billing', 'order', 'credit', 'publish',
  'outbound', 'kyb', 'team', 'tenant',
] as const;

const A2UI_FORBIDDEN_ACTION_DOMAIN_RE =
  /^(billing|order|credit|publish|outbound|kyb|team|tenant)(?:[.:/_-]|$)/;

const FORBIDDEN_PRIVILEGE_KEYS = new Set([
  'approved', 'amount', 'amountmicros', 'credits', 'role', 'hitllevel', 'compliancepassed',
]);

/** 递归检查 payload（含 formValues 及嵌套对象/数组，带深度上限防恶意深层载荷）是否夹带特权裁决键 */
function findForbiddenPrivilegeKey(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== 'object' || depth > 8) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenPrivilegeKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PRIVILEGE_KEYS.has(key.toLowerCase())) return key;
    const hit = findForbiddenPrivilegeKey(nested, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** 客户端回传 A2UIUserAction：防前端篡改，禁止携带金额/权限/审批裁决字段 */
export interface A2UIUserAction {
  readonly surfaceId: SurfaceId; // 前缀 sfc_（避让存量 SubscriptionRefundRecordId 的 srf_）
  readonly componentId: string;
  readonly actionName: string; // 液态开放：允许任意语义名
  readonly idempotencyKey: string;
  readonly targetRefId?: string; // 仅传服务端签发的引用 ID（如 approvalId）
  readonly formValues?: Record<string, string | number | boolean | string[]>;
}

export type A2UIActionGuardResult =
  | { readonly decision: 'ALLOW_LOCAL_OR_AGENT' }
  | { readonly decision: 'BLOCK_INJECTION'; readonly reason: string }
  | { readonly decision: 'ESCALATE_TO_TRACK_A'; readonly domain: string; readonly reason: string };

/** 统一动作安全护栏（服务端流式下发前 & 客户端回传后双端校验） */
export function evaluateA2UIActionGuard(actionName: string, payload?: unknown): A2UIActionGuardResult {
  const normalized = actionName.trim().toLowerCase();
  if (/^(javascript:|https?:\/\/|fetch:|eval:|exec:)/.test(normalized)) {
    return { decision: 'BLOCK_INJECTION', reason: '禁止声明脚本、外链跳转或原始 HTTP 请求' };
  }
  const domainMatch = A2UI_FORBIDDEN_ACTION_DOMAIN_RE.exec(normalized);
  if (domainMatch) {
    return {
      decision: 'ESCALATE_TO_TRACK_A',
      domain: domainMatch[1]!,
      reason: '高危写操作禁止在液态 UI 直接执行，必须升轨至服务端强事务卡并走 HITL 审批',
    };
  }
  const forbiddenKey = findForbiddenPrivilegeKey(payload);
  if (forbiddenKey) {
    return { decision: 'BLOCK_INJECTION', reason: `客户端禁止透传特权裁决字段：${forbiddenKey}` };
  }
  return { decision: 'ALLOW_LOCAL_OR_AGENT' };
}
```

```ts
// 示意代码：A2UIMixedStreamParser（自然语言 + <a2ui> JSONL 交错流式解析）
const OPEN_TAG = '<a2ui>';
const CLOSE_TAG = '</a2ui>';

export type MixedStreamChunk =
  | { readonly kind: 'text.delta'; readonly delta: string }
  | { readonly kind: 'a2ui.surface'; readonly message: A2UIV1Message }
  | { readonly kind: 'a2ui.degraded'; readonly surfaceId?: string; readonly fallbackText: string; readonly reason: string };

export function createA2UIMixedStreamParser(opts: { allowServerBusinessCatalog?: boolean } = {}) {
  let mode: 'TEXT' | 'A2UI_JSONL' = 'TEXT';
  let buffer = '';
  const surfaceState = new Map<string, { componentCount: number; catalogId: A2UICatalogId }>();

  function push(chunk: string): MixedStreamChunk[] {
    buffer += chunk;
    const outputs: MixedStreamChunk[] = [];
    while (buffer.length > 0) {
      if (mode === 'TEXT') {
        const idx = buffer.indexOf(OPEN_TAG);
        if (idx >= 0) {
          if (idx > 0) outputs.push({ kind: 'text.delta', delta: buffer.slice(0, idx) });
          buffer = buffer.slice(idx + OPEN_TAG.length);
          mode = 'A2UI_JSONL';
          continue;
        }
        // 保留尾部可能被截断的 '<a2ui' 前缀，避免拆包泄漏
        const safeLen = computeSafeFlushLength(buffer, OPEN_TAG);
        if (safeLen > 0) {
          outputs.push({ kind: 'text.delta', delta: buffer.slice(0, safeLen) });
          buffer = buffer.slice(safeLen);
        }
        break;
      }

      // A2UI_JSONL 模式：静默吞掉原始 JSON，逐行解析并校验护栏
      const closeIdx = buffer.indexOf(CLOSE_TAG);
      const newlineIdx = buffer.indexOf('\n');
      if (newlineIdx >= 0 && (closeIdx < 0 || newlineIdx < closeIdx)) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (line) outputs.push(parseAndGuardJsonlLine(line, surfaceState, opts));
        continue;
      }
      if (closeIdx >= 0) {
        const tail = buffer.slice(0, closeIdx).trim();
        if (tail) outputs.push(parseAndGuardJsonlLine(tail, surfaceState, opts));
        buffer = buffer.slice(closeIdx + CLOSE_TAG.length);
        mode = 'TEXT';
        continue;
      }
      break;
    }
    return outputs;
  }

  function flush(): MixedStreamChunk[] {
    const outputs: MixedStreamChunk[] = [];
    if (buffer.length === 0) return outputs;
    if (mode === 'TEXT') {
      outputs.push({ kind: 'text.delta', delta: buffer });
    } else if (buffer.trim()) {
      outputs.push(parseAndGuardJsonlLine(buffer.trim(), surfaceState, opts));
    }
    buffer = '';
    return outputs;
  }

  return { push, flush };
}
```

**审查要点**：确认跨 chunk 标签截断边界（`computeSafeFlushLength`）不漏字、不吐原始 `<a2ui>`；单行坏 JSON 仅产出 `a2ui.degraded`，不中断后续正常行与文本。

---

## 2. `packages/shared`：生产级 Handoff 状态机与防环护栏

**对应拟新增文件**：`packages/shared/src/hitl-handoff.ts`

```ts
// 示意代码：Handoff 9 态合法跃迁表（4 非终态 + 5 终态）与防环/超跳护栏
export const HANDOFF_MAX_HOPS = 5;

export const HANDOFF_ALLOWED_TRANSITIONS: Readonly<Record<HandoffStatus, readonly HandoffStatus[]>> = {
  CREATED: ['PENDING_GATE', 'DISPATCHED', 'CANCELLED', 'EXPIRED'],
  PENDING_GATE: ['DISPATCHED', 'REJECTED', 'CANCELLED', 'EXPIRED'],
  DISPATCHED: ['ACCEPTED', 'REJECTED', 'FAILED', 'EXPIRED', 'CANCELLED'],
  ACCEPTED: ['COMPLETED', 'FAILED', 'EXPIRED', 'CANCELLED'],
  COMPLETED: [],
  REJECTED: [],
  FAILED: [],
  EXPIRED: [],
  CANCELLED: [],
};

/** 校验交接防环与跳数不变量：hopCount 为 1-based 当前交接跳数（1..5 放行，> 5 拦截） */
export function validateHandoffGuard(packet: HandoffPacket, now: Date = new Date()): void {
  if (packet.hopCount < 1 || packet.hopCount > HANDOFF_MAX_HOPS) {
    throw AppError.of({
      code: 'HANDOFF_LOOP_DETECTED',
      httpStatus: 422,
      message: `跨 Agent 交接跳数超出允许范围（1..${HANDOFF_MAX_HOPS}），已自动阻断防死循环`,
    });
  }
  if (packet.visitedAgents.includes(packet.routing.toAgentCode)) {
    throw AppError.of({
      code: 'HANDOFF_LOOP_DETECTED',
      httpStatus: 422,
      message: `检测到交接环路（目标员工 ${packet.routing.toAgentCode} 已在链路中），请交由总管家仲裁`,
    });
  }
  if (new Date(packet.expiresAt).getTime() <= now.getTime()) {
    throw AppError.validation({ expiresAt: ['交接单 TTL 必须晚于当前时间'] });
  }
}
```

---

## 3. `packages/compliance`：抗变体归一化、防误杀 DFA 与分层改写闭环

**对应拟新增文件**：`packages/compliance/src/domain/normalizer.ts`、`dfa-engine.ts`、`evolution.ts`、`ports/`、`guard.service.ts`

```ts
// 示意代码：抗变体归一化 + 原文区间精确映射
export interface NormalizedTextMap {
  readonly original: string;
  readonly normalized: string;
  /** normToOrigStart[i] = normalized[i] 对应 original 的起始下标 */
  readonly normToOrigStart: readonly number[];
  /** normToOrigEnd[i] = normalized[i] 对应 original 的结束下标（开区间） */
  readonly normToOrigEnd: readonly number[];
}

const IGNORED_SEPARATOR_RE = /[\s\u200B-\u200D\uFEFF·•.*\-_~`|/\\,，。、!！?？]/;

export function normalizeWithIndexMap(original: string): NormalizedTextMap {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < original.length; i++) {
    const ch = original[i]!;
    // 全角 ASCII 转半角（0xFF01~0xFF5E -> 0x21~0x7E，全角空格 0x3000 -> 0x20）
    const half = toHalfWidth(ch).toLowerCase();
    if (IGNORED_SEPARATOR_RE.test(half)) continue;
    chars.push(half);
    starts.push(i);
    ends.push(i + 1);
  }
  return { original, normalized: chars.join(''), normToOrigStart: starts, normToOrigEnd: ends };
}
```

```ts
// 示意代码：轻量决策模型打分 Port（支持 Choice/Noul/Score 校准概率原语，W2-3 统一路由接入）
export interface RewriteCandidateScorerPort {
  compare(input: {
    readonly word: string;
    readonly incumbentReplacement: string;
    readonly candidateReplacement: string;
    readonly incumbentStats: { accepted: number; rejected: number; wilsonScoreBps: number };
    readonly candidateStats: { accepted: number; rejected: number; wilsonScoreBps: number };
  }): Promise<{
    /** Choice 原语输出 */
    readonly winner: 'incumbent' | 'candidate' | 'tie';
    /** 校准置信度（0..10000 bps，对应 0.0~1.0） */
    readonly confidenceBps: number;
    /** Noul 原语输出：候选词是否具备通用性、无强门店语境污染 */
    readonly isGenericEnough: boolean;
    /** Score 原语映射后的相对领先分差（bps） */
    readonly scoreDeltaBps: number;
    readonly reason: string;
  }>;
}

/**
 * 重叠命中区间非重叠归并（DR-04）：
 * 优先保留 BLOCK > WARN，同级取更长跨度、再按起点靠前，确保相邻替换区间严格满足 prev.end <= next.start，
 * 防止嵌套/部分重叠命中（如 "全网第一" 与 "第一"）在倒序 slice 替换时撕裂文本。
 */
function mergeNonOverlappingForStaticReplace(hits: readonly ComplianceHit[]): ComplianceHit[] {
  const ranked = [...hits].sort((a, b) => {
    const sevDiff = (b.severity === 'BLOCK' ? 1 : 0) - (a.severity === 'BLOCK' ? 1 : 0);
    if (sevDiff !== 0) return sevDiff;
    const lenDiff = (b.end - b.start) - (a.end - a.start);
    if (lenDiff !== 0) return lenDiff;
    return a.start - b.start;
  });
  const selected: ComplianceHit[] = [];
  for (const hit of ranked) {
    const overlaps = selected.some((s) => !(hit.end <= s.start || hit.start >= s.end));
    if (!overlaps) selected.push(hit);
  }
  return selected.sort((a, b) => a.start - b.start);
}

// 示意代码：分层改写 + 强制二次 DFA 复检不变量
async function rewriteSingleField(ctx: TenantContext, fieldPath: string, text: string, hits: ComplianceHit[]) {
  const nonOverlappingHits = mergeNonOverlappingForStaticReplace(hits);
  const allHaveStatic = nonOverlappingHits.every((h) => Boolean(resolveStaticReplacement(ctx.tenantId, h)));
  if (mode === 'auto' && allHaveStatic) {
    const staticRewritten = applyStaticReplacementsReverse(text, nonOverlappingHits); // 倒序替换防区间偏移
    const recheck = runDfa(staticRewritten);
    if (recheck.blockCount === 0) {
      return { text: staticRewritten, providerMode: 'rule_static' as const, remainingHits: recheck.hits };
    }
  }
  // Tier 2 兜底：调 ComplianceRewritePort 并强制二次 DFA 复检（最多重试 1 次）
  let candidate = await deps.rewritePort.rewrite({ fieldPath, text, hits });
  let recheck = runDfa(candidate.rewrittenText);
  if (recheck.blockCount > 0) {
    candidate = await deps.rewritePort.rewrite({ fieldPath, text: candidate.rewrittenText, hits: recheck.hits });
    recheck = runDfa(candidate.rewrittenText);
  }
  return {
    text: candidate.rewrittenText,
    providerMode: allHaveStatic ? ('hybrid' as const) : ('llm' as const),
    passed: recheck.blockCount === 0,
    remainingHits: recheck.hits,
    extractedPairs: recheck.blockCount === 0 ? candidate.wordPairs : [],
  };
}
```

---

## 4. `packages/db`：显式 `ownerScope + tenantId` 双保险仓储与 RLS

**对应拟新增文件**：`packages/db/migrations/0012_compliance_guard_and_evolution.sql`、`packages/db/src/repositories/compliance.repository.ts`

```sql
-- 示意 DDL 片段：显式 owner_scope 约束 + 读写分离 FORCE RLS（零物理外键，兼容 withPlatformAdminTransaction）
ALTER TABLE compliance_word_entries
  ADD CONSTRAINT chk_cword_owner_scope CHECK (
    (owner_scope = 'PLATFORM' AND tenant_id IS NULL)
    OR (owner_scope = 'TENANT' AND tenant_id IS NOT NULL)
  );

ALTER TABLE compliance_word_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance_word_entries FORCE ROW LEVEL SECURITY;

-- 读策略：平台管理员全放行；商家事务可读平台公开词库 + 本租户词库
CREATE POLICY p_cword_select ON compliance_word_entries FOR SELECT
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR owner_scope = 'PLATFORM'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 写策略显式拆分 INSERT / UPDATE / DELETE：平台管理员全放行；商家事务严禁触碰 PLATFORM 记录
CREATE POLICY p_cword_insert ON compliance_word_entries FOR INSERT
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR (owner_scope = 'TENANT' AND tenant_id = current_setting('app.current_tenant_id', true))
  );

CREATE POLICY p_cword_update ON compliance_word_entries FOR UPDATE
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR (owner_scope = 'TENANT' AND tenant_id = current_setting('app.current_tenant_id', true))
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR (owner_scope = 'TENANT' AND tenant_id = current_setting('app.current_tenant_id', true))
  );

CREATE POLICY p_cword_delete ON compliance_word_entries FOR DELETE
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR (owner_scope = 'TENANT' AND tenant_id = current_setting('app.current_tenant_id', true))
  );
-- 注：compliance_dictionaries、compliance_rewrite_candidates 采用相同模板；
-- compliance_tenant_policies 为纯租户表，采用 0003 标准模板（is_platform_admin = 'true' OR tenant_id = current_tenant_id）。
```

```ts
// 示意代码：应用层硬编码双保险（不把安全生命交给 RLS）
export const complianceRepository = {
  async softDeleteTenantEntry(tx: TenantTx, tenantId: TenantId, entryId: ComplianceWordId): Promise<boolean> {
    const updated = await tx
      .update(complianceWordEntries)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(complianceWordEntries.id, entryId),
          eq(complianceWordEntries.ownerScope, 'TENANT'), // 硬编码锁定租户域
          eq(complianceWordEntries.tenantId, tenantId),   // 硬编码显式 tenantId
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .returning({ id: complianceWordEntries.id });
    return updated.length > 0;
  },
};
```
