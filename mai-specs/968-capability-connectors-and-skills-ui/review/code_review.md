# 968 代码评审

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
