# 技术方案评审报告：全域合规闸门、词库底座与双轨 A2UI/HITL 契约（980）

> 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · [design/CODE_DESIGN.md](../design/CODE_DESIGN.md) · [design/TECH_DESIGN.html](../design/TECH_DESIGN.html)
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（v2）
> 代码基线核验：`packages/db`、`packages/shared`、`apps/api`、`.agents/rules/`、`lingshu-ui-ux`
> 首轮评审：2026-12-06（需要修改） | 复评日期：2026-12-06（**通过**）

## 总体结论

**结论：通过（复评通过，可进入编码实施）**

**复评依据**：
- 首轮评审识别的 **1 项 P0（DR-01）**、**6 项 P1（DR-02 ~ DR-07）** 及 **1 项 P2（DR-08）** 均已在 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 中完整修复并核验一致，未引入新的架构或契约风险；
- 剩余 **1 项 P2（DR-09）**（Emoji 插空变体归一化增强）明确留待后续按业务触发条件演进，不阻断当前 `AC-01` ~ `AC-11` 交付。

---

## 复评核验记录（2026-12-06）

| 编号 | 原级别 | 当前状态 | 复核依据 |
|---|---|---|---|
| DR-01 | P0 | **已解决** | `TECH_DESIGN.md §2.1.1` 与 `CODE_DESIGN.md §4` 已将 4 张表 `FORCE RLS` 显式拆分为 `FOR SELECT / INSERT / UPDATE / DELETE`，全部补齐 `current_setting('app.is_platform_admin', true) = 'true'` 放行分支，与 `withPlatformAdminTransaction` 及 `0003` 迁移一致。 |
| DR-02 | P1 | **已解决** | `SurfaceId` 前缀已由 `srf_` 改为未占用的 `sfc_`（`TECH_DESIGN.md §2.3.1`、`CODE_DESIGN.md §1`），避让 `SubscriptionRefundRecordId`。 |
| DR-03 | P1 | **已解决** | `CODE_DESIGN.md §1` 已采用多分隔符高危域正则 `/^(billing\|order\|credit\|publish\|outbound\|kyb\|team\|tenant)(?:[.:/_-]\|$)/`，并新增大小写不敏感递归检查函数 `findForbiddenPrivilegeKey`（补齐 `amount`，带深度上限 8）。 |
| DR-04 | P1 | **已解决** | `TECH_DESIGN.md §2.3.2` 与 `CODE_DESIGN.md §3` 已补齐 `mergeNonOverlappingForStaticReplace` 非重叠区间归并逻辑（`BLOCK > WARN`、同级取更长跨度），保障倒序替换不变量 `prev.end <= next.start`。 |
| DR-05 | P1 | **已解决** | `TECH_DESIGN.md` 与 `CODE_DESIGN.md §2` 已统一为 **9 态**状态机，并明确 `hopCount` 为 1-based（`hopCount < 1 \|\| hopCount > HANDOFF_MAX_HOPS`，允许 `1..5`，`6` 拦截），与 `BR-09` / `AC-10` 严格一致。 |
| DR-06 | P1 | **已解决** | 已锁定平台级 `audit_logs` 固定传 `PLATFORM_AUDIT_TENANT_ID = 'tn_platform' as TenantId`、平台 Redis 版本 Key 为 `ls:sys:compliance:dict_ver`、文件场景双键为 `bizDomain='compliance', bizScene='qualification_doc'`。 |
| DR-07 | P1 | **已解决** | 全目录检索确认 `design/` 下 3 个文件已清零 `ChatGPT` / `Jev` / `System-One` 外部品牌词。 |
| DR-08 | P2 | **已解决** | `TECH_DESIGN.md §2.1.2` 已补齐租户通用词晋升 `ACTIVE` 时同步 upsert 平台候选记录并重算 `distinct_tenant_count` 的最小路径（不引入额外异步 Job）。 |
| DR-09 | P2 | **延后接受** | 保持当前归一化范围，后续出现真实 Emoji 插空绕过样本时再按需扩展。 |

---

## 首轮评审历史记录（2026-12-06，归档保留）

> 以下为首轮评审时的原始发现与建议，均已按上表完成复核闭环。

---

## 本次审查重点与未覆盖范围

- **重点核查**：① 数据库表结构、`FORCE RLS` 策略与 `withPlatformAdminTransaction` / `withTenantTransaction` 的真实兼容性；② `packages/shared` 存量 ID、错误码、权限、Redis Key、SSE 契约的复用与冲突核验；③ `A2UIMixedStreamParser` 与安全护栏绕过路径推演；④ DFA 归一化、重叠区间替换与 Handoff 状态机边界；⑤ 双 UI 门禁与零外部品牌词约束。
- **未覆盖范围**：① W2-3 外部 LLM / 决策模型真实路由与提示词效果（属后续 Feature 范围）；② Wave 3 React 渲染器实现细节（仅核验契约与 `a2ui-patterns.md` 边界）。

---

## 关键发现清单

| 编号 | 级别 | 位置与证据 | 触发条件与影响 | 可执行修正建议 |
|---|---|---|---|---|
| DR-01 | **P0** | [CODE_DESIGN.md §4](../design/CODE_DESIGN.md#L281-L291) 对照 [packages/db/src/client.ts](../../../packages/db/src/client.ts#L104-L112)、[0003_rls_app_role_and_hardening.sql](../../../packages/db/migrations/0003_rls_app_role_and_hardening.sql#L14-L47) | **已证实问题**：`p_cword_select` 与 `p_cword_write` 未包含 `current_setting('app.is_platform_admin', true) = 'true'` 放行条件，且 `p_cword_write` 使用 `FOR ALL`。在 `FORCE ROW LEVEL SECURITY` 下，管理端通过 `withPlatformAdminTransaction` 写入 `owner_scope = 'PLATFORM'` 记录或跨租户查询/撤回 `TENANT` 白名单时，将被 PG 直接拒绝（`violates row-level security policy`）或返回 0 行（`compliance_dictionaries`、`compliance_rewrite_candidates`、`compliance_tenant_policies` 同理）。 | 全部 4 张表 RLS 策略统一对齐 `0003` 迁移规范：<br>1. `SELECT` 策略显式包含 `current_setting('app.is_platform_admin', true) = 'true' OR owner_scope = 'PLATFORM' OR tenant_id = current_setting('app.current_tenant_id', true)`；<br>2. 写策略显式拆分为 `FOR INSERT` / `FOR UPDATE` / `FOR DELETE`（避免与 `SELECT` 混用 `FOR ALL`），均允许 `current_setting('app.is_platform_admin', true) = 'true' OR (owner_scope = 'TENANT' AND tenant_id = current_setting('app.current_tenant_id', true))`；<br>3. `compliance_tenant_policies` 同样加 `app.is_platform_admin = 'true'` 分支。 |
| DR-02 | **P1** | [TECH_DESIGN.md §2.3.1](../design/TECH_DESIGN.md#L182) 对照 [packages/shared/src/ids.ts](../../../packages/shared/src/ids.ts#L64) 与 [#L132](../../../packages/shared/src/ids.ts#L132) | **已证实问题**：方案计划为 `SurfaceId` 使用前缀 `srf_`，但 `srf_` 已被现有 `SubscriptionRefundRecordId`（`订阅退款记录 ID`）占用。共用前缀会破坏 Branded ID 全局唯一性，导致运行期 Zod 校验和链路排障混淆。 | 将 `SurfaceId` 前缀改为未占用前缀（如 `sfc_` 或 `a2s_`），并在 `TECH_DESIGN.md §2.3.1` 更新。 |
| DR-03 | **P1** | [CODE_DESIGN.md §1](../design/CODE_DESIGN.md#L17-L20)、[#L38-L60](../design/CODE_DESIGN.md#L38-L60) 对照 [PRD.md AC-09](../spec/PRD.md#L283-L284) | **已证实问题**：`evaluateA2UIActionGuard` 存在两处绕过缺口：<br>1. 仅扫描 `payload` 顶层 key，且 `forbiddenKeys` 遗漏了 AC-09 明确要求的 `amount`；若客户端将特权字段嵌套在 `formValues`（如 `{ formValues: { approved: true, amount: 0 } }`）或改写大小写，可绕过拦截；<br>2. 高危写域黑名单仅按点号前缀 `startsWith('billing.')` 匹配，LLM 若输出 `billing_charge` / `billing:charge` / `publish/xhs` 等变体将逃逸升轨护栏。 | 1. 将 `forbiddenKeys` 统一小写并补齐 `amount`，改为递归遍历 `payload`（含 `formValues` 与嵌套对象/数组，带深度上限防恶意载荷）；<br>2. 高危写域匹配改为正则分隔符边界：`/^(billing\|order\|credit\|publish\|outbound\|kyb\|team\|tenant)([.:/_-]\|$)/`，同时覆盖裸域名与多分隔符变体。 |
| DR-04 | **P1** | [TECH_DESIGN.md §2.3.2](../design/TECH_DESIGN.md#L192)、[CODE_DESIGN.md §3](../design/CODE_DESIGN.md#L244) | **潜在缺陷**：DFA 结果仅说明“合并同区间命中取 `BLOCK > WARN`”，未定义**嵌套或部分重叠区间**（如词库同时命中 `"全网第一"` `[0,4)` 与 `"第一"` `[2,4)`）的归并规则。若未做非重叠归并，Tier 1 的 `applyStaticReplacementsReverse` 按倒序依次 `slice` 替换会撕裂或错位已替换片段。 | 在 `packages/compliance` 中明确区间归并规则：在 `applyStaticReplacementsReverse` 执行前（或 DFA 输出阶段）按优先级归并重叠区间（`BLOCK > WARN`，同级取更长跨度、再按起点靠前），保证进入倒序替换的命中列表严格满足 `prev.end <= next.start`。 |
| DR-05 | **P1** | [CODE_DESIGN.md §2](../design/CODE_DESIGN.md#L145-L167)、[TECH_DESIGN.md §2.3.1](../design/TECH_DESIGN.md#L180) 对照 [PRD.md BR-09/AC-10](../spec/PRD.md#L167) | **已证实问题**：<br>1. `validateHandoffGuard` 判断 `packet.hopCount >= HANDOFF_MAX_HOPS`（`5`），与 `BR-09`（`hopCount <= 5`）及 `AC-10`（`hopCount=6` 超限）边界冲突；若 `hopCount` 为 1-based 当前跳数，第 5 跳会被误拦；<br>2. 文档称“8 态状态机”，但 `HANDOFF_ALLOWED_TRANSITIONS` 实际包含 **9 个状态**（`CREATED / PENDING_GATE / DISPATCHED / ACCEPTED / COMPLETED / REJECTED / FAILED / EXPIRED / CANCELLED`）。 | 1. 明确 `hopCount` 语义（建议定义为 1-based 当前交接跳数，校验改为 `packet.hopCount > HANDOFF_MAX_HOPS`，使 `hopCount = 5` 放行、`hopCount = 6` 拦截，严格匹配 `BR-09` 与 `AC-10`）；<br>2. 统一将 `TECH_DESIGN.md` / `CODE_DESIGN.md` 的状态机描述修正为“9 态状态机”（4 非终态 + 5 终态）。 |
| DR-06 | **P1** | [TECH_DESIGN.md §1.1/§2.1.2/§2.3.4](../design/TECH_DESIGN.md#L117)、[#L208](../design/TECH_DESIGN.md#L208) 对照 [packages/db/src/schema/tenant.ts](../../../packages/db/src/schema/tenant.ts#L228-L229)、[packages/shared/src/tenant.ts](../../../packages/shared/src/tenant.ts#L31-L33)、[apps/api/src/app.ts](../../../apps/api/src/app.ts#L476-L491) | **已证实契约口径缺口**：<br>1. `audit_logs.tenant_id` 为 `NOT NULL` 且 `auditRepository.append` 必填 `tenantId`，方案未明确平台词库变更（`owner_scope='PLATFORM'`）写入 `audit_logs` 时 `tenantId` 填什么；<br>2. 平台 Redis 版本 Key 在 `TECH_DESIGN.md:117` 为 `ls:sys:compliance:dict_ver`（符合 `05-saas-security-billing.md` 与 `RedisKeys.system`），但 `PRD.md BR-04:162` 写为 `ls:platform:compliance:dict_ver`；<br>3. 文件场景在多处称 `compliance_qualification`，而 `§2.3.4` 注册为双键 `bizDomain='compliance', bizScene='qualification_doc'`。 | 在 `TECH_DESIGN.md` 中显式锁定三处契约：<br>1. 平台级合规操作写 `audit_logs` 统一传入平台租户常量 `'tn_platform' as TenantId`（与 `tenant.ts:228` 注释一致）；<br>2. 明确 Redis 平台版本 Key 以 `ls:sys:compliance:dict_ver`（经 `RedisKeys.system('compliance', 'dict_ver')` 构造）为唯一标准；<br>3. 显式说明 `compliance_qualification` 为业务简称，底层 `FileScenePolicyRegistry` 注册键为 `{ bizDomain: 'compliance', bizScene: 'qualification_doc' }`。 |
| DR-07 | **P1** | [CODE_DESIGN.md §1](../design/CODE_DESIGN.md#L64)、[§3](../design/CODE_DESIGN.md#L219) 对照 `AGENTS.md` 硬约束 #1 与 [PRD.md BR-10](../spec/PRD.md#L168) | **已证实规范冲突**：`CODE_DESIGN.md` 示意代码注释中包含外部产品名 `ChatGPT 式`（第 64 行）与 `Jev`（第 219 行）。若开发者参照注释落入生产源码，将直接违反“严禁在代码标识符和源码注释中体现任何外部产品/竞品品牌名称”的硬约束。 | 清理 `CODE_DESIGN.md` 注释中的外部产品名，改为中立技术表述（如“自然语言与 `<a2ui>` JSONL 交错流式解析”、“轻量决策模型打分 Port”），并在实施阶段严禁外部品牌词进入源码与注释。 |
| DR-08 | **P2** | [TECH_DESIGN.md §2.1.2](../design/TECH_DESIGN.md#L127-L132) 与 [§2.1.3](../design/TECH_DESIGN.md#L150-L151) | **闭环缺口**：管理端暴露了平台级进化候选池查询与裁决接口（`GET /admin/compliance/evolution-candidates`、`POST .../decision`），但 `§2.1.2` 仅描述了租户候选池的写入与晋升，未交代租户候选词何时、如何进入 `owner_scope = 'PLATFORM'` 候选池，导致 980 内管理端该接口查不到任何数据。 | 采用最小复杂度同步路径（不引入异步定时聚合 Job）：在租户级候选词晋升为 `ACTIVE`（且通过 `isGenericEnough` 校验）时，在同一流程中按 `(normalized_word, candidate_replacement)` upsert 一条 `owner_scope = 'PLATFORM'` 候选记录并更新 `distinct_tenant_count` 与聚合统计，供管理端审阅晋升。 |
| DR-09 | **P2** | [CODE_DESIGN.md §3](../design/CODE_DESIGN.md#L198-L215) | **增强建议**：`IGNORED_SEPARATOR_RE` 覆盖了零宽字符与常见标点，但未覆盖 Emoji 插空变体（如小红书常见的 `最🔥有效`）。 | 当前可保持不变以控制范围；若后续小红书业务出现 Emoji 绕过样本，可在确认不引起误杀后将 `\p{Extended_Pictographic}` 纳入归一化过滤（注意 UTF-16 代理对 `codePointAt` 步进 2 个码元，确保 `normToOrigStart/End` 仍精确）。 |

---

## 必须补齐 / 可延后 / 保持现状

- **本次必须修正（进入实现前落实）**：
  - `DR-01`（P0）：补齐 4 张表 `FORCE RLS` 的 `app.is_platform_admin = 'true'` 放行分支与读写策略拆分；
  - `DR-02` ~ `DR-07`（P1）：更换 `SurfaceId` 前缀、加固 `evaluateA2UIActionGuard` 递归键检查与多分隔符正则、补充 DFA 重叠区间归并规则、统一 Handoff `hopCount > 5` 与 9 态描述、锁定平台审计 `tn_platform` / Redis `ls:sys:` / 文件场景双键口径、清理代码注释中的外部品牌词。
- **建议同步补齐（成本极低）**：
  - `DR-08`（P2）：补齐租户 `ACTIVE` 进化词同步 upsert 平台候选池的最小路径，确保管理端进化候选审核接口可验收。
- **可延后（不加入本次任务）**：
  - `DR-09`（P2）：Emoji 插空变体归一化增强（触发条件：真实业务出现 Emoji 绕过样本）。
- **保持现状（认可设计，无需改动）**：
  - 4 表模型（零物理外键 + 显式 `ownerScope` + 复用 `audit_logs` 与 `storage_files`）；
  - `packages/compliance` 纯领域包与 5 个 Port 边界；
  - 清理零引用的 `a2ui.block` 升级为 `a2ui.surface`；
  - Redis 版本热刷新 + 进程内单飞防击穿 + 500ms 超时降级本地快照策略。

---

## 业务测试缺口回传

- 现有 AC-01 ~ AC-11 覆盖度良好，建议在实施与集成测试阶段显式补充以下 3 个反例用例（由编排者决定是否写入测试计划）：
  1. **管理端 `withPlatformAdminTransaction` 写平台词库 + 跨租户巡检/撤回白名单**真库测试（直接验证 `DR-01` 修复）；
  2. **嵌套 `formValues: { approved: true, amount: 0 }` 与非点号高危动作名 `billing_charge`** 护栏反例单测（直接验证 `DR-03` 修复）；
  3. **嵌套重叠违禁词（如 `"全网第一"` 与 `"第一"`）同时命中后执行 Tier 1 静态替换**单测（直接验证 `DR-04` 修复）。
