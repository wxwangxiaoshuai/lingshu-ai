# Feature 953 供评审的代码设计附录（CODE_DESIGN）

> 返回主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 需求真源：[PRD.md](../spec/PRD.md) | 状态：设计示意（尚未写入生产源码、未运行测试）

本附录按模块给出核心类型契约、DDL 迁移、状态机不变量与高风险分支的代表性代码骨架，供架构与实现前评审使用。外围样板代码（如日志格式、DTO 逐字段映射）已省略，关键分支与并发/权限/幂等处理均已完整展开。

---

## 1. 共享契约与纯函数（`packages/shared`）

### 1.1 11 项 Harness 策略强校验与 8 类工具字典

- **拟修改文件**：`packages/shared/src/agent.ts`
- **变更语义**：补齐 `memoryEnabled` 与 `keepRecentMessages`；导出 `.strict()` Zod Schema 供 API 写时拒绝未知键与越界值；导出 8 类工具 SSOT 元数据。
- **审查重点**：`debounceMs > 0` 与 `sessionQueuePolicy` 保持独立校验（按 BR-01 仅在 `DEBOUNCE_COALESCE` 时运行态生效，不因切换策略清空历史值导致配置丢失）。

```ts
// [设计示意] packages/shared/src/agent.ts
export const AGENT_HARNESS_CEILINGS = {
  maxSteps: { default: 12, min: 1, max: 30 },
  maxRunCredits: { default: 500, min: 1, max: 5_000 },
  maxRunDurationMs: { default: 300_000, min: 10_000, max: 600_000 },
  consecutiveToolFailureLimit: { default: 3, min: 1, max: 5 },
  repeatToolCallThreshold: { default: 3, min: 2, max: 5 },
  toolTimeoutMs: { default: 10_000, min: 1_000, max: 60_000 },
  debounceMs: { default: 0, min: 0, max: 10_000 },
  keepRecentMessages: { default: 6, min: 2, max: 30 },
} as const;

export const HarnessRunPolicyInputSchema = z
  .object({
    maxSteps: z.number().int().min(1).max(30).optional(),
    maxRunCredits: z.number().int().min(1).max(5_000).optional(),
    maxRunDurationMs: z.number().int().min(10_000).max(600_000).optional(),
    consecutiveToolFailureLimit: z.number().int().min(1).max(5).optional(),
    repeatToolCallThreshold: z.number().int().min(2).max(5).optional(),
    memoryEnabled: z.boolean().optional(),
    keepRecentMessages: z.number().int().min(2).max(30).optional(),
    outputComplianceMode: z.enum(['POST_AUDIT_ANNOTATE', 'BUFFER_BEFORE_SEND']).optional(),
    thinkingMode: z.enum(['AUTO', 'DEEP']).optional(),
    sessionQueuePolicy: z.enum(['QUEUE_COALESCE', 'DEBOUNCE_COALESCE', 'REJECT']).optional(),
    debounceMs: z.number().int().min(0).max(10_000).optional(),
  })
  .strict(); // 拒绝任何未知键，防止拼写错误被静默吞掉

export const AGENT_BUILTIN_TOOLS = [
  'kb_search',
  'read_attachment',
  'skill_load',
  'compliance_check',
  'compliance_rewrite',
  'connector_load',
  'delegate_to_agent',
  'handoff_to_agent',
] as const;

export type AgentBuiltinToolCode = (typeof AGENT_BUILTIN_TOOLS)[number];
export const AgentBuiltinToolCodeSchema = z.enum(AGENT_BUILTIN_TOOLS);
```

### 1.2 HITL 覆写键校验、3 级优先级解析与 A2UI 卡片契约扩展

- **拟修改文件**：`packages/shared/src/hitl-handoff.ts`、`packages/shared/src/a2ui-catalog.ts`
- **变更语义**：严格约束通配符仅能出现在 `connector.write.*` 或 `connector.<id>.*` 末尾；运行态与前端预览共用同一解析纯函数；同步扩展 `.strict()` 的 `hitl_approval` A2UI Props Schema，避免写入 `hitlMatchSource` / `hitlMatchedKey` 触发严格校验失败。
- **审查重点**：是否杜绝 `connector.*.write`、`*`、`connector.a.*.*` 等非法通配？只读连接器工具是否不会误命中 `connector.write.*`？`hitl_approval` 新增字段是否全部可选以兼容商家端既有卡片？

```ts
// [设计示意] packages/shared/src/hitl-handoff.ts
const HITL_KEY_CHAR_PATTERN = /^[a-z][a-z0-9._*-]{1,127}$/;
const CONNECTOR_WILDCARD_PATTERN = /^connector\.([a-z0-9_-]+)\.\*$/;
const CONNECTOR_EXACT_PATTERN = /^connector\.([a-z0-9_-]+)\.([a-z0-9_.-]+)$/;

export function isValidHitlActionOverrideKey(key: string): boolean {
  if (!HITL_KEY_CHAR_PATTERN.test(key)) return false;
  if (!key.includes('*')) return true;
  // 星号仅允许唯一出现于已支持的两种通配格式末尾
  return key === 'connector.write.*' || CONNECTOR_WILDCARD_PATTERN.test(key);
}

export const HitlActionOverrideKeySchema = z
  .string()
  .refine(isValidHitlActionOverrideKey, '审批动作键格式不合法，通配符仅支持 connector.<连接器ID>.* 或 connector.write.*');

export const HitlOverrideMatchSourceSchema = z.enum([
  'EXACT',
  'CONNECTOR_WILDCARD',
  'CATEGORY_WILDCARD',
  'TOOL_DEFAULT',
]);
export type HitlOverrideMatchSource = z.infer<typeof HitlOverrideMatchSourceSchema>;

export const HITL_MATCH_SOURCE_LABELS: Readonly<Record<HitlOverrideMatchSource, string>> = {
  EXACT: '精确规则',
  CONNECTOR_WILDCARD: '连接器范围',
  CATEGORY_WILDCARD: '全局范围',
  TOOL_DEFAULT: '工具默认',
};

export interface ResolvedHitlOverride {
  readonly level: HitlLevel;
  readonly matchSource: HitlOverrideMatchSource;
  readonly matchedKey: string | null;
}

export function resolveHitlActionOverride(
  actionType: string,
  overrides: Readonly<Record<string, HitlLevel>> | undefined,
  opts: {
    readonly defaultLevel: HitlLevel;
    readonly isExternalWrite?: boolean;
    readonly isHardRedline?: boolean;
  },
): ResolvedHitlOverride {
  let candidate: ResolvedHitlOverride | null = null;

  // 1. 精确动作匹配（最高优先级）
  if (overrides?.[actionType]) {
    candidate = { level: overrides[actionType], matchSource: 'EXACT', matchedKey: actionType };
  }

  // 2. 连接器级通配（仅外部连接器动作）
  if (!candidate && overrides) {
    const connMatch = CONNECTOR_EXACT_PATTERN.exec(actionType);
    if (connMatch) {
      const connKey = `connector.${connMatch[1]}.*`;
      if (overrides[connKey]) {
        candidate = { level: overrides[connKey], matchSource: 'CONNECTOR_WILDCARD', matchedKey: connKey };
      }
    }
  }

  // 3. 类别级通配（仅外部写操作）
  if (!candidate && overrides && opts.isExternalWrite && actionType.startsWith('connector.')) {
    const catKey = 'connector.write.*';
    if (overrides[catKey]) {
      candidate = { level: overrides[catKey], matchSource: 'CATEGORY_WILDCARD', matchedKey: catKey };
    }
  }

  if (!candidate) {
    return { level: opts.defaultLevel, matchSource: 'TOOL_DEFAULT', matchedKey: null };
  }

  // BR-06：系统硬红线门禁不可被覆写降级
  const rank: Record<HitlLevel, number> = {
    L1_AUTO: 1,
    L2_INLINE_CONFIRM: 2,
    L3_STRONG_APPROVAL: 3,
  };
  if (opts.isHardRedline && rank[candidate.level] < rank[opts.defaultLevel]) {
    return { level: opts.defaultLevel, matchSource: 'TOOL_DEFAULT', matchedKey: null };
  }
  return candidate;
}

// [设计示意] packages/shared/src/a2ui-catalog.ts（hitl_approval .strict() 增量字段）
// hitlMatchSource: HitlOverrideMatchSourceSchema.optional(),
// hitlMatchedKey: z.string().max(128).nullable().optional(),
```

---

## 2. DB Schema 与单草稿并发仓储（`packages/db`）

### 2.1 迁移脚本 `0028_agent_preset_closure.sql`

- **拟新增文件**：`packages/db/migrations/0028_agent_preset_closure.sql`
- **审查重点**：零 `FOREIGN KEY` / `REFERENCES`；全中文 `COMMENT`；`max_allocated_version` 历史数据回填；部分唯一索引兜底单草稿。

```sql
-- [设计示意] packages/db/migrations/0028_agent_preset_closure.sql
ALTER TABLE agent_presets
  ADD COLUMN IF NOT EXISTS max_allocated_version INTEGER NOT NULL DEFAULT 0;

COMMENT ON COLUMN agent_presets.max_allocated_version IS '已分配的最大版本号，新建版本在行锁下原子递增，删除草稿后不回退复用';

UPDATE agent_presets p
SET max_allocated_version = COALESCE(
  (SELECT MAX(v.version) FROM agent_preset_versions v WHERE v.agent_code = p.agent_code),
  0
);

ALTER TABLE agent_preset_versions
  ADD COLUMN IF NOT EXISTS delegate_target_codes JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS handoff_target_codes JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS last_tested_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS config_revision INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS create_idempotency_key TEXT DEFAULT NULL;

COMMENT ON COLUMN agent_preset_versions.delegate_target_codes IS '协同委派目标数字员工编码白名单（NULL 表示不限，非空数组表示严格白名单）';
COMMENT ON COLUMN agent_preset_versions.handoff_target_codes IS '跨会话移交目标数字员工编码白名单（NULL 表示不限，非空数组表示严格白名单）';
COMMENT ON COLUMN agent_preset_versions.last_tested_at IS '平台试跑最近一次成功发起轮次时间，写回时不改变 updated_at';
COMMENT ON COLUMN agent_preset_versions.config_revision IS '配置内容乐观锁修订号，仅配置实质变更时递增 1';
COMMENT ON COLUMN agent_preset_versions.create_idempotency_key IS '创建草稿幂等键，防止网络重试重复派生草稿';

-- 数据库级兜底：每位数字员工全平台最多存在 1 份 DRAFT 草稿
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_preset_versions_single_draft
  ON agent_preset_versions (agent_code)
  WHERE status = 'DRAFT';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_preset_versions_create_idem
  ON agent_preset_versions (agent_code, create_idempotency_key)
  WHERE create_idempotency_key IS NOT NULL;

ALTER TABLE agent_sessions
  ADD COLUMN IF NOT EXISTS preset_config_revision INTEGER DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS preset_snapshot_json JSONB DEFAULT NULL;

COMMENT ON COLUMN agent_sessions.preset_config_revision IS '平台试跑会话创建时绑定的版本配置修订号，用于配置变更后判定旧会话只读';
COMMENT ON COLUMN agent_sessions.preset_snapshot_json IS '平台试跑会话创建时固化的轻量配置快照，商业租户会话为 NULL';
```

### 2.2 仓储原子方法骨架

- **拟修改文件**：`packages/db/src/repositories/agent-preset.repo.ts`
- **审查重点**：`touchVersionLastTestedAtPlatform` 显式不写 `updatedAt`（满足 AC-11）；`lockPresetByCodePlatform` 使用 `FOR UPDATE` 串行化同员工并发写。

```ts
// [设计示意] packages/db/src/repositories/agent-preset.repo.ts
export const agentPresetRepositoryAdditions = {
  async lockPresetByCodePlatform(tx: PlatformTx, agentCode: string): Promise<AgentPresetRow | null> {
    const rows = await tx
      .select()
      .from(agentPresets)
      .where(and(eq(agentPresets.agentCode, agentCode), isNull(agentPresets.deletedAt)))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  /** 在行锁内分配下一个单调递增版本号并回写主表 */
  async allocateNextVersionNumberPlatform(tx: PlatformTx, agentCode: string): Promise<number> {
    const rows = await tx
      .update(agentPresets)
      .set({ maxAllocatedVersion: sql`${agentPresets.maxAllocatedVersion} + 1` })
      .where(and(eq(agentPresets.agentCode, agentCode), isNull(agentPresets.deletedAt)))
      .returning({ nextVersion: agentPresets.maxAllocatedVersion });
    if (!rows[0]) throw AppError.notFound(`数字员工 ${agentCode} 不存在`);
    return rows[0].nextVersion;
  },

  /** 仅写回试跑时间，严禁触碰 updated_at 与 config_revision（AC-11） */
  async touchVersionLastTestedAtPlatform(
    tx: PlatformTx,
    agentCode: string,
    version: number,
    testedAt: Date,
  ): Promise<void> {
    await tx
      .update(agentPresetVersions)
      .set({ lastTestedAt: testedAt })
      .where(and(eq(agentPresetVersions.agentCode, agentCode), eq(agentPresetVersions.version, version)));
  },
};
```

---

## 3. 运行时与协同门禁（`packages/agent-runtime` & `apps/agent-worker`）

### 3.1 `db-preset-resolver.ts` 平台试跑解析

- **拟修改文件**：`packages/agent-runtime/src/adapters/db-preset-resolver.ts`
- **审查重点**：仅 `PLATFORM_TENANT_ID` 且显式 `pinnedVersion` 时允许解析 `DISABLED` 与 `DRAFT`；且 `pinnedVersion` 不存在时严禁静默回退到 `publishedVersion`（AC-09）。

```ts
// [设计示意] packages/agent-runtime/src/adapters/db-preset-resolver.ts
const isPlatformPinnedTest =
  ctx.tenantId === PLATFORM_TENANT_ID && opts?.pinnedVersion !== undefined;

if (!preset || (!isPlatformPinnedTest && preset.status !== 'ACTIVE')) {
  throw AppError.of({
    code: 'AGENT_PRESET_INVALID',
    httpStatus: 404,
    message: `数字员工 ${agentCode} 不存在或已停用`,
  });
}

const targetVersion = opts?.pinnedVersion ?? selectPresetVersionForNewSession(preset, ctx.tenantId);
let verRow = await agentPresetRepository.findVersionPlatform(tx, agentCode, targetVersion);

// 商业租户老会话允许回退 publishedVersion；平台试跑禁止静默回退（AC-09）
if (!verRow && !isPlatformPinnedTest && opts?.pinnedVersion !== undefined && preset.publishedVersion !== null) {
  verRow = await agentPresetRepository.findVersionPlatform(tx, agentCode, preset.publishedVersion);
}
if (!verRow) {
  throw AppError.of({
    code: 'AGENT_PRESET_VERSION_NOT_FOUND',
    httpStatus: 404,
    message: `数字员工 ${agentCode} 版本 v${targetVersion} 不存在或已被删除`,
  });
}
```

### 3.2 `engine.ts` 工具门禁、`collaboration-call.ts` 透传与 4 步协同校验

- **拟修改文件**：`packages/agent-runtime/src/core/engine.ts`、`packages/agent-runtime/src/core/collaboration-call.ts`、`packages/agent-runtime/src/adapters/agent-handoff.service.ts`、`apps/agent-worker/src/adapters/pg-delegation-handoff.adapter.ts`
- **审查重点**：
  1. `delegate_to_agent` / `handoff_to_agent` 必须显式在 `preset.allowedTools` 中；关闭 `allowExternalConnectors` 强制剥离 `connector_load`；
  2. `collaboration-call.ts` 显式透传 `parentAgentCode`、`delegateTargetCodes`、`handoffTargetCodes`、`hitlActionOverrides`；清理 `pg-delegation-handoff.adapter.ts:190-193` 过时的协同工具强制注入；
  3. 平台试跑（`ctx.tenantId === PLATFORM_TENANT_ID`）在协同委派与移交前跳过 `creditQueryPort.getAccountSummary` 余额预检；
  4. `agent-handoff.service.ts` 接入 `resolveHitlActionOverride('agent.handoff', ...)`，支持 `L1_AUTO` / `L2_INLINE_CONFIRM` / `L3_STRONG_APPROVAL` 覆写并写入命中来源。

```ts
// [设计示意] packages/agent-runtime/src/core/engine.ts (工具组装片段)
const allowExternal = preset.allowExternalConnectors !== false;
const baseAllowedTools = allowExternal
  ? preset.allowedTools
  : preset.allowedTools.filter((t) => t !== 'connector_load');

const effectiveAllowedTools =
  allowExternal &&
  deps.capabilityProvider &&
  deps.toolPlane.hasStaticTool('connector_load') &&
  !baseAllowedTools.includes('connector_load')
    ? [...baseAllowedTools, 'connector_load']
    : baseAllowedTools;

// 协同工具不再无条件注入，必须受 preset.allowedTools 显式授权
if (collab && !input.dryRun) {
  if (collab.allowedTools) {
    pluginCtx.availableTools = pluginCtx.availableTools.filter((t) => collab.allowedTools?.includes(t.name));
  }
  const collabTools = [];
  if (preset.allowedTools.includes('handoff_to_agent')) {
    collabTools.push(createHandoffToAgentTool());
  }
  if (collab.depth < 2 && preset.allowedTools.includes('delegate_to_agent')) {
    collabTools.push(createDelegateToAgentTool());
  }
  mountDynamicToolsIntoRun(
    pluginCtx,
    collabTools.filter((t) => !collab.allowedTools || collab.allowedTools.includes(t.name)),
  );
}
```

```ts
// [设计示意] 协同目标 4 步校验函数（delegate 与 handoff 共用同一顺序）
export async function validateCollaborationTarget(input: {
  readonly ctx: TenantContext;
  readonly mode: 'DELEGATE' | 'HANDOFF';
  readonly parentAgentCode: string;
  readonly parentWhitelist: readonly string[] | null;
  readonly targetAgentCode: string;
  readonly presetResolver: PresetResolverPort;
  readonly checkCommercialAccess: (ctx: TenantContext, code: string) => Promise<{ allowed: boolean; reason?: string }>;
}): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  // 1. 防自调
  if (input.targetAgentCode === input.parentAgentCode) {
    return { allowed: false, reason: '不允许协同调用数字员工自身' };
  }
  // 2. 父版本白名单
  if (input.parentWhitelist !== null && !input.parentWhitelist.includes(input.targetAgentCode)) {
    return { allowed: false, reason: `目标数字员工 ${input.targetAgentCode} 不在当前版本的协同白名单内` };
  }
  // 3. 目标员工启用且存在已发布正式版
  const exists = await input.presetResolver.exists(input.ctx, input.targetAgentCode);
  if (!exists) {
    return { allowed: false, reason: `目标数字员工 ${input.targetAgentCode} 已停用或尚无已发布正式版` };
  }
  // 4. 商业租户套餐权益（平台试跑跳过）
  if (input.ctx.tenantId !== PLATFORM_TENANT_ID) {
    const access = await input.checkCommercialAccess(input.ctx, input.targetAgentCode);
    if (!access.allowed) {
      return { allowed: false, reason: access.reason ?? '当前套餐无权调用该目标数字员工' };
    }
  }
  return { allowed: true };
}

// [设计示意] packages/agent-runtime/src/core/collaboration-call.ts（透传白名单与 HITL 覆写）
// const collabMeta = run.state.get('presetCollaborationMeta') as {
//   delegateTargetCodes: readonly string[] | null;
//   handoffTargetCodes: readonly string[] | null;
//   hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
// } | undefined;
// dispatchBatch(..., { parentAgentCode: agentCode, delegateTargetCodes: collabMeta?.delegateTargetCodes ?? null, ... })
// initiateHandoff(..., { handoffTargetCodes: collabMeta?.handoffTargetCodes ?? null, hitlActionOverrides: collabMeta?.hitlActionOverrides, ... })

// [设计示意] packages/agent-runtime/src/adapters/agent-handoff.service.ts（跳过平台积分预检 + 接入 HITL 覆写）
// 1. 平台试跑跳过商业积分余额预检（BR-09）
// if (deps.creditQueryPort && ctx.tenantId !== PLATFORM_TENANT_ID) { ... }
// 2. 4 步协同目标校验（防自调 -> handoffTargetCodes -> 目标启用且有正式版 -> 商业套餐）
// 3. 接入 resolveHitlActionOverride('agent.handoff', input.hitlActionOverrides, { defaultLevel, isHardRedline: false })
//    - resolved.level === 'L1_AUTO' => 直接执行交接
//    - resolved.level !== 'L1_AUTO' => 按 resolved.level 落库 hitl_approvals 并透传 hitlMatchSource / hitlMatchedKey
```

### 3.3 `db-hitl-gate.ts` 硬红线判定与平台试跑防渐进授权污染

- **拟修改文件**：`packages/agent-runtime/src/core/tool-governance-registry.ts`、`packages/agent-runtime/src/ports/extension-ports.ts`、`packages/agent-runtime/src/adapters/db-hitl-gate.ts`
- **审查重点**：硬红线真源显式绑定 `isHardRedline` 字段及现有 `L3_STRONG_APPROVAL` 语义；平台试跑（`PLATFORM_TENANT_ID`）不查 `progressiveTrust`、不自动降级、`allowAutoApproveOverride` 强制 `false`。

```ts
// [设计示意] packages/agent-runtime/src/adapters/db-hitl-gate.ts
function isToolHardRedline(
  dynGov: DynamicToolGovernanceSnapshot | undefined,
  staticSpec: AgentToolGovernanceSpec | undefined,
): boolean {
  if (dynGov) {
    return dynGov.isHardRedline === true || (dynGov.hitlLevel === 'L3_STRONG_APPROVAL' && dynGov.allowAutoApproveOverride === false);
  }
  return staticSpec?.isHardRedline === true || staticSpec?.hitlLevel === 'L3_STRONG_APPROVAL';
}

const defaultLevel: HitlLevel = dynGov?.hitlLevel ?? staticSpec?.hitlLevel ?? 'L1_AUTO';
const resolved = resolveHitlActionOverride(actionType, input.hitlActionOverrides, {
  defaultLevel,
  isExternalWrite: dynGov?.isWriteExternal ?? staticSpec?.isWriteExternal ?? false,
  isHardRedline: isToolHardRedline(dynGov, staticSpec),
});
if (resolved.level === 'L1_AUTO') return { decision: 'ALLOW' };

// 平台试跑不读取 progressiveTrust，禁止 L2 自动降级，100% 忠实于当前版本配置
const isPlatformTest = input.ctx.tenantId === PLATFORM_TENANT_ID;
if (!isPlatformTest) {
  const trustRow = await tenantAgentMemoryRepository.findProgressiveTrust(tx, input.ctx.tenantId, {
    storeId: input.ctx.storeId ?? null,
    agentCode: input.agentCode,
    actionType,
  });
  if (resolved.level === 'L2_INLINE_CONFIRM' && trustRow?.trustState?.upgradedToAuto) {
    return { decision: 'ALLOW' as const };
  }
}
// 落库 checkpointRef 与 buildHitlApprovalA2uiCard 时写入：
// hitlMatchSource: resolved.matchSource,
// hitlMatchedKey: resolved.matchedKey,
// allowAutoApproveOverride: isPlatformTest ? false : dynGov?.allowAutoApproveOverride,
```

---

## 4. 管理端 Preset 服务与乐观锁防冲突（`apps/api`）

- **拟修改文件**：`apps/api/src/modules/agent/agent-preset.service.ts`
- **审查重点**：
  1. 语义无变化时返回原记录不改 `updatedAt` / `configRevision`；
  2. `CANARY` / `PUBLISHED` / `ARCHIVED` 拒绝原地改删；
  3. 发布/灰度前执行路由就绪校验（停用或非 `CHAT` 拦截）；
  4. 无正式版禁止开启灰度；切换灰度目标前必须先关闭已有灰度；关闭灰度归档原版，仅无草稿时允许 `cloneToDraft`。

```ts
// [设计示意] apps/api/src/modules/agent/agent-preset.service.ts
async function updateDraftVersion(
  actorUserId: UserId,
  agentCode: string,
  version: number,
  input: UpdateDraftVersionInput,
): Promise<AgentPresetVersionDto> {
  const result = await withPlatformAdminTransaction(deps.db, async (tx) => {
    const preset = await agentPresetRepository.lockPresetByCodePlatform(tx, agentCode);
    if (!preset) throw AppError.notFound(`数字员工 ${agentCode} 不存在`);

    const row = await agentPresetRepository.findVersionPlatform(tx, agentCode, version);
    if (!row) throw AppError.notFound(`版本 v${version} 不存在`);

    if (row.status === 'CANARY') {
      throw AppError.of({ code: 'AGENT_PRESET_VERSION_LOCKED', httpStatus: 409, message: '灰度期间已锁定，不可修改' });
    }
    if (row.status !== 'DRAFT') {
      throw AppError.of({ code: 'AGENT_PRESET_VERSION_IMMUTABLE', httpStatus: 409, message: '正式版与历史版本不可修改' });
    }
    if (row.configRevision !== input.expectedRevision) {
      throw AppError.of({
        code: 'AGENT_PRESET_VERSION_CONFLICT',
        httpStatus: 409,
        message: '该草稿已被其他管理员更新，请重新加载并核对差异',
        details: { latestVersion: toVersionDto(row) },
      });
    }

    // 值未变化短路径：不递增 configRevision，不改 updated_at，不重置试跑时效
    if (isPresetVersionConfigEqual(row, input)) {
      return { row, changed: false };
    }

    const updated = await agentPresetRepository.updateDraftVersionPlatform(tx, {
      agentCode,
      version,
      patch: input,
      nextRevision: row.configRevision + 1,
    });

    // 同事务使旧试跑会话待审批卡失效（PRD §11-3）
    await hitlApprovalRepository.cancelPendingByPresetVersion(
      tx,
      PLATFORM_TENANT_ID,
      agentCode,
      version,
      '草稿配置已修改，原审批已失效，请新建试跑会话重测',
    );
    return { row: updated, changed: true };
  });

  if (result.changed) {
    await bumpPresetCache(agentCode);
  }
  return toVersionDto(result.row);
}
```

---

## 5. 平台试跑会话与原位 HITL 服务（`apps/api`）

- **拟新增/修改文件**：`apps/api/src/modules/agent/admin-agent-test.service.ts`（新增）、`apps/api/src/modules/agent/agent-hitl.service.ts`（修改）
- **审查重点**：
  1. `buildPlatformTestContext` 严格对齐 `packages/shared/src/tenant.ts` 的 `TenantContext`（无多余 `permissions` 字段），硬编码 `tenantId = PLATFORM_TENANT_ID`，绝不信任请求入参中的任何租户标识；
  2. 写操作（发消息、停生成、删会话、HITL 审批）强制校验 `session.createdBy === adminUserId` / `approval.requestedBy === adminUserId`（防其他运营接管，AC-11）；
  3. 每次发消息与提交审批前均比对 `session.presetConfigRevision === currentVersion.configRevision`，配置变更后立即拒绝对旧会话续写或审批（PRD §11-3）；
  4. `agentHitlService.decideApproval` 通过内部选项 `{ platformTestMode: true }` 二次断言平台管理员身份与本人发起，跳过商家权限检查（`approval.requiredPermission` / `lead.handoff`）与渐进授权/自动放行写回，彻底消除 403 与状态污染。

```ts
// [设计示意] apps/api/src/modules/agent/admin-agent-test.service.ts
function buildPlatformTestContext(adminUserId: UserId, traceId: TraceId): TenantContext {
  return {
    traceId,
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUserId,
    role: 'platform_admin',
  };
}

// [设计示意] apps/api/src/modules/agent/agent-hitl.service.ts（内部平台试跑分支）
// decideApproval(ctx, approvalId, input, opts?: { readonly platformTestMode?: boolean })
// if (opts?.platformTestMode) {
//   if (ctx.tenantId !== PLATFORM_TENANT_ID || !hasPermission(ctx.role, 'admin.agent.manage')) {
//     throw AppError.forbidden('非法调用平台试跑审批模式');
//   }
//   if (approval.requestedBy !== ctx.userId) {
//     throw AppError.forbidden('仅试跑会话创建者可审批该请求');
//   }
//   // 跳过 assertPermission(ctx, approval.requiredPermission) / assertPermission(ctx, 'lead.handoff')
//   // 跳过 temp_hire 扣费、updateProgressiveTrustInTx、writeHitlPreferenceMemoryInTx、autoApproveFuture 写回
// }

async function assertTestSessionFreshAndOwned(
  tx: TenantTx,
  adminUserId: UserId,
  agentCode: string,
  sessionId: SessionId,
  currentVersion: AgentPresetVersionRow | null,
): Promise<AgentSessionRow> {
  const session = await agentSessionRepository.findById(tx, PLATFORM_TENANT_ID, sessionId);
  if (!session || session.agentCode !== agentCode) {
    throw AppError.notFound('试跑会话不存在');
  }
  if (session.createdBy !== adminUserId) {
    throw AppError.forbidden('仅试跑会话创建者可继续操作或审批该会话');
  }
  if (
    !currentVersion ||
    session.presetConfigRevision === null ||
    session.presetConfigRevision !== currentVersion.configRevision
  ) {
    throw AppError.of({
      code: 'AGENT_TEST_SESSION_STALE',
      httpStatus: 409,
      message: '此会话使用旧配置，仅供查看。请新建会话重测。',
    });
  }
  return session;
}
```

---

## 6. 管理端前端自动保存与 3 Tab 状态协调（`apps/web-admin`）

- **拟新增文件**：`apps/web-admin/src/pages/agents/detail/useDraftAutoSave.ts`
- **审查重点**：
  1. 文本输入 450ms 防抖且尊重 `isComposing`（中文组词期间不提交）；开关/选项/批量规则确认后立即保存；
  2. 单飞串行队列（`inFlightPromise` + `dirtyPending`），旧响应不得覆盖新输入；
  3. 切换版本、Tab、员工或点击「试跑此版本」「版本对比」「灰度/发布」前调用 `flushPendingSave()`，失败时阻断后续动作并保留本地编辑（AC-09）。

```ts
// [设计示意] apps/web-admin/src/pages/agents/detail/useDraftAutoSave.ts
export interface DraftAutoSaveController {
  readonly state: 'IDLE' | 'SAVING' | 'ERROR' | 'CONFLICT';
  readonly errorMessage: string | null;
  readonly conflictServerVersion: AgentPresetVersionDto | null;
  readonly scheduleSave: (mode: 'DEBOUNCED' | 'IMMEDIATE') => void;
  readonly flushPendingSave: () => Promise<boolean>; // false 表示保存失败/校验报错，调用方不得继续切换
  readonly retrySave: () => Promise<boolean>;
  readonly discardLocalChanges: () => void;
}
```
