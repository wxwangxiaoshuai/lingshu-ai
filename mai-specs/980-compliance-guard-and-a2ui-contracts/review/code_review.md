# 代码评审报告：全域合规闸门、词库底座与双轨 A2UI/HITL 契约（980）

> 评审对象：Feature 980 当前工作区实现（基于 `HEAD = ad957f2`）
> 有效需求与设计来源：[spec/PRD.md](../spec/PRD.md)（v2） · [design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · [design/CODE_DESIGN.md](../design/CODE_DESIGN.md) · [review/design_review.md](design_review.md)
> 评审日期：2026-12-06 | 首轮评审：修改后重新审查 | **第 2 轮复评：建议合并（通过）**

## 1. 总体结论

**结论：建议合并（第 2 轮复评通过，无未关闭 P0/P1 阻断项）**

**复评依据**：
- 首轮识别的 **3 项 P1 阻断缺陷（CR-01、CR-02、CR-03）**、**2 项 P2 建议（CR-04、CR-05）** 及 DFA `safePhrases` 延迟小写优化均已完成最小有效修复并逐项核验通过；
- 真库 PG17（非超管 `lingshu_app` 角色）+ Redis 7 集成测试 `compliance.pg-redis.integration.test.ts`（含 CR-01~CR-05 回归断言）2/2 通过；全仓 `pnpm typecheck && pnpm test && pnpm build && pnpm check:constraints`（11 包全绿，L3 门禁 SQL: 12, TS: 465, UI: 218 全通过）退出码 0。

### 复评闭环记录（2026-12-06）

| 编号 | 原级别 | 当前状态 | 复核依据 |
|---|---|---|---|
| CR-01 | P1 | **已关闭** | [merchant-compliance.routes.ts](../../../apps/api/src/modules/compliance/merchant-compliance.routes.ts#L86-L115) 已新增 `resolveAuthoritativeIndustry`，强制优先绑定 `req.authTenant?.industry`；真库集成测试已验证美业租户不传或篡改 `industry='general'` 仍拦截 `美白淡斑`。 |
| CR-02 | P1 | **已关闭** | [compliance-merchant.service.ts](../../../apps/api/src/modules/compliance/compliance-merchant.service.ts#L317-L326) 已在候选入池前强制调用 `guardService.checkFields` 做 DFA 复检，命中 `BLOCK` 直接抛 `422 COMPLIANCE_BLOCKED`；真库集成测试已验证提交 `全网第一配方` 被拦截。 |
| CR-03 | P1 | **已关闭** | [compliance-admin.service.ts](../../../apps/api/src/modules/compliance/compliance-admin.service.ts#L29-L73) 与 [compliance-merchant.service.ts](../../../apps/api/src/modules/compliance/compliance-merchant.service.ts#L41-L180) 已捕获 PG `23505` 唯一索引冲突并转为 `409 RESOURCE_CONFLICT`；真库集成测试已验证重复平台词库编码与重复租户归一化词条均返回 409。 |
| CR-04 | P2 | **已关闭** | [compliance.repository.ts](../../../packages/db/src/repositories/compliance.repository.ts) 已拆分为 [compliance-platform.repository.ts](../../../packages/db/src/repositories/compliance-platform.repository.ts) 与 [compliance-tenant.repository.ts](../../../packages/db/src/repositories/compliance-tenant.repository.ts) 并保持统一门面导出；`dict.id as never` 已修正为 `dict.id as ComplianceDictId`。 |
| CR-05 | P2 | **已关闭** | [compliance.pg-redis.integration.test.ts](../../../apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts) 已补齐 `store_operator` 调词库管理返回 403 / 调 `/check` 返回 200，以及现役 `ACTIVE` 词遇新候选竞争触发自定义 `RewriteCandidateScorerPort` `+1500 bps` 胜出晋升的端到端回归测试。 |
| 性能建议 | 非阻断 | **已采纳** | [dfa-engine.ts](../../../packages/compliance/src/domain/dfa-engine.ts#L70-L140) 已改为延迟缓存 `lowerOriginalCache`，避免高命中长文本重复执行 `toLowerCase()`。 |

---

## 首轮评审历史记录（归档保留）

---

## 2. 评审范围、比较基线与 AC 证据矩阵

- **比较基线**：`HEAD = ad957f2` + 当前工作区全部已修改文件（12 个）与未跟踪新增模块（`packages/compliance/`、`apps/api/src/modules/compliance/`、`packages/db/migrations/0012_*`、`packages/db/src/schema/compliance.ts`、`packages/db/src/repositories/compliance*.ts`、`packages/db/src/seeds/compliance.seed.ts`、`packages/shared/src/{compliance,a2ui,a2ui-catalog,a2ui-stream-parser,hitl-handoff}.ts`）。
- **检查限制**：本次评审不涉及 Wave 3 前端 React 渲染器与 W2-3 真实外部 LLM/决策模型接入（属后续 Feature 范围）；评审期间未修改任何受审源码或测试。

| 验收标准 | 对应实现 | 验证证据 | 覆盖状态 |
|---|---|---|---|
| AC-01（五层词库、ownerScope、证件与 RLS） | `0012_*.sql`、`compliance-platform/tenant.repository.ts`、`compliance-merchant.service.ts`、`app.ts` | PG17（`lingshu_app`）真库集成测试通过（含 RLS 写 `PLATFORM` 0 行、行业词库强制绑定、重复 409） | **已覆盖** |
| AC-02（抗变体、防误杀、P95 ≤ 15ms） | `normalizer.ts`、`dfa-engine.ts` | `compliance.test.ts` 7/7 通过（含 DR-04 重叠替换与 5,000 词 P95 基准） | **已覆盖** |
| AC-03（结构化多字段检查） | `guard.service.ts`、`merchant-compliance.routes.ts` | 单测 + 真库集成测试通过 | **已覆盖** |
| AC-04（触达时段与 AI 标识） | `policy-checks.ts`、`compliance-merchant.service.ts` | 单测 + 真库集成测试通过 | **已覆盖** |
| AC-05（分层改写、二次复检、双层进化） | `guard.service.ts`、`compliance-merchant.service.ts`、`compliance-evolution.repository.ts` | 单测 + 真库集成测试通过（含反馈词 DFA 复检、现役词竞争打分、DR-08 同步平台池） | **已覆盖** |
| AC-06（Redis 热刷新与故障降级） | `versioned-snapshot.ts` | 单测故障降级 + 双实例 PG/Redis 真库热刷新通过 | **已覆盖** |
| AC-07（双端隔离、容量与 `audit_logs`） | `admin/merchant-compliance.routes.ts`、`pg-snapshot-loader.ts` | 真库集成测试验证跨端 401/403、`store_operator` 403、1001 批量 422、`audit_logs` 写入 | **已覆盖** |
| AC-08（A2UI v1.0、流式解析、清理 `a2ui.block`） | `a2ui.ts`、`a2ui-stream-parser.ts`、`realtime.ts` | `a2ui-hitl-handoff.test.ts` 逐字符分片单测通过；全仓检索 `a2ui.block` 零残留 | **已覆盖** |
| AC-09（Catalog 护栏、黑名单升轨、防篡改） | `a2ui-catalog.ts`、`a2ui.ts` | 单测覆盖多分隔符黑名单、递归特权键、零紫色、60 节点/深 6/64KB | **已覆盖** |
| AC-10（分级 HITL & 9 态 Handoff） | `hitl-handoff.ts` | 单测覆盖 9 态跃迁、1-based `hopCount` 边界（5 放行/6 拦截）、环路与 TTL | **已覆盖** |
| AC-11（`a2ui-patterns.md` & 全仓门禁） | `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md` | 全仓 `typecheck / test / build / check:constraints` 退出码 0 | **已覆盖** |

---

## 3. 关键发现清单

| 编号 | 级别 | 位置与真实行号 | 触发条件与问题机制 | 影响与归因 | 证据状态 / 是否阻断 | 最小修复与复验方式 |
|---|---|---|---|---|---|---|
| CR-01 | **P1** | [merchant-compliance.routes.ts](../../../apps/api/src/modules/compliance/merchant-compliance.routes.ts#L86-L100) 对照 [compliance.repository.ts](../../../packages/db/src/repositories/compliance.repository.ts#L636-L645) 与 [auth-identity.ts](../../../apps/api/src/infra/session/auth-identity.ts#L15) | **行业词库可被省略或篡改绕过**：`POST /compliance/check` 与 `/rewrite` 直接透传请求体中的可选 `body.industry`，未从鉴权态 `req.authTenant?.industry` 读取租户权威行业；当调用方不传 `industry`（或传 `general`）时，`loadEffectiveWordEntries` 中 `r.layer === 'PLATFORM_INDUSTRY'` 条件过滤掉全部行业词条。 | 美业/教培等强监管行业商家在不传 `industry` 时静默跳过全部平台行业红线词，直接违反 BR-01 五层词库叠加红线（本次新增）。 | **已确认（代码静态核实）** / **阻断合并** | 在 `merchant-compliance.routes.ts` 的 `/check` 与 `/rewrite` 中优先使用 `req.authTenant?.industry`（经 `TenantIndustrySchema.safeParse` 收窄）覆盖或兜底 `body.industry`；补充“美业商家不传 `industry` 仍拦截 `美白淡斑`”集成测试复验。 |
| CR-02 | **P1** | [compliance-merchant.service.ts](../../../apps/api/src/modules/compliance/compliance-merchant.service.ts#L291-L397) | **进化反馈候选词未做 DFA 合规复检**：`submitRewriteFeedback` 仅校验词级长度/标点（`isEligibleWordLevelCandidate`），未对 `effectiveReplacement`（含 `manualReplacement`）执行 DFA 合规检查即写入租户候选池、并在 3 次采纳后晋升 `ACTIVE` 且同步写入平台候选池（DR-08）。 | 商家误填或恶意提交含违禁词的替换短语（如将 `全网第一` 改为 `最有效`），连续提交 3 次即可晋升为 `ACTIVE` 静态词并污染平台候选池，违背 BR-07「任何改写产物必过二次 DFA」与零污染约束（本次新增）。 | **已确认（代码静态核实）** / **阻断合并** | 在 `submitRewriteFeedback` 写入候选池前调用 `deps.guardService.checkFields(ctx, { text: effectiveReplacement, channel: 'GENERAL' })`，若 `decision === 'BLOCK'` 直接抛 `AppError.complianceBlocked('替换短语本身触发合规拦截，无法纳入改写候选库')`；补充负向集成测试复验。 |
| CR-03 | **P1** | [compliance-admin.service.ts](../../../apps/api/src/modules/compliance/compliance-admin.service.ts#L45-L60)、[compliance-merchant.service.ts](../../../apps/api/src/modules/compliance/compliance-merchant.service.ts#L139-L154) 对照 [error-handler.ts](../../../apps/api/src/plugins/error-handler.ts#L43-L46) | **唯一索引冲突裸抛 `500`**：管理端重复创建同 `code` 平台词库（撞 `uq_cdict_platform_code`）或商家端重复添加同一归一化词条（撞 `uq_cword_dict_norm`）时，未捕获 PG `23505` 错误码，经全局错误处理器直接返回 `500 SYS_INTERNAL_ERROR`。 | 正常重复提交场景误触发 500 告警且前端无法给出明确“已存在”提示（本次新增）。 | **已确认（代码静态核实）** / **阻断合并** | 抽取 `isPgUniqueViolation(err)` 辅助函数（检测 `code === '23505'` 或 `cause?.code === '23505'`），在 `createDictionary` / `createEntry` 捕获后抛出 `AppError.conflict(...)`（409）；补充重复词条 409 集成断言复验。 |
| CR-04 | **P2** | [compliance.repository.ts](../../../packages/db/src/repositories/compliance.repository.ts)（657 行）、[compliance-merchant.service.ts](../../../apps/api/src/modules/compliance/compliance-merchant.service.ts)（412 行）、[compliance-admin.service.ts](../../../apps/api/src/modules/compliance/compliance-admin.service.ts)（400 行）、[guard.service.ts](../../../packages/compliance/src/guard.service.ts)（356 行）、[a2ui-catalog.ts](../../../packages/shared/src/a2ui-catalog.ts)（340 行） | **单文件超 300 行体量规范**，以及 [compliance-merchant.service.ts](../../../apps/api/src/modules/compliance/compliance-merchant.service.ts#L140) 存在一处 `dict.id as never` 类型强转。 | 657 行单仓储文件在后续 W2-3/W2-5 扩展词库查询与进化规则时会持续增加修改与审查成本；`as never` 削弱类型表达（本次新增）。 | **已确认** / **非阻断** | 将 `compliance.repository.ts` 按平台/租户拆为两个聚焦仓储文件，将 `dict.id as never` 改为 `dict.id as ComplianceDictId`；其余超 300 行文件在后续演进或本次修复时按职责拆分。 |
| CR-05 | **P2** | [compliance.pg-redis.integration.test.ts](../../../apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts) | **集成测试负向场景覆盖不完整**：缺少 ① `store_operator` 角色调用词库管理接口返回 403 的真实 HTTP 集成断言（AC-07）；② 已有租户 `ACTIVE` 词遇新候选竞争触发自定义 `RewriteCandidateScorerPort` `+10%` 防抖胜出/落败的端到端集成断言（AC-05）。 | 权限映射与防抖算法目前仅在单测层验证，集成装配层存在回归盲区（本次新增）。 | **已确认** / **非阻断** | 在 `compliance.pg-redis.integration.test.ts` 中补充 `store_operator` 403 与现役词竞争打分集成用例。 |

---

## 4. 待验证事项

| 事项 | 当前状态 | 完成条件 |
|---|---|---|
| 修复 CR-01（强制绑定租户权威行业）并补测 | **已完成** | 美业/教培租户调用 `/check` 不传或篡改 `industry` 仍准确命中行业词库 |
| 修复 CR-02（`/rewrite-feedback` 替换词 DFA 复检）并补测 | **已完成** | 传入含违禁词的 `candidateReplacement`/`manualReplacement` 返回 422 `COMPLIANCE_BLOCKED`，不落库 |
| 修复 CR-03（PG `23505` 转 409 `RESOURCE_CONFLICT`）并补测 | **已完成** | 重复创建平台词库编码或重复添加租户词条返回 409 |
| 复跑全仓门禁与 PG17+Redis7 集成测试 | **已完成** | `pnpm typecheck && pnpm test && pnpm build && pnpm check:constraints` 及 `compliance.pg-redis.integration.test.ts` 全绿 |

---

## 5. 其他建议

- **性能优化（非阻断）**：[dfa-engine.ts](../../../packages/compliance/src/domain/dfa-engine.ts#L70-L89) 中 `isCoveredBySafePhrases` 在每次命中时重复调用 `original.toLowerCase()`；可在 `scanWithDfa` 顶部延迟计算一次 `lowerOriginal`，进一步降低高命中长文本的临时字符串分配。
