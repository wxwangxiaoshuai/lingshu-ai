# 971 代码评审报告（Code Review）

> Feature：`971-agent-hitl-presets-skills-and-replay`（W2-5b）
> 第 1 轮评审基线：`HEAD @ ea0fc61723d7811dc57b95a7801e51d81d7196ea`
> 第 2 轮复评基线：`HEAD @ c18a355`（含当前工作区 971 未暂存修改与新增文件；工作区仍混有 973/974/983 等无关未提交改动，已按 971 规格范围隔离）
> 有效需求来源：[PRD.md](../spec/PRD.md)（FR-01 ~ FR-13、BR-01 ~ BR-12、AC-01 ~ AC-09）与 [TECH_DESIGN.md](../design/TECH_DESIGN.md)（已通过第 5 轮评审，关闭 DR-01 ~ DR-15）
> 评审日期：2026-12-10（第 1 轮 Request Changes → 第 2 轮 Approved）

[返回需求简报](../BRIEF.md) | [查看 PRD](../spec/PRD.md) | [查看技术方案](../design/TECH_DESIGN.md)

---

## 1. 总体结论

- **第 2 轮复评结论**：**建议合并（Approved）**
- **复评核心依据**：
  - 上一轮全部 **2 项 P0 阻断缺陷（CR-01、CR-02）**、**3 项 P1 重要缺陷（CR-03、CR-04、CR-05）** 以及 **2 项 P2 改进项（CR-06、CR-07）** 均已按最小有效路径完整修复并通过真机复验；仅剩 **CR-08（P2，非阻断）** 6 个后端文件略超 300 行红线作为后续可观测债保留，不阻断交付。
  - 上一轮列出的 **7 项待验证事项（AC-01 ~ AC-09 关键分支与 T6 `AgentSseStreamHub` 实时帧）** 已由新增真机集成测试 [agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts)（8 项全绿）完整补齐，且 `afterAll` / `finally` 清理彻底，零测试脏数据残留。
  - 全仓 `pnpm check:constraints`、`pnpm typecheck`（15 个包 / 25 tasks 全绿）及 `@lingshu/api`（3 files / 17 tests）、`@lingshu/agent-runtime`（3 files / 18 tests）、`@lingshu/agent-worker`（3 files / 9 tests，含真机 PG+Redis 集成测试）、`@lingshu/billing`（6 files / 34 tests）、`@lingshu/shared`（971 相关 3 files / 21 tests）全部通过。
  - **结项提交注意事项**：当前工作区仍混有其他 Feature 的无关未提交改动，执行 971 本地结项 `git commit` 时须严格按 971 文件清单分拣暂存。

<details>
<summary>第 1 轮评审历史结论（2026-12-10，Request Changes，已全部闭环）</summary>

- **评审结论**：修改后重新审查（Request Changes）
- **原阻断与重要项**：CR-01（P0，`AI_AGENT_CODES` 类型拓宽致全仓 typecheck 失败）、CR-02（P0，`agent-worker` 漏注 985 套餐策略致动态临时雇佣被免费放行）、CR-03（P1，`decideApproval` 幂等先于鉴权与锁及门店/IDOR 边界）、CR-04（P1，`INDUSTRY`/租户启用未检平台 `locked=true`）、CR-05（P1，Fork 沙箱 `platform_admin` 缺 `workspace.chat` 且未屏蔽 HITL 落库）。以上均已在第 2 轮关闭。

</details>

---

## 2. 范围、证据与检查矩阵

### 2.1 比较基线与变更范围

- **基线提交**：`ea0fc61723d7811dc57b95a7801e51d81d7196ea`（`main` 分支）
- **971 相关改动范围**：50 个已跟踪修改文件（`+1538 / -301`）+ 28 个新增未跟踪文件，覆盖 `packages/shared`、`packages/billing`、`packages/core-domains`、`packages/db`、`packages/agent-runtime`、`apps/agent-worker`、`apps/job-worker`、`apps/api`；**不涉及** `apps/web-merchant`、`apps/web-admin`、`packages/ui` 或 `apps/desktop-agent` 前端页面开发（故不触发 UI 双 Skill 审查门禁）。
- **工作区噪音提示**：当前工作区存在大量非 971 修改（如 `apps/web-admin`、`apps/web-merchant`、`packages/kb`、`packages/compliance`、`mai-specs/970-*`、`mai-specs/983-*` 等），结项提交前需严格按 971 文件清单分拣。

### 2.2 已执行命令与结果（第 2 轮复评实测）

| 检查项 | 命令 | 退出码 | 结果与观察 |
|---|---|---|---|
| 工程约束门禁 | `pnpm check:constraints` | `0` | 通过（SQL: 18, TS: 771, UI: 328；T1/T2/零物理外键/中文 COMMENT/UI 规范全绿） |
| 全仓 Typecheck | `pnpm typecheck` | `0` | **通过**：15 个包（25 tasks）全绿（CR-01 已关闭） |
| 971 & 972 API 真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts test/agent-runtime.pg-redis.integration.test.ts` | `0` | 通过（3 files, **17 tests passed**；真实 PG16 + Redis 7） |
| `@lingshu/agent-runtime` 测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-runtime test` | `0` | 通过（3 files, 18 tests passed） |
| `@lingshu/agent-worker` 真机测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-worker test` | `0` | 通过（3 files, **9 tests passed**，含 `worker-app.pg-redis.integration.test.ts` 5 项真机用例） |
| `@lingshu/billing` 测试 | `pnpm --filter @lingshu/billing test` | `0` | 通过（6 files, 34 tests passed，含 `quota.test.ts` 6 项） |
| `@lingshu/shared` 971 相关测试 | `pnpm --filter @lingshu/shared exec vitest run src/a2ui-hitl-handoff.test.ts src/jobs.test.ts src/shared.test.ts` | `0` | 通过（3 files, 21 tests passed） |
| Feature 产物路径校验 | `node .agents/skills/my-create-feature/scripts/validate-feature.mjs --feature mai-specs/971-agent-hitl-presets-skills-and-replay --artifact code-review` | `0` | `valid: true`, `issues: []` |

### 2.3 验收条件（AC-01 ~ AC-09）覆盖核对（第 2 轮更新）

| AC | 契约要求摘要 | 代码实现状态 | 测试/验证证据状态 | 第 2 轮复核说明 |
|---|---|---|---|---|
| **AC-01** | HITL 跨实例挂起、释放写锁/并发槽、方案 A+ 去重、写锁忙 `QUEUE_COALESCE` | 已实现 | **已覆盖** | 补齐同会话同 `actionType` 自动作废旧 `PENDING`（`CANCELLED`）及写锁忙 `QUEUED` → `finishOrDequeue` 接力 `HITL_RESUME` 真机验证 |
| **AC-02** | 可代批不前置 403、行内改稿 Zod + 980 按渠道复检、BLOCK 保 PENDING 422、diff 落库、记住偏好、双审计、幂等重放 | 已实现（CR-03 已关闭） | **已覆盖** | 补齐并发双击同键幂等、异单复键 409、无权角色重放 403、门店为空与同店 `store_operator` IDOR 防护验证 |
| **AC-03** | 拒绝带原因自动重试 vs 无原因静默结束、24h 超时惰性 409 + 981 定时清扫 | 已实现（CR-06 已关闭） | **已覆盖** | 补齐拒绝两分支、超期惰性 409、`listApprovals` 批量惰性过期及 `expireOverduePendingPlatform` 单 SQL 批量清扫验证 |
| **AC-04** | 连续 5 次原样批准计数（改稿不累加/驳回归零）、显式确认/撤回、门店隔离、L3 永禁降级 | 已实现 | **已覆盖** | 补齐 1~4→改稿保 4→第 5 次原样触发 `eligibleForUpgradeToAuto=true`→驳回归零全状态机验证 |
| **AC-05** | LITE 按次临时雇佣确认、余额不足 402 保 `PENDING`、一次性扣 `agent.temp_hire`、单会话免重复扣 | 已实现（CR-02 已关闭） | **已覆盖** | 补齐未授权员工 403 防白嫖、985 动态 `tempHireableAgents` 与真实单价展示、0 积分 402 保 `PENDING`、充值后扣费与第 2 轮免扣 `ALLOW` |
| **AC-06** | 11 员官方 Seed、自定义员工、灰度/回滚、代际保留、985 套餐正向联动与 `_customEnabledAgentsOverride` | 已实现（CR-01 已关闭） | **已覆盖** | 补齐 985 套餐正向联动与 `_customEnabledAgentsOverride`、Preset v1/v2 发布与回滚代际保留验证 |
| **AC-07** | 三层 Skill 覆盖顺序、`locked` 防覆写、层 2 目录摘要 + `skill_load` 按需加载 | 已实现（CR-04 已关闭） | **已覆盖** | 补齐平台 `locked=true` 拦截 `INDUSTRY` 创建与租户重新启用 403，以及 `skill_load` 实跑验证 |
| **AC-08** | L3 记忆双作用域权限、Token 预算裁剪、层 3 静态快照 `stablePrefixHash` 稳定、RLS 隔离 | 已实现 | **已覆盖** | 补齐超 1000 Token 记忆裁剪、连续两轮 System Prompt 字节级一致及跨租户 RLS 阻断验证 |
| **AC-09** | COS 脱敏回放、Dry-Run Fork 隔离、`≤30` 天 4 维观测聚合、`ADMIN_KILLED` 与租户/Preset 熔断 | 已实现（CR-05/CR-07 已关闭） | **已覆盖** | 补齐 Fork 沙箱 `skill_load` + L2 覆写只读工具放行零写库、观测 `totalSteps/avgStepsX100` 及 `AgentSseStreamHub` 实时推送 `hitl_approval`/`HITL_SUSPENDED`/`ADMIN_KILLED` 帧 |

---

## 3. 关键发现与第 2 轮闭环台账

| 编号 | 级别 | 第 2 轮状态 | 复核证据与位置 |
|---|---|---|---|
| **CR-01** | P0 | **已关闭** | [hitl-handoff.ts#L150](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/hitl-handoff.ts#L150) 恢复 `readonly OfficialAiAgentCode[]`；全仓 `pnpm typecheck` 15 包退出码 0 |
| **CR-02** | P0 | **已关闭** | 新增 [plan-policy.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/plan-policy.ts)，[worker-app.ts#L190-L194](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L190-L194) 注入动态策略与实时单价，[db-hitl-gate.ts#L230-L238](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts#L230-L238) 拦截 `DENIED` 抛 403；真机测试通过 |
| **CR-03** | P1 | **已关闭** | [agent-hitl.service.ts#L79,L243-L275](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L243-L275) 幂等检查移入分布式锁且在鉴权后、异单复键 409、修复门店为空与同店 `store_operator` IDOR；真机并发双击与权限测试通过 |
| **CR-04** | P1 | **已关闭** | [agent-skill.service.ts#L99-L116,L167-L178](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-skill.service.ts#L99-L116) 补齐 `INDUSTRY` 创建与租户重新启用 `locked=true` 403 拦截；真机测试通过 |
| **CR-05** | P1 | **已关闭** | [tool-plane.ts#L131-L138,L152,L197](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/tool-plane.ts#L131-L138) Dry-Run 放行 `platform_admin` 只读工具 `workspace.chat` 并跳过 `hitlGate` 写库；真机 Fork 沙箱测试通过 |
| **CR-06** | P2 | **已关闭** | [hitl-approval.repo.ts#L233-L251,L267-L287](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/hitl-approval.repo.ts#L233-L251) 与 [agent-hitl.service.ts#L212-L222](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L212-L222) 改为单条 `inArray` 批量 SQL 更新；真机测试通过 |
| **CR-07** | P2 | **已关闭** | [agent-observability.repo.ts#L31-L33,L114-L115](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/agent-observability.repo.ts#L31-L33) 新增 `totalSteps` 与 `avgStepsX100`；真机测试通过 |
| **CR-08** | P2 | **保留（非阻断）** | 6 个后端文件略超 300 行（`agent-hitl.service.ts` 402 行等），不阻断合并，后续迭代择机拆分 |

### CR-01（P0，阻断 → 已关闭）：`AI_AGENT_CODES` 类型拓宽导致全仓 `pnpm typecheck` 在 `apps/web-admin` 失败

- **位置**：
  - [hitl-handoff.ts#L142-L150](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/hitl-handoff.ts#L142-L150)
  - 受影响下游：[AdminManualSubscriptionModals.tsx#L330-L336](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/tenants/AdminManualSubscriptionModals.tsx#L330-L336)
- **触发条件与机制**：971 将 `AI_AGENT_CODES` 从强类型 `OfficialAiAgentCode[]` 改为 `OFFICIAL_AI_AGENT_CODES as readonly string[]`。下游未修改页面 `AdminManualSubscriptionModals.tsx:336` 遍历 `AI_AGENT_CODES` 并以 `AI_AGENT_CATALOG[code]!.name` 索引静态常量字典，在 strict TypeScript 下直接触发 `TS7053`。
- **影响**：全仓 `pnpm typecheck` 退出码 2 失败，违背 FR-13“保留独立类型避免破坏下游静态 `Record` 约束”与 T6“`pnpm typecheck` 全绿”交付门槛。
- **变更归因 / 证据**：新增（971 修改）；已通过 `pnpm typecheck` 实测复现。
- **最小修复**：在 [hitl-handoff.ts#L150](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/hitl-handoff.ts#L150) 保持 `export const AI_AGENT_CODES: readonly OfficialAiAgentCode[] = OFFICIAL_AI_AGENT_CODES;`（不再强制转型为 `readonly string[]`）。
- **复验方式**：重新执行 `pnpm typecheck`，确认 15 个包全部退出码 0。

### CR-02（P0，阻断）：`agent-worker` 未向 `createDbTempHireGateAdapter` 注入 `getPlanAgentPolicy` 与 `getTempHireUnitPoints`，导致动态套餐临时雇佣可被免费绕过

- **位置**：
  - [worker-app.ts#L189](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L189)
  - [db-hitl-gate.ts#L203-L235](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts#L203-L235)
- **触发条件与机制**：
  1. `worker-app.ts:189` 仅以 `createDbTempHireGateAdapter({ db: dbHandle.db })` 初始化，遗漏 `getPlanAgentPolicy` 与 `getTempHireUnitPoints`；
  2. 当运营在 985 `catalog_skus.payload` 为 `PLAN_LITE` 的 `tempHireableAgents` 新增自定义数字员工（如 `beauty_advisor`）时，`apps/api` 的 `createSession` 读到动态配置并放行建会话；
  3. 首轮消息到达 `agent-worker` 后，`db-hitl-gate.ts:214-228` 因缺少 `getPlanAgentPolicy` 而以 `planPolicy = undefined` 调用 `checkAgentAccess`，自定义员工不在硬编码 `TEMP_HIREABLE_AGENT_CODES` 中而返回 `DENIED`；
  4. 随后第 229 行 `if (access.decision !== 'TEMP_HIRE_ALLOWED') return { decision: 'ALLOW' };` 将 `DENIED` 当作无需临时雇佣直接放行，**完全跳过 `temp_hire_confirm` 确认卡与 `agent.temp_hire` 扣费**；
  5. 此外，`getTempHireUnitPoints` 缺失导致确认卡始终展示硬编码 `50` 积分，与 985 `pricing_meters('agent.temp_hire')` 实际扣费单价不一致。
- **影响**：商业化权益与计费门禁失效（LITE 租户可免费白嫖 985 动态配置进临时雇佣池的新建高阶员工），且确认卡价格展示失真。
- **变更归因 / 证据**：新增（971 实现）；沿调用链静态确证。
- **最小修复**：
  1. 在 `worker-app.ts` 装配 `getPlanAgentPolicy`（复用 `catalogPricingRepository.listActiveSkus(tx, 'PLAN')`）与 `getTempHireUnitPoints`（读取 `pricing_meters('agent.temp_hire')`）并传入 `createDbTempHireGateAdapter`；
  2. 在 `db-hitl-gate.ts:229` 区分 `INCLUDED` 与 `DENIED`：若为 `DENIED`（且非 `TRIAL` 兜底 `orchestrator`），不应静默 `ALLOW` 而应抛出 403 `AUTH_FORBIDDEN`。
- **复验方式**：新增真机集成测试：985 `PLAN_LITE` 动态添加自定义员工到 `tempHireableAgents`，验证 `worker-app` 首轮必然触发 `temp_hire_confirm` 且展示 985 真实单价。

### CR-03（P1，阻断）：`decideApproval` 幂等重放先于鉴权与分布式锁，且存在门店为空绕过与同店 IDOR

- **位置**：
  - [agent-hitl.service.ts#L79](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L79)
  - [agent-hitl.service.ts#L226-L260](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L226-L260)
- **触发条件与机制**：
  1. **未鉴权幂等重放 + 未校验同单**：第 240-245 行在 `loadAndAuthorizeApproval` 与 `lock.withLock` **之前**直接按 `idempotencyKey` 查库返回，且不检查 `replayed.id === approvalId`。无权用户传入已用 `idempotencyKey` 可绕过权限读取审批结果；客户端误用旧键到新审批单会静默返回旧单；
  2. **并发同键误报 409**：两个携带相同 `idempotencyKey` 的并发请求同时通过第 240 行，后进锁的请求在第 257 行因状态已非 `PENDING` 而抛 `409 HITL_APPROVAL_ALREADY_DECIDED`，违背 BR-02“重复相同 `idempotencyKey` 返回原结果”；
  3. **门店与角色边界**：第 79 行与第 233 行条件 `approval.storeId && ctx.storeId && approval.storeId !== ctx.storeId` 在非老板 `ctx.storeId` 为空时会跳过拦截；`getApproval` 未对 `store_operator` 校验 `row.requestedBy === ctx.userId`（与 `listApprovals:206` 口径不一致）。
- **影响**：审批权限边界漏洞、并发双击幂等失效。
- **变更归因 / 证据**：新增（971 实现）；静态路径确证。
- **最小修复**：将幂等检查移入 `withLock` 内且置于 `loadAndAuthorizeApproval` 之后：若 `approval.decisionIdempotencyKey === input.idempotencyKey` 返回 `{ approval, idempotentHit: true, resume: { mode: 'NONE' } }`；若同租户其他单已占用该 `idempotencyKey` 返回 409；门店校验改为 `approval.storeId && approval.storeId !== ctx.storeId`；`getApproval` 对 `store_operator` 增加 `row.requestedBy !== ctx.userId` 抛 403。
- **复验方式**：补充并发同键双击、无权角色重放与 `store_operator` 跨人查单 403 测试。

### CR-04（P1，建议修复）：`INDUSTRY` Skill 创建与租户 Skill 重新启用未校验平台 `locked=true` 锁定

- **位置**：
  - [agent-skill.service.ts#L82-L109](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-skill.service.ts#L82-L109)
  - [agent-skill.service.ts#L133-L173](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-skill.service.ts#L133-L173)
- **触发条件与机制**：BR-08 要求“若 `PLATFORM` 层 Skill 设置 `locked=true`，则禁止 `INDUSTRY` 与 `TENANT` 层创建或启用同 `skillCode`（返回 `403/422`）”。当前仅 `createTenantSkill:49-58` 做了检查，`createPlatformSkill` 创建 `INDUSTRY` Skill 与 `updateTenantSkill` 设置 `enabled: true` 均未检查。
- **影响**：写接口放行了被平台锁定的行业/租户技能，虽运行期 `resolveEffectiveSkills` 会忽略，但与 BR-08 契约不符且造成后台状态误导。
- **变更归因 / 证据**：新增（971 实现）；静态对照 BR-08 确证。
- **最小修复**：在 `createPlatformSkill`（`scope === 'INDUSTRY'`）与 `updateTenantSkill`（`input.enabled === true`）补充 `isLockedPlatformSkillPlatform` 检查，命中抛 `403 AGENT_SKILL_LOCKED`。
- **复验方式**：补充管理端创建与平台锁定同码 `INDUSTRY` Skill 返回 403 的用例。

### CR-05（P1，建议修复）：Fork 沙箱 `platform_admin` 缺少 `workspace.chat` 权限且未屏蔽非外部写工具的 HITL 落库

- **位置**：
  - [fork-sandbox.ts#L148-L159](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/fork-sandbox.ts#L148-L159)
  - [tool-plane.ts#L101-L191](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/tool-plane.ts#L101-L191)
  - [permissions.ts#L50-L71](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/permissions.ts#L50-L71)
- **触发条件与机制**：
  1. `fork-sandbox.ts:148-153` 以 `role: 'platform_admin'` 执行沙箱 Run，但 `platform_admin` 权限包不包含 `workspace.chat`。若复现会话调用内置只读工具 `skill_load`（`db-skill-catalog.ts:144`）或 `read_attachment`，`tool-plane.ts:131` 的 `assertPermission` 会抛 403 并降级为 `TOOL_EXECUTION_FAILED`，破坏复现保真度；
  2. `fork-sandbox.ts:158` 直接复用挂载了 `DbHitlGateAdapter` 的生产 `toolPlane`。若某 Preset 通过 `hitlActionOverrides` 将非 `isWriteExternal` 工具升级为 `L2_INLINE_CONFIRM`，`tool-plane.ts:101` 不会在 Dry-Run 分支拦截，而会进入第 146 行真实写入 `hitl_approvals` 表。
- **影响**：含只读工具的会话 Fork 沙箱复现失真；极端配置下沙箱会产生 `hitl_approvals` 脏数据。
- **变更归因 / 证据**：新增（971 实现）；静态调用链确证。
- **最小修复**：在 `tool-plane.ts` 中，当 `input.dryRun === true` 时：① 对 `platform_admin` 放行只读工具（`!spec.isWriteExternal`）的商家侧 `workspace.chat` 校验；② 在第 146 行跳过 `deps.hitlGate.evaluateBeforeTool`（或改为直接返回 Dry-Run 拦截记录），确保沙箱 100% 零写库。
- **复验方式**：在 Fork 沙箱测试中增加调用 `skill_load` 与被 `hitlActionOverrides` 升级的只读工具场景，断言执行成功且 `hitl_approvals` 无新增行。

### CR-06（P2，非阻断）：两处审批过期更新存在逐条循环 N+1 数据库 I/O

- **位置**：
  - [hitl-approval.repo.ts#L260-L267](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/hitl-approval.repo.ts#L260-L267)（定时清扫最多 500 次单条 `UPDATE`）
  - [agent-hitl.service.ts#L212-L216](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L212-L216)（`listApprovals` 循环内逐条开启 `withTenantTransaction`）
- **影响**：违背项目工程宪章铁律 #11（批量 I/O），在积压超期审批单时放大 PG 往返延迟与事务开销。
- **最小修复**：`expireOverduePendingPlatform` 改用单条 `inArray(hitlApprovals.id, candidateIds)` 批量更新；`listApprovals` 收集超期 ID 后单次事务批量更新。

### CR-07（P2，非阻断）：4 维观测 `summary` 缺少 PRD FR-11 要求的「平均步数」指标

- **位置**：[agent-observability.repo.ts#L18-L44,L97-L118](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/agent-observability.repo.ts#L18-L44)
- **说明**：PRD FR-11 效率与缓存维要求输出「平均步数、输入/输出 Token 总量、Prompt Cache 命中率」。当前 `runSummary` 未聚合 `step_count`，建议补充 `totalSteps` 与 `avgSteps`（或 `avgStepsX100` 整数）。

### CR-08（P2，非阻断）：6 个后端文件略超 300 行红线

- **位置**：
  - `apps/api/src/modules/agent/agent-hitl.service.ts`（381 行）
  - `apps/api/src/modules/agent/agent-preset.service.ts`（357 行）
  - `packages/agent-runtime/src/core/engine.ts`（329 行）
  - `packages/agent-runtime/src/coordination/redis-coordinator.ts`（319 行）
  - `packages/agent-runtime/src/core/types.ts`（307 行）
  - `apps/agent-worker/src/run-scheduler.ts`（302 行）
- **说明**：`TECH_DESIGN.md` T3 约定单文件 ≤ 300 行；虽 `check:constraints` 未阻断，建议修复 CR-01~CR-05 时顺手拆分辅助函数收敛体积。

---

## 4. 待验证事项（第 2 轮全部闭环）

上一轮列出的 7 项合并前置测试缺口已全部由 [agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts)（8 项真机集成用例，全绿）补齐，无剩余阻断项：

1. **AC-01 并发去重与排队接力**：已真机通过；
2. **AC-03 拒绝分流与超时清理**：已真机通过（含批量 SQL 清扫）；
3. **AC-04 渐进授权 5 次计数状态机**：已真机通过；
4. **AC-05 LITE 临时雇佣扣费闭环**：已真机通过（含 `finally` 还原 985 SKU）；
5. **AC-06 985 套餐动态联动与代际保留**：已真机通过；
6. **AC-08 缓存前缀稳定与 RLS 隔离**：已真机通过；
7. **T6 `AgentSseStreamHub` 实时帧**：已真机通过（`a2ui(hitl_approval)` + `done(HITL_SUSPENDED)` 与 `error(AGENT_ADMIN_KILLED)`）。

## 5. 其他建议（非阻断）

- **CR-08 文件体积收敛**：`agent-hitl.service.ts`（402 行）、`agent-preset.service.ts`（357 行）等可在后续 Wave 3 迭代顺手拆分辅助模块；
- **管理端启用 `INDUSTRY` Skill 二次校验**：`updatePlatformSkill` 在对已禁用的 `INDUSTRY` 技能执行 `enabled: true` 时可顺手复用 `isLockedPlatformSkillPlatform` 校验（当前运行期 `resolveEffectiveSkills` 已严格以平台 `locked=true` 优先，无运行期风险）。
