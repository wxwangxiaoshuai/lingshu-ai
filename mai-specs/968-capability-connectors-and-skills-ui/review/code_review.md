# 968 代码评审

## 增量复查修复复评 · 2026-12-11（HEAD `86a7f76` + 本地修复工作区）

**总体结论：建议合并（增量复查发现的 3 项 P1 阻断与 1 项 P2 均已关闭，无新增 P0/P1 缺陷）。**

### 范围与证据

- **比较对象**：Git HEAD `86a7f767bd52344247bfc2254967296596429950` 之上未提交修复工作区（14 个源码/测试文件，排除本报告后的内容指纹 `371b04d33c45323735100ab42c36e8c9ce7b3de90914d3ba80079ab68f20fcbe`）。
- **逐项复核结果**：

| 增量复查发现 | 复评结果与关闭证据 |
|---|---|
| P1 · AC-02 / FR-03 详情抽屉「测试连通」调 `dryRun: true` 恒报成功 | **已关闭**。后端新增 [probeConnector](../../../packages/capability-hub/src/services/connector.service.ts#L703-L793) 支持已启用/草稿连接器的无副作用真实探测（MCP 草稿落盘同步、已启用走只读工具发现、HTTP 做 SSRF 校验 + 凭证解析 + HEAD 探测，平台暂停态返回 409）；[merchant-capability.routes.ts:316-320](../../../apps/api/src/modules/capability/merchant-capability.routes.ts#L316-L320) 透传 `{ ok: true, durationMs }`；[ConnectorDetailDrawer.tsx:137-153](../../../apps/web-merchant/src/pages/agents/ConnectorDetailDrawer.tsx#L137-L153) 改为调用 `probeConnector`。真机 PG + Redis 用例 [capability-billing-oauth.pg-redis.test.ts:316-386](../../../packages/capability-hub/src/services/capability-billing-oauth.pg-redis.test.ts#L316-L386) 覆盖不可达地址、缺凭证、401 错误凭证、有效 HTTP 凭证、执行专员探测官方 MCP 与平台暂停拒绝；前端单测 [agents-workspace.test.tsx:220-245](../../../apps/web-merchant/src/pages/agents/agents-workspace.test.tsx#L220-L245) 验证失败/成功展示且不调用 `sandboxRun`。 |
| P1 · AC-08 / FR-09 `SchemaArgsForm` 数组/对象字段与空属性 Schema 无法逐字编辑 | **已关闭**。[SchemaArgsForm.tsx:44-120](../../../apps/web-admin/src/pages/connectors/SchemaArgsForm.tsx#L44-L120) 为 `array`/`object` 字段维护独立 `fieldDrafts`/`fieldErrors` 并在合法 JSON 时同步 `onChange`，空属性 Schema 统一绑定 `jsonDraft`；[ConnectorSandboxDrawer.tsx:106](../../../apps/web-admin/src/pages/connectors/ConnectorSandboxDrawer.tsx#L106) 为 `SchemaArgsForm` 增加 `key={currentTool.rawToolName}`。组件单测 [admin-connectors.test.tsx:178-226](../../../apps/web-admin/src/pages/connectors/admin-connectors.test.tsx#L178-L226) 覆盖逐步键入 `[`、`{` 后补全的完整路径。 |
| P1 · AC-01 / AC-10 / BR-01 管理端界面文案泄露「985」与「Skill 2.0」 | **已关闭**。已清理 [AdminConnectorsPage.tsx:70](../../../apps/web-admin/src/pages/connectors/AdminConnectorsPage.tsx#L70)、[ConnectorFormDrawer.tsx:152](../../../apps/web-admin/src/pages/connectors/ConnectorFormDrawer.tsx#L152)、[270](../../../apps/web-admin/src/pages/connectors/ConnectorFormDrawer.tsx#L270)、[274](../../../apps/web-admin/src/pages/connectors/ConnectorFormDrawer.tsx#L274)、[ConnectorSandboxDrawer.tsx:79](../../../apps/web-admin/src/pages/connectors/ConnectorSandboxDrawer.tsx#L79)、[142](../../../apps/web-admin/src/pages/connectors/ConnectorSandboxDrawer.tsx#L142)、[PlatformSkillDrawer.tsx:135](../../../apps/web-admin/src/pages/connectors/PlatformSkillDrawer.tsx#L135) 以及顺带排查出的 [routes.tsx:142](../../../apps/web-admin/src/router/routes.tsx#L142)；单测新增页面文本不匹配 `/985\|Skill 2\.0/` 断言。 |
| P2 · AC-04 / AC-09 技能抽屉按 `connector.id` 或 `namespacedToolName` 绑定时无法取消勾选 | **已关闭**。[PlatformSkillDrawer.tsx:71-89](../../../apps/web-admin/src/pages/connectors/PlatformSkillDrawer.tsx#L71-L89) 与 [TenantSkillDrawer.tsx:63-71](../../../apps/web-merchant/src/pages/agents/TenantSkillDrawer.tsx#L63-L71) 取消勾选时同时移除 `slug`/`id`（及 `rawToolName`/`namespacedToolName`），双端组件单测均覆盖按存量 ID 取消勾选并保存空数组。 |

### 本轮已执行验证（均退出码 `0`，仓库根目录 `d:\dev\lingshu-ai`）

- `pnpm --filter @lingshu/capability-hub build` & `pnpm --filter @lingshu/capability-hub --filter @lingshu/api --filter @lingshu/web-merchant --filter @lingshu/web-admin typecheck`：全部通过。
- `pnpm --filter @lingshu/web-merchant test agents workbench`：4 文件 23 项通过。
- `pnpm --filter @lingshu/web-admin test admin-connectors`：1 文件 4 项通过。
- 真机 PG + Redis（显式注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`）：
  - `pnpm --filter @lingshu/capability-hub test capability-billing-oauth.pg-redis`：1 文件 6 项通过（含 `afterAll` 零残留断言）。
  - `CAPABILITY_ALLOW_LOCALHOST_DEV=true pnpm --filter @lingshu/api exec vitest run capability-routes-hitl-replay.pg-redis.integration.test.ts`：1 文件 3 项通过。
- `pnpm check:constraints` & `git diff --check`：L3 工程约束（SQL: 19, TS: 881, UI: 395）、T1/T2、U1–U5/U7/U8 与 UI 规范校验全部通过。

### 双 UI 规范与可访问性复核

- `lingshu-ui-ux`：无紫粉、无原生表单/按钮标签、界面文案无内部编号与研发黑话。
- `web-design-guidelines`：本轮改动未引入新缺陷（`SchemaArgsForm` 内联错误经 `FormField error` 关联展示）；此前记录的 3 条非阻断 P2 建议（页面跳转使用 `<Link>`、`aria-controls`、U6 单文件体量提示）仍保持非阻断。

---

## 增量复查 · 2026-12-11（HEAD `0cdc582`）

**总体结论：修改后重新审查（存在 3 项新增确认的 P1 缺陷，均修复成本低）。**

### 范围与证据

- **比较基线与版本**：`b3c711624dc188e7dffd1171a7e0a401ccb77bd9..0cdc5829c64dacab25b18acb46b90ddbdc7cfff8`（工作区干净，无未提交变更；覆盖 968 交付提交 `2d97b75` 及后续涉及 968 UI/工作台的提交 `d9ae0f8`、`4a70087`）。
- **有效需求来源**：[PRD.md](../spec/PRD.md)（Profile: `standard`，AC-01 ~ AC-10，BR-01 ~ BR-08），参照 [TECH_DESIGN.md](../design/TECH_DESIGN.md)。
- **已执行验证**（均退出码 `0`，仓库根目录 `d:\dev\lingshu-ai`）：
  - `pnpm check:constraints` & `git diff --check`：L3 工程约束门禁（SQL/TS/UI、T1/T2、U1–U5/U7/U8）与 UI 规范校验全部通过。
  - `pnpm --filter @lingshu/web-merchant test agents workbench`：4 文件 21 项通过。
  - `pnpm --filter @lingshu/web-admin test admin-connectors`：1 文件 2 项通过。
  - `pnpm --filter @lingshu/ui exec vitest run connector-auth-card`：1 文件 8 项通过。
  - `pnpm --filter @lingshu/shared exec vitest run a2ui-actions capability.test`：2 文件 12 项通过。
  - 未重新执行真机 PG + Redis 集成测试（上轮 `2d97b75` 已实跑 13 项通过且后续提交未改动 `capability-hub` 与 `agent-runtime` 逻辑）。

### 关键发现

1. **P1 · AC-02 / FR-03 · 商家端连接器详情抽屉「测试连通」仍调 `dryRun: true`，恒报「连通正常」（阻断）**
   - **位置**：[ConnectorDetailDrawer.tsx:137-165](../../../apps/web-merchant/src/pages/agents/ConnectorDetailDrawer.tsx#L137-L165)、[connector.service.ts:773-815](../../../packages/capability-hub/src/services/connector.service.ts#L773-L815)
   - **触发条件与机制**：打开已连接连接器的详情抽屉并点击「测试连通」，前端调用 `sandboxRun(..., { dryRun: true })`。后端 `dryRun: true` 分支仅拼装本地 JSON 预览并固定返回 `{ ok: true }`，既不访问上游服务也不校验凭证，但抽屉展示「连通正常 · 耗时 Xms」。即使上游不可达或密钥已失效，仍给出虚假成功反馈（与初评 P1 #1 同源，向导已改用 `probeConnector`，详情抽屉遗漏）。
   - **归因与证据**：968 新增代码；静态调用链已确认。
   - **最小修复与复验**：后端为已启用/草稿连接器复用无业务副作用的真实探测逻辑（MCP 工具目录发现 / HTTP HEAD），详情抽屉「测试连通」改为调用真实探测；用不可达地址、错误凭证与有效上游分别回归验证。

2. **P1 · AC-08 / FR-09 · 管理端沙箱 `SchemaArgsForm` 的数组/对象字段与空属性 Schema 无法逐字编辑（阻断）**
   - **位置**：[SchemaArgsForm.tsx:97-116](../../../apps/web-admin/src/pages/connectors/SchemaArgsForm.tsx#L97-L116)、[SchemaArgsForm.tsx:177-196](../../../apps/web-admin/src/pages/connectors/SchemaArgsForm.tsx#L177-L196)
   - **触发条件与机制**：在 720px 沙箱试跑抽屉中，选择含 `array`/`object` 参数或无 `properties` 定义的工具并手工输入/删除字符。`184` 行与 `103` 行（`entries.length === 0 && !jsonMode`）将 `<Textarea value>` 直接绑定到 `JSON.stringify(...)`，`onChange` 遇到中间态非法 JSON 时静默忽略不更新状态，导致每次按键立即回弹为旧值。
   - **归因与证据**：968 新增代码；静态代码已确认。
   - **最小修复与复验**：为 `array`/`object` 字段维护独立文本草稿并在合法 JSON 时同步 `onChange`（非法时内联提示）；`entries.length === 0` 时直接使用 `jsonDraft` 作为受控值。补充组件输入单测覆盖逐步键入 `[`、`{` 后补全的流程。

3. **P1 · AC-01 / AC-10 / BR-01 · 管理端多处界面文案暴露需求编号「985」与内部术语「Skill 2.0」（阻断）**
   - **位置**：
     - [AdminConnectorsPage.tsx:70](../../../apps/web-admin/src/pages/connectors/AdminConnectorsPage.tsx#L70)（`985 工具计费项`、`Skill 2.0`）
     - [ConnectorFormDrawer.tsx:152](../../../apps/web-admin/src/pages/connectors/ConnectorFormDrawer.tsx#L152)、[270](../../../apps/web-admin/src/pages/connectors/ConnectorFormDrawer.tsx#L270)、[274](../../../apps/web-admin/src/pages/connectors/ConnectorFormDrawer.tsx#L274)（`985 计费项` / `985 收费项`）
     - [ConnectorSandboxDrawer.tsx:79](../../../apps/web-admin/src/pages/connectors/ConnectorSandboxDrawer.tsx#L79)、[142](../../../apps/web-admin/src/pages/connectors/ConnectorSandboxDrawer.tsx#L142)（`985 计费口径` / `985 预估扣费点数`）
     - [PlatformSkillDrawer.tsx:135](../../../apps/web-admin/src/pages/connectors/PlatformSkillDrawer.tsx#L135)（`Skill 2.0`）
   - **触发条件与机制**：平台运营打开 `/connectors`、连接器编辑抽屉、沙箱试跑抽屉或技能抽屉即见。直接违反 PRD `BR-01`、`AC-10` 与 `lingshu-ui-ux` §1.6 界面文案去研发化红线。
   - **归因与证据**：968 新增代码；静态代码已确认。
   - **最小修复与复验**：移除上述界面文案中的 `985` 编号，将 `Skill 2.0` 改为「技能」或「平台/行业技能」，并检查前端测试断言同步更新。

4. **P2 · AC-04 / AC-09 · 技能抽屉在存量数据按 `connector.id` 或 `namespacedToolName` 绑定时无法取消勾选（非阻断）**
   - **位置**：[PlatformSkillDrawer.tsx:71-81](../../../apps/web-admin/src/pages/connectors/PlatformSkillDrawer.tsx#L71-L81)、[235-236](../../../apps/web-admin/src/pages/connectors/PlatformSkillDrawer.tsx#L235-L236)、[253-254](../../../apps/web-admin/src/pages/connectors/PlatformSkillDrawer.tsx#L253-L254)；[TenantSkillDrawer.tsx:63-67](../../../apps/web-merchant/src/pages/agents/TenantSkillDrawer.tsx#L63-L67)、[168-174](../../../apps/web-merchant/src/pages/agents/TenantSkillDrawer.tsx#L168-L174)
   - **机制与修复**：`checked` 同时匹配 `slug`/`id`（及 `rawToolName`/`namespacedToolName`），但 `toggle*` 仅按 `slug`（或 `rawToolName`）增删，导致存量按 ID 绑定时无法取消勾选。取消勾选时应同时移除 `id` 与 `slug`（工具同理）。

### 双 UI 规范与可访问性审计摘要（`web-design-guidelines` 离线逐行）

- `lingshu-ui-ux` 门禁：`pnpm check:constraints` 全绿（U1–U5、U7、U8、零紫色、零原生表单/按钮标签、画廊登记均通过）；除上述 P1 文案泄露外未发现新红线违规。
- `web-design-guidelines` 非阻断（P2）：
  - `apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx:99`、`apps/web-merchant/src/pages/agents/SkillsLibraryTab.tsx:217`、`apps/web-merchant/src/pages/agents/ConnectorOAuthCallbackPage.tsx:123`、`apps/web-admin/src/pages/connectors/AdminOAuthCallbackPage.tsx:119`、`apps/web-merchant/src/pages/workbench/ConnectorQuickPicker.tsx:179` — 页面导航使用按钮回调而非 `<Link>`/`<a>`，缺少链接语义与修饰键新标签打开行为。
  - `packages/ui/src/ai/connector-auth-card.tsx:336` — 权限清单展开按钮已补 `aria-expanded`，建议补充 `aria-controls` 关联列表 `id`。
  - 单文件体量提示（U6）：`CustomConnectorWizardModal.tsx`（512 行）、`ConnectorDetailDrawer.tsx`（418 行）、`connector-auth-card.tsx`（376 行）、`ConnectorFormDrawer.tsx`（333 行）超过 300 行建议阈值。

### 待验证事项

- 上述 3 项 P1 修复后，需补跑对应前端单测与后端详情抽屉真实探测的真机 PG + Redis 集成测试，并复验 `pnpm check:constraints`。

---

## 复评 · 2026-12-11

**本轮六项 P1 已关闭。** 基于同一 Git HEAD 下的修复工作区复评。业务规格、Feature Phase 和路线图保持原状态。修复后工作区内容指纹（排除本报告）为 `e14a318411780436864220c4da5adebbcdb5ab76d5c60faf967915a33d957796`。

| 初评阻断 | 复评结果与证据 |
|---|---|
| AC-03 向导连通性及启用 | 初始直接保存为停用草稿，探测失败撤销临时凭证并清理草稿。成功后启用同一条草稿，前端回归覆盖未测、失败和重试成功。真机验证 HTTP 的缺凭证、错误凭证、成功探测，以及 MCP 发现工具。HTTP 探测要求至少一个无需路径参数且支持 HEAD 的接口；MCP 使用工具目录发现。见 [探测服务](../../../packages/capability-hub/src/services/connector.service.ts#L698) 和 [真机用例](../../../packages/capability-hub/src/services/capability-billing-oauth.pg-redis.test.ts#L284)。 |
| AC-05 本轮连接器范围 | API 保留空范围，运行时目录、显式预挂载和技能加载共用范围约束。Redis 排队合并采用显式范围交集，授权和审批恢复沿用原范围。用例覆盖默认、部分屏蔽、全部屏蔽、按 slug 加载及排队合并。见 [连接器范围解析](../../../packages/capability-hub/src/services/runtime-bridge.service.ts#L344) 和 [队列回归](../../../packages/agent-runtime/src/coordination/redis-agent-coordinator.pg-redis.test.ts#L196)。 |
| AC-06/07 跨会话续跑 | OAuth、手动状态查询及 API Key 完成时使用发起会话。其他会话保持原 SSE，来源会话标为未读。两条回归都让会话 B 已开始输出后再完成 A 的授权。见 [续跑宿主](../../../apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L547) 和 [跨会话回归](../../../apps/web-merchant/src/pages/workbench/workbench.test.tsx#L119)。 |
| AC-06 持续拦截弹窗 | 工作台宿主在输入框上方展示同一个 OAuth state 的新标签页链接。卡片继续使用既有 DIRECT_API，并提示链接位置。轮询精确查询授权记录，真实 API 验证本人可查及同租户他人返回 404。弹窗持续返回空值的测试验证链接与轮询结果。见 [工作台链接](../../../apps/web-merchant/src/pages/WorkbenchPage.tsx#L277) 和 [状态查询](../../../apps/web-merchant/src/api/capability-api.ts#L181)。 |
| AC-08 管理端沙箱 | 共用响应 DTO，真实管理端路由返回脱敏预览、截断标记和计费字段；平台试跑估算商家基准点数，实扣为零。真机分别验证官方付费工具估算和真实路由的脱敏输出。见 [管理端路由](../../../apps/api/src/modules/capability/admin-capability.routes.ts#L185) 和 [路由回归](../../../apps/api/test/capability-routes-hitl-replay.pg-redis.integration.test.ts#L163)。 |
| 真机测试数据清理 | 清理在显式 RLS 平台事务中按夹具标识执行，逐表断言清理结果。Redis 清理限定测试租户、已知会话、测试短信和临时计费项，平台缓存通过版本号失效。测试结束另以只读连接检查连接器、授权请求、用户、租户、计费项及沙箱审计，匹配记录均为 0。另查七组相关 Redis 键或前缀，匹配数均为 0。见 [数据库清理](../../../packages/db/src/testing/capability-fixture-cleanup.ts#L11)。 |

**验证结果。** 真机连接显式注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`。能力层 5 项、API 集成 3 项、过期任务 1 项、Redis 协调 4 项，共 13 项通过。API 沙箱测试仅本轮通过 `CAPABILITY_ALLOW_LOCALHOST_DEV=true` 连接本地上游夹具。商家端 20 项、管理端 2 项、授权卡 7 项、共享契约 12 项、运行时能力管道 4 项通过。受影响包构建或类型检查、工程门禁和 `git diff --check` 通过。

**仍待业务验收。** 第三方 OAuth 浏览器端到端流程、刷新后的实际 SSE 回放、四档视口与键盘焦点。初评的非阻断 UI 建议保留在下方；本轮已补充权限清单的展开状态和 MCP URL 输入语义。

---

## 初评归档

**原结论：修改后重新审查。** 向导会把未探测的连接显示为通过，商家在快选中屏蔽的连接器仍可能被调用，跨会话授权可能接管错误的 SSE，管理端真实沙箱响应也无法按预期展示。

## 范围与证据

- 2026-12-11，`main` 工作区，基线 `b3c711624dc188e7dffd1171a7e0a401ccb77bd9`。暂存区为空。审查已跟踪变更及 968 相关新增业务代码、测试和规格，沿既有 API、运行时及持久化路径追踪。评审前，按 `git ls-files -m -o --exclude-standard -z | xargs -0 git hash-object | shasum -a 256` 计算的工作区内容指纹为 `bc0d0f14aa4af152c01b490f17cc341798476db59e5baff7ec47293120adab60`。
- Profile 为 `standard`。以 [PRD](../spec/PRD.md) §9 为验收来源，参照 [技术方案](../design/TECH_DESIGN.md)、[设计复评](design_review.md) 和 [业务测试计划](../test/TEST_PLAN.md)。`FEATURE_LAYOUT.json` 缺失，报告采用技能默认路径。

## 阻断发现

以下缺陷均经静态调用链确认。

1. **P1 · AC-03 · 向导未验证连通性，仍可保存启用。** [CustomConnectorWizardModal.tsx:165](../../../apps/web-merchant/src/pages/agents/CustomConnectorWizardModal.tsx#L165) 创建跳过发现的停用草稿，再取首项工具调用 `dryRun: true`。无工具时直接判定通过，且 MCP 因跳过发现会进入这一分支。有工具时，[connector.service.ts:739](../../../packages/capability-hub/src/services/connector.service.ts#L739) 只构造预览记录，未访问上游。向导的 [完成并启用](../../../apps/web-merchant/src/pages/agents/CustomConnectorWizardModal.tsx#L471) 也可在未测或失败时点击。凭证、停用或沙箱请求一旦抛错，临时记录的清理不会执行。应为同一草稿提供无业务副作用的真实探测，只允许启用已通过探测的当前配置，并确保失败清理可重试。复验不可达地址、错误凭证、有效 MCP 和探测失败后的数据清理。
2. **P1 · AC-05 · 快选只控制预挂载，无法保证本轮屏蔽。** 新 UI 在 [useWorkbenchController.ts:406](../../../apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L406) 透传范围，但既有 [agent.service.ts:248](../../../apps/api/src/modules/agent/agent.service.ts#L248) 丢弃空数组。非空范围也只在 [engine-prepare.ts:148](../../../packages/agent-runtime/src/core/engine-prepare.ts#L148) 之后用于预挂载，目录摘要仍包含完整范围，[step-loop-tools.ts:70](../../../packages/agent-runtime/src/core/step-loop-tools.ts#L70) 的按需挂载也未应用范围。新增 UI 将这些既有行为暴露为用户可操作的契约。应保留缺省、空集合与非空集合语义，并让目录、技能依赖和运行时挂载使用同一允许范围。复验屏蔽一项及全部屏蔽后，运行时无法重新加载相应工具。现有前端测试只验证请求体。
3. **P1 · AC-06/07 · 授权完成时可能跨会话显示结果并中断当前输出。** 在会话 A 发起 OAuth 或保存密钥后切到 B，新增的 [OAuth 完成监听](../../../apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L612) 和 [密钥完成处理](../../../apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L638) 在异步操作结束后读取当前的 B，再把属于 A 的 `resumeRunId` 交给它。[subscribeRun](../../../apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L175) 会先中止当前 SSE，再替换共享的流式展示状态。按钮手动轮询存在同样问题。应在请求发起时绑定来源会话，仅在来源会话仍激活时接管 SSE，其他情况刷新来源会话状态。复验 B 正在输出时完成 A 的 OAuth 和密钥补齐。
4. **P1 · AC-06 · 弹窗持续受限时没有可用的兜底链接。** [oauth-popup.ts:45](../../../apps/web-merchant/src/pages/agents/oauth-popup.ts#L45) 已拿到授权 URL，但弹窗受限时没有回传 URL 或可导航入口。[授权卡](../../../packages/ui/src/ai/connector-auth-card.tsx#L179) 的“新窗口打开”重复同一弹窗调用。一直被拦截时，轮询只能持续读到待授权。应由宿主提供真正可打开且保留原授权状态的兜底入口。用始终返回 `null` 的弹窗环境复验完成授权及自动续跑。
5. **P1 · AC-08 · 管理端沙箱消费了后端未返回的字段。** [管理端 API 类型](../../../apps/web-admin/src/api/capability-api.ts#L17) 和 [沙箱抽屉](../../../apps/web-admin/src/pages/connectors/ConnectorSandboxDrawer.tsx#L157) 依赖 `responsePreview`、`responseTruncated` 和 `meterKey`。[路由](../../../apps/api/src/modules/capability/admin-capability.routes.ts#L185) 直接返回 [服务结果](../../../packages/capability-hub/src/services/connector.service.ts#L704)，只有 `output` 等字段，且平台上下文下预估分支固定为零。真实试跑会显示空响应，已绑定收费项会被标成“免费调用”。应统一共享响应契约，由后端明确提供脱敏预览及商家计费估算，区分估算与平台试跑实扣。以真实路由复验已绑定计费项的试跑。
6. **P1 · 测试数据隔离 · 受 RLS 约束的测试清理没有实际删除夹具。** [能力层测试](../../../packages/capability-hub/src/services/capability-billing-oauth.pg-redis.test.ts#L223)、[过期任务测试](../../../apps/job-worker/src/handlers/capability-auth-expire.pg-redis.test.ts#L35) 和 [API 路由回归](../../../apps/api/test/capability-routes-hitl-replay.pg-redis.integration.test.ts#L110) 通过裸连接删除数据并忽略异常，其中还引用了不存在的 `credit_ledger_entries`。本轮真机执行后实查发现测试连接器和授权请求仍在库中，已按本轮夹具 ID 在显式平台事务内定向清理，并清理测试租户 Redis 前缀。应改为按测试拥有的 ID/租户在有正确 RLS 上下文的事务内清理，再断言没有残留。

## UI 与可访问性检查

- P2 · `apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx:104`、`apps/web-merchant/src/pages/agents/ConnectorOAuthCallbackPage.tsx:123`、`apps/web-admin/src/pages/connectors/AdminOAuthCallbackPage.tsx:119` 等页面跳转使用按钮回调，缺少链接语义与修饰键打开行为。使用链接组件承载跳转。
- P2 · `packages/ui/src/ai/connector-auth-card.tsx:331` 权限清单展开按钮缺少 `aria-expanded`。补充展开状态，并关联受控列表。
- P2 · `apps/web-merchant/src/pages/agents/CustomConnectorWizardModal.tsx:262` MCP 地址用普通文本输入。补充 URL 类型、字段名和合适的自动填充设置。
- 已对照 v4 设计稿、语义原语和离线 Web 指南检查相关代码。工程门禁通过，四档视口、键盘焦点及真实浏览器弹窗行为没有实测。新增向导和授权卡分别为 486 和 364 行，超过项目单文件限制。

## 验收覆盖与验证结果

| 验收 | 本轮证据 |
|---|---|
| AC-01/02 | 商家工作区渲染测试通过。专家上下文跳转、官方凭证维护和安装设置的真实 UI 联调待验。 |
| AC-03 | 向导代码已接入，真实连通探测及启用门禁存在阻断。 |
| AC-04 | 组件测试覆盖专员只读边界。老板完整创建、编辑、删除的真实 API 联调待验。 |
| AC-05 | 工作台组件测试覆盖省略参数及选择后透传。运行时范围存在阻断。 |
| AC-06/07 | 卡片七态、回调防重、授权取消和过期任务的测试通过。跨会话续跑和持续弹窗拦截存在阻断，真实 OAuth、密钥后续 SSE 和刷新回放待验。 |
| AC-08/09 | 管理端两个组件测试通过，覆盖计费项 403 降级、沙箱交互、下线和技能页面基本行为。真实沙箱响应存在阻断，平台技能更新后商家可见待验。 |
| AC-10 | `pnpm check:constraints` 与 `git diff --check` 通过。桌面四档视口和浏览器辅助技术待验。 |

仓库根目录运行的验证均退出 0：

- `pnpm --filter @lingshu/web-merchant test agents workbench`（18 项），`pnpm --filter @lingshu/web-admin test admin-connectors`（2 项），`pnpm --filter @lingshu/ui exec vitest run connector-auth-card`（7 项），`pnpm --filter @lingshu/shared exec vitest run a2ui-actions capability.test`（12 项）。
- 显式注入本地 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL` 后运行 `pnpm --filter @lingshu/capability-hub test capability-billing-oauth.pg-redis`（4 项）、`pnpm --filter @lingshu/job-worker test capability-auth-expire.pg-redis`（1 项）、`pnpm --filter @lingshu/api exec vitest run capability-routes-hitl-replay.pg-redis.integration.test.ts`（2 项）。

下一步优先修复上述阻断项，补齐运行时连接器范围、真实沙箱契约和跨会话授权续跑回归，再执行 968 代码复评。

## 浏览器验收修复复核 · 2026-12-11

授权续跑的首次浏览器走查证实旧逻辑没有获取会话写锁，导致 SSE 文本无法归档。修复后复用 Redis 会话写锁、并发槽和排队交接，排队续跑沿用 OAuth 返回的 Run ID，工作台按 Run 去重订阅。正常弹窗和独立标签页路径均在刷新后恢复原会话、授权成功状态及真实归档内容。受控浮层在四档视口均恢复触发控件焦点，商家详情抽屉与规格统一为 560px。验收结果和清理证据见 [真机验收记录](../test/TEST_PLAN.md#2026-12-11-真机验收记录)。
