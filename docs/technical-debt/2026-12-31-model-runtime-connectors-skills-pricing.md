# model-runtime、连接器、技能与积分计价规则深度评审与技术债分析

> 范围：`packages/model-runtime/src/**`、`apps/api/src/modules/model-gateway/**`、`packages/capability-hub/src/**`、`apps/api/src/modules/capability/**`、`packages/core-domains/src/{agent-ops,catalog-pricing}/**`、`packages/billing/src/domain/**`、`apps/api/src/modules/catalog-pricing/**`、`packages/agent-runtime/src/{core,adapters}/*`（技能/工具面/模型适配）、`apps/agent-worker/src/system-packs/*`（计费接线点）
> 基线：HEAD `7e459db`（未暂存/未跟踪改动仅位于 `docs/design/website.html` 与 `docs/design/website-assets/*`，与本次审计域零重叠）
> 日期：2026-12-31 · 请求：用户发起 `/my-analyze-debt` 深度审查 · 模板：`.agents/skills/my-analyze-debt/assets/templates/DEBT_ANALYSIS.tmpl.md`
> 覆盖：上述四大模块全量核心后端与 Runtime 源码、DB Repository 关键查询、跨模块计费与安全对接点、静态约束门禁
> 未覆盖：前端 `apps/web-merchant` / `apps/web-admin` 页面与表单组件、未执行本地 PG/Redis 集成测试（遵守静态取证边界）、`model-gateway.service.ts` L801–1858 与 `packages/db/src/seeds/capability-connectors.seed.ts` 未逐行通读

---

## 结论与首要行动

本次对 **model-runtime、连接器（capability-hub）、技能（skills）与积分计价规则（catalog-pricing / metering）** 四大模块及跨模块对接链路进行了四路并行深度审查与主审源码逐行反例复核。结论如下：

- **总体基线健康度**：
  - 全仓 `pnpm check:constraints`（30/30 约束测试 + UI 规范校验）全部通过；
  - 计价纯函数（`usage-metering.ts`、`media-metering.ts`）BigInt 精度与 27 个业务 `meterKey` 全仓 SSOT 对齐良好；
  - 技能模块多租户 `createTenantScope` 隔离与权限守卫、`model-runtime` Webhook 零信任唤醒与 Redis Key 命名空间、`capability-hub` 无进程内状态熔断器设计均符合工程宪章要求。
- **但已证实存在 6 项 P0 级阻断/安全/资金缺陷与 12 项 P1 级高优缺陷**（均经源码逐行核实），集中在四条高危主干：
  1. **连接器运行时阻断与高危安全漏洞（P0）**：`createSafeLookup` 忽略 Node 24 默认 `options.all === true`，导致**所有真实域名外部 HTTP/MCP/OAuth 请求在 Node 24 下必崩（`ERR_INVALID_IP_ADDRESS`）**；OAuth `clientSecret` 明文存 `auth_config` 且在 `GET /connectors` 对全员无脱敏泄漏；`sandboxRunTool` 缺失状态/开关/RBAC/HITL 门禁可绕过平台紧急下线与 L3 审批；管理端一键熔断与商家运行期 Redis Key 维度不一致致 `MARKETPLACE` 熔断完全失效。
  2. **model-runtime 资金泄漏、明文落库与 SSRF 绕过（P0/P1）**：同步/流式管线候选重试对已派发 Hold 调 `markInterrupted` 后继续切备，致前序 Hold 永久卡冻或双模型双扣；`runtime-pipeline` / `stream-pipeline` 漏调 `redactPayload` 将聊天明文与大体积 Base64 原图直接写入观测表；Node 规范化的 IPv6 映射地址 `::ffff:a9fe:a9fe` Fail-Open 绕过云元数据 SSRF 校验；`model-async-hands` 丢失 `speech.asr` 转写正文。
  3. **技能预载契约断裂与脏数据写入（P0/P1）**：工作台首轮预载 `selectedSkillCodes` 仅拼正文未挂载 `requiredSystemPacks`/`requiredConnectors`（并伴随 22 次 DB 事务 N+1 放大与 200k 字无界膨胀）；总管家写技能工具 `category` 枚举 5 项中有 4 项与 SSOT 漂移，直接写入非法分类致前端编辑保存 400；三层技能合并规则在 Service/Dossier/Runtime 三处分叉。
  4. **跨模块计费对接漏口与缓存回填（P1）**：`open-web.pack` 搜索异常返回文本致失败仍扣 2 分；`platform-connector-invoker` 忽略 MCP `isError: true` 既扣分又污染 24h 全平台共享缓存，且 `idempotencyKey` 含 `Date.now()`；`async-job-engine` 遗漏 `PLATFORM_WAIVED`；3 处预检误用毛余额 `availablePoints` 或将输入审核排在余额预检之前；`catalog-pricing.cache` 活跃列表仍用裸 `SET` 存在改价并发旧列表回填窗口。
- **系统性技术债共确认 8 项（D-001 ~ D-008）**：核心驱动根因为「跨模块预检/计费多源重复拼装」「Skill 三层解析与挂载契约多点分叉」「双套 SSRF/凭证基座各自演进」「熔断与重试状态机缺统一收敛协议」「脱敏观测/审计旁路」以及「高频入口 N+1 与核心服务文件膨胀」。
- **首要行动建议**：**优先采纳 B（MVP 紧急止血 + 契约对齐）**，先用小步、无破环性变更的补丁立即修复全部 6 项 P0 与 12 项 P1 缺陷（补齐对应负例单测与真机集成测试），再按业务演进触发条件推进 A（全局最优：统一 SSRF/凭证安全基座、统一预检与计费 Facade、收敛 Skill 单一合并真源并拆分超大服务文件）。

---

## 一、紧急正确性、安全与资金 Bug 清单（独立于债务排序，须优先处置）

> 下表所列缺陷均经真实源码读取与主审复核证实，已合并跨路重复项并排除误报。

| 编号 | 级别 | 所属模块 | 精确位置（文件 / 符号 / 行号） | 缺陷机制与真实后果 |
|---|---|---|---|---|
| **B-01** | **P0** | 连接器 | `packages/capability-hub/src/security/ssrf-fetch.ts:16-36` (`createSafeLookup`) | 忽略 Node 24 默认 `autoSelectFamily: true` 传入的 `options.all === true`，始终以单 IP 签名 `callback(null, first.address, first.family)` 返回。**后果**：所有真实域名外部 HTTP Bridge / MCP / OAuth 2.1 请求在 Node 24 下直接抛 `ERR_INVALID_IP_ADDRESS` 崩溃（单测因用 `127.0.0.1` 跳过 `lookup` 未暴露）。 |
| **B-02** | **P0** | 连接器 | `packages/capability-hub/src/services/oauth21.service.ts:169-174` (`resolveOAuthClient`)；`connector.service.ts:199` (`toConnectorDto`)；`merchant-capability.routes.ts:127,252` | 预注册 OAuth `clientSecret` 明文存于 `connectors.auth_config`，且 `toConnectorDto` 将 `authConfig` 原样下发。**后果**：任何仅具 `workspace.chat` 权限的商家成员均可经 `GET /connectors` 明文读取平台或租户 OAuth `clientSecret`。 |
| **B-03** | **P0** | model-runtime | `packages/model-runtime/src/core/runtime-pipeline.ts:666-675`；`stream-pipeline.ts:455-464` | 候选重试（Fallback）时对已派发 Hold 调 `markInterrupted`（置为长期冻结 `FEE_UNKNOWN`）后继续切入候选 2 建新 Hold。**后果**：429/401/403 明确拒单的前序 Hold 泄漏卡冻且脱离观测日志；超时/503（`UPSTREAM_UNKNOWN`）切备导致双模型执行双扣（对照 `async-job-engine.ts:530-551` 正确区分了 `UPSTREAM_REJECTED` 与 `UPSTREAM_UNKNOWN`）。 |
| **B-04** | **P0** | model-runtime | `packages/model-runtime/src/core/runtime-pipeline.ts:40,312-313,614-615`；`stream-pipeline.ts:21,103-104` | 已导入 `redactPayload` 却未调用，直接 `JSON.stringify(plainReqJson)` 写入 `redactedRequestBody`（`runtime-pipeline` 响应体亦未脱敏截断）。**后果**：手机号、身份证、Token 及多 MB Base64 原图明文落入 `model_invocation_logs`，违背脱敏铁律且致表急剧膨胀。 |
| **B-05** | **P0** | 技能 / Runtime | `packages/agent-runtime/src/core/engine-prepare.ts:768-789` (`prepareRunContext`)；`db-skill-catalog.ts:169-172` | 首轮预载 `selectedSkillCodes` 仅拼正文进 `systemPromptExtras`，**未联动挂载 `requiredSystemPacks` 与 `requiredConnectors`**（29 平台 + 24 行业种子均依赖该字段），导致模型直调工具报 `TOOL_NOT_FOUND`；同时循环 N+1 调 `loadSkillContent`（10 技能 = 22 次 DB 事务）且无总字数截断（极端 200k 字击穿 Prefix Cache）。 |
| **B-06** | **P0** | 技能 | `packages/agent-runtime/src/core/system-pack-governance.ts:132-142` (`SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA`)；`agent-skill.service.ts:224-230,327-333` | 工具 Schema 硬编码旧枚举 `['general','content','leads','operations','compliance']`（5 项中 4 项不在 SSOT `MERCHANT_VISIBLE_SKILL_CATEGORIES` 中），且 Service 未校验分类枚举、缺 `skillCode` 格式正则。**后果**：总管家对话新建私有技能直接写入非法分类，前端编辑保存被 `MerchantSkillCategorySchema` 拦为 400。 |
| **B-07** | **P1** | 连接器 | `packages/capability-hub/src/services/connector.service.ts:1100-1267` (`sandboxRunTool`)；`merchant-capability.routes.ts:387-391` | 路由仅校 `workspace.chat`，函数内未校验 `row.status`、`connector_installations.enabled`、`toolOverrides`、`connector.manage` 及 L2/L3 HITL。**后果**：普通成员可传 `dryRun: false` 绕过平台 `SUSPENDED_BY_PLATFORM` 紧急下线与 L3 强审批直调外部写工具。 |
| **B-08** | **P1** | 连接器 / 计价 | `packages/capability-hub/src/services/platform-connector-invoker.service.ts:219-285,318-378` | 未检查 MCP `execRes.isError === true`，业务报错被写入 24h 全平台共享 Redis 缓存（跨租户投毒）并实扣积分；`idempotencyKey` 拼 `:${Date.now()}` 致重试重复扣费；漏传 `entitlements.planCode`（套餐折扣永不生效）；未处理 `PLATFORM_ABSORBED` / `PLATFORM_TENANT_ID`；缓存命中仍向账本记上游采购成本。 |
| **B-09** | **P1** | 计价 / 工具 | `apps/agent-worker/src/system-packs/open-web.pack.ts:177-194`；`packages/agent-runtime/src/core/tool-plane.ts:369-396` | `web_search`（配置 `freeOnFailure: true`）捕获搜索异常后返回纯字符串，`tool-plane` 仅识别 `{ ok: false }` 才 `releaseHold`，导致搜索服务异常时仍被实扣 2 积分。 |
| **B-10** | **P1** | model-runtime / 计价 | `packages/model-runtime/src/core/async-job-engine.ts:98-102` (`resolveBillingMode`) | 遗漏 `billingContext?.mode === 'PLATFORM_WAIVED'` 分支（同步管线均映射为 `COST_ONLY`），平台豁免的异步媒体/转写任务仍走 `CREDIT_HOLD_COMMIT` 建 Hold 扣租户积分。 |
| **B-11** | **P1** | 计价 / 多模块 | `open-media.pack.ts:152-167`；`open-desktop-search.tool.ts:160-161`；`runtime-bridge.service.ts:764-785,840-857`；`stream-pipeline.ts:105-110` | 违背逾额预检最前置（铁律 #8）与口径统一：`open-media` / `open-desktop-search` 误用毛余额 `availablePoints`（未扣在途冻结与透支、未检冻结态/退款暂停桶）；`runtime-bridge` 漏检退款暂停桶且 402 卡片展示毛余额；`stream-pipeline` 将 `inputGuard.checkInput` 排在 `estimateAndHold` 之前。 |
| **B-12** | **P1** | model-runtime / 连接器 | `packages/model-runtime/src/domain/ssrf-guard.ts:225-236` (`isCloudMetadataOrLinkLocal`)；`packages/capability-hub/src/domain/ssrf-policy.ts:45-72` (`isPrivateOrReservedIp`) | `model-runtime` 未解析 Node 规范化的十六进制 IPv6 映射地址 `::ffff:a9fe:a9fe` 致 Fail-Open 放行（`allowPrivateNetwork: true` 时可访问云元数据 `169.254.169.254`）；`capability-hub` 漏拦 SIIT (`::ffff:0:127.0.0.1`)、NAT64 (`64:ff9b::/96`)、IPv4-compatible (`::127.0.0.1`) 与非压缩 IPv6。 |
| **B-13** | **P1** | 连接器 | `oauth21.service.ts:93-159,435-442`；`capability-credential.repo.ts:100-104`；`packages/shared/src/security/credential-cipher.ts:69-132` | ① `buildAuthorizeUrl` 未校 `authorizationEndpoint` 为 `https:`（可返回 `javascript:` 触发 Stored XSS），且 OAuth HTTP 响应未走字节上限保护；② `upsertActive` 对 `grantedScopes` 恒取并集致 OAuth 降权绕过校验并覆盖旧有效 Token；③ AES-GCM 缺 AAD 租户/连接器绑定，且非 `NODE_ENV=production`（如 staging）静默降级硬编码密钥。 |
| **B-14** | **P1** | 连接器 | `connector.service.ts:1419,1445` vs `runtime-bridge.service.ts:368`；`mcp-client.adapter.ts:52-135` | ① 管理端一键熔断读写 `PLATFORM_TENANT_ID`，而商家运行期/沙箱读写 `execCtx.tenantId`，导致平台手动熔断对 `MARKETPLACE` 连接器完全失效；② MCP 仅检 `Content-Length` 致 chunked/SSE 绕过 1MB 限制，且 `connect`/`listTools` 忽略 `AbortSignal` 致 8s 超时失效。 |
| **B-15** | **P1** | model-runtime | `async-job-engine.ts:1596-1625` (`releaseStuckHoldPlatform`)；`model-async-hands.adapter.ts:192-211`；`capabilities/chat.ts:103-147`；`capabilities/jev.ts:206-254` | ① `releaseStuckHoldPlatform` 无分布式锁、未校验派发状态且用 `safeReleaseHold` 吞错，可能永久卡冻；② `model-async-hands` 仅返 `{ jobId, outputFiles }` 丢失 `speech.asr` 转写正文 `snap.result`；③ `chat.invoke` (L3 纠错) 与 `jev.choice` (logprobs 降级) 第 2 步瞬态异常丢弃第 1 步已耗 Token。 |
| **B-16** | **P1** | model-runtime | `packages/model-runtime/src/infra/redis-circuit-breaker.ts:43-58,68-86` | 分布式熔断器半开态无单探针原子 CAS（高并发惊群）；`recordFailure` 3 次非原子写会被并发 `recordSuccess` 夹出脏 Key；滑动重置 TTL 导致每 4 分钟偶发 1 次超时也会在 20 分钟后累积误熔断。 |
| **B-17** | **P1** | 计价缓存 | `packages/core-domains/src/catalog-pricing/catalog-pricing.cache.ts:173-187`；`catalog-pricing.seed.ts:250-260` | 活跃列表 `setActiveSkus`/`setActiveMeters` 仍用裸 `redis.set`（未复用 899 单键版本号 Lua），改价并发可回填旧列表锁 5 分钟；`seed` 漏失效新插入 Meter 缓存。 |
| **B-18** | **P1** | 技能 | `agent-skill.service.ts:171-194,265-282,378-401,508-569,624-644`；`agent-dossier.helpers.ts:86-107`；`db-skill-catalog.ts:74-103`；`admin-agent.routes.ts:134-169` | ① 三层合并对停用 `TENANT` 技能、停用 `locked` 平台技能及 `industryCode=null` 在 Service/Dossier/Runtime 三处分叉；② `updatePlatformSkill` 允许对 `INDUSTRY` 写 `locked: true`；③ 创建重名未捕 PG `23505` 返 HTTP 500；④ `updateTenantSkill` 允许为停用技能绑定/置顶员工；⑤ 管理端 API 缺失 `requiredSystemPacks` 读写入口。 |

> **其余已确认 P2 缺陷**（可随同批次收敛）：
> - **model-runtime**：`video-driver.ts:183-254` 上游 `SUCCEEDED` 缺 `video_url` 回落 `RUNNING` 空轮询 30 分钟后保冻；`redis-sticky-store.ts:42-50` `Promise.race` 超时后未挂 `.catch` 存在 `UnhandledPromiseRejection`；`openai-compat-driver.ts:317-318` 将 `finish_reason === 'length'/'content_filter'` 抛普通 Error 误计入熔断；`modality-pipeline.ts:591-600` 结算异常漏记观测日志；`image-driver.ts:104` 返回 `images: []` 仍按 1 张计费。
> - **连接器**：`ssrf-fetch.ts:159-165` 跨 Origin 重定向漏剥自定义 `apiKeyName` 与 `authQuery`；`http-bridge.adapter.ts:32-35` Header 合并大小写敏感且 `http-compiler.ts:311-319` 未防 CRLF 注入；`resilience-executor.ts:69-72` `INCR+EXPIRE` 非原子；`runtime-bridge.service.ts:424` 审计恒记 `chargedPoints: 0`；`capability.module.ts:132-137` 生产 OAuth 回调无 Fail-Fast；`merchant-capability.routes.ts:71` 允许商家自设 `SUSPENDED_BY_PLATFORM`。
> - **技能**：`deletePlatformSkill` 漏写审计日志且跨层同 `skillCode` 误删 `agent_preset_versions` 引用；`agent-skills.seed.ts:785-789,873-877` `includeDeleted: true` 单键 Map 覆盖隐患；商家路由正文上限 `10_000` vs Service `8_000` 漂移；未校验 `assignedAgentCodes` 存在性。
> - **计价**：`MeteringService.settleCommit:173-179` 未从 Hold 快照锁定 `planCode`；`calculateDynamicUpgradeProration:227` `bonusGrantPoints` 遗漏 `toSafeInteger`；`sys-routine.pack.ts:146,204` 残留旧术语“能量点”。

---

## 二、范围、依据与验证

- **当前约束与决定**：
  - `AGENTS.md`（SSOT 复用、无状态服务、多租户四重隔离、脱敏日志、逾额预检最前置、批量 I/O、单文件 ≤300 行）
  - `.agents/rules/05-saas-security-billing.md`（双账本防穿仓、两段式逾额预检、978 复合聚合结算、统一模型执行底座）
  - 既有报告 `docs/technical-debt/2026-12-31-billing-order-credit-subscription.md`（基线 `98b8d69`，其后 `7e459db` Feature 899 已完成首轮计费域加固，本次在其基础上聚焦跨模块计价对接与三大核心引擎）。
- **代码与历史**：
  - 真实项目根：`d:\dev\lingshu-ai`，HEAD `7e459db`（`fix(billing): harden order, payment, credit, subscription & catalog pricing (Feature 899)`）。
  - 工作区未提交文件仅为 `docs/design/website.html` 与 `docs/design/website-assets/*`，与本次审查范围完全隔离。
- **重点路径**：
  - Model-Runtime：`apps/api/src/modules/model-gateway/*` + `packages/agent-runtime/src/adapters/model-*` → `packages/model-runtime/src/{core,capabilities,protocols,adapters,domain,infra}/*`
  - 连接器：`apps/api/src/modules/capability/*` + `packages/agent-runtime/src/core/tool-plane.ts` → `packages/capability-hub/src/{services,adapters,domain,security}/*`
  - 技能：`apps/api/src/modules/agent/*` + `packages/agent-runtime/src/{core/engine-prepare,adapters/db-skill-catalog,core/step-loop-tools,core/system-pack-governance}` → `packages/core-domains/src/agent-ops/agent-skill.service.ts` + `packages/db/src/repositories/agent-skill.repo.ts`
  - 积分计价：`packages/billing/src/domain/*` → `packages/core-domains/src/catalog-pricing/*` → 各模块计费对接点（`model-billing.adapter`、`runtime-bridge`、`platform-connector-invoker`、`open-web.pack`、`open-media.pack`、`open-desktop-search.tool`）。
- **已执行检查**：
  - **静态核验**：4 路并行全量核心源码深度审查 + 主审对全部 P0 与高优 P1 证据（`ssrf-fetch.ts`、`connector.service.ts`、`oauth21.service.ts`、`runtime-pipeline.ts`、`stream-pipeline.ts`、`ssrf-guard.ts`、`async-job-engine.ts`、`model-async-hands.adapter.ts`、`engine-prepare.ts`、`system-pack-governance.ts`、`open-web.pack.ts`、`platform-connector-invoker.service.ts`）逐行源码复核；并用 Node 24 实测验证了 `new URL('http://[::ffff:169.254.169.254]/').hostname` 与 `createSafeLookup` 的运行期行为。
  - **静态门禁**：`pnpm check:constraints`（目录 `d:\dev\lingshu-ai`，退出码 `0`，L3 门禁与 30/30 约束测试、UI 规范校验全部通过）。
- **未执行 / 受阻**：
  - 未运行 PG + Redis 真机集成测试（静态审计不操作共享库、不修改源码）；进入修复实施阶段时，须按 `AGENTS.md` 铁律 #3 注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL` 执行受影响模块真机测试，并新增对应负例回归用例。

---

## 三、已确认债务（按独立根因合并）

| ID | 根因 / 类别 | 证据定位 | 持续成本与后续变化 | 建议及排序理由 |
|---|---|---|---|---|
| **D-001** | 跨模块余额预检、计费结算与采购单价多源重复拼装（TD-01 / TD-06） | `open-media.pack.ts:152-167`、`open-desktop-search.tool.ts:160`、`runtime-bridge.service.ts:756,845`、`platform-connector-invoker.service.ts:112-123,219-285`、`async-job-engine.ts:98-102`、`open-web.pack.ts:177-194` | 每次新增计费规则字段（如退款暂停桶、套餐折扣、`PLATFORM_ABSORBED`/`PLATFORM_WAIVED`、采购成本调价）都须全仓排查 5+ 处私有拼装逻辑，遗漏即引发误扣、402 二次打断或成本失真（直接驱动 B-08/B-09/B-10/B-11） | **立即治理（最高优先）**：直接触及资金正确性与多模块高频接线 |
| **D-002** | Skill 三层解析、分类枚举与运行时挂载契约多点分叉（TD-02 / TD-06） | `engine-prepare.ts:768-789` vs `step-loop-tools.ts:80-238`；`system-pack-governance.ts:132-142` vs `agent-capability-catalog.ts:57-66`；`agent-skill.service.ts:171-194` vs `agent-dossier.helpers.ts:86-107` vs `db-skill-catalog.ts:74-103` | 每次演进技能能力（新增分类、修改覆盖/锁定规则、扩展能力包联动）都要同步修改 3~4 处平行实现，导致预载漏挂能力包、总管家写脏数据与管理端缺维护入口（直接驱动 B-05/B-06/B-18） | **立即治理（高优先）**：影响工作台核心技能体验与全量 53 个官方/行业种子 |
| **D-003** | `model-runtime` 与 `capability-hub` 双套 SSRF 与凭证安全基座各自演进（TD-05 / TD-06） | `model-runtime/src/domain/ssrf-guard.ts:225-295` vs `capability-hub/src/domain/ssrf-policy.ts:45-72` & `ssrf-fetch.ts:16-36`；`oauth21.service.ts:169-174`、`credential-cipher.ts:69-132` | 两套 HTTP/SSRF 安全设施分别修补却各自漏洞（Node 24 `options.all` 崩溃、IPv6 映射/SIIT/NAT64 绕过、OAuth 明文密钥与缺少 GCM AAD），后续任何安全策略升级均须双倍验证（直接驱动 B-01/B-02/B-12/B-13） | **立即治理（最高优先）**：含 P0 生产功能阻断与高危密钥/SSRF 安全漏洞 |
| **D-004** | 分布式熔断器与重试/异步故障状态机缺乏原子性与统一收敛协议（TD-09） | `runtime-pipeline.ts:666-675`、`stream-pipeline.ts:455-464`、`async-job-engine.ts:1596-1625`、`redis-circuit-breaker.ts:43-86`、`connector.service.ts:1419,1445` vs `runtime-bridge.service.ts:368`、`resilience-executor.ts:69-72` | 每次渠道抖动或运维介入都可能产生卡冻孤儿单、半开惊群或手动熔断失灵；新增模型协议或连接器形态时难以证明重试与熔断安全（直接驱动 B-03/B-14/B-15/B-16） | **近期治理（高优先）**：直接关乎线上可用性与资金防卡冻 |
| **D-005** | 脱敏观测与审计链路存在旁路与失真（TD-05 / TD-09） | `runtime-pipeline.ts:312-313,614-615`、`stream-pipeline.ts:103-104`、`modality-pipeline.ts:591-600`、`runtime-bridge.service.ts:424` (`chargedPoints: 0`)、`agent-skill.service.ts:664-674`（删平台技能漏审计）、`connector-template.service.ts:455`（吞异常） | 合规审计与线上排障反复失真（明文入库风险、调用明细缺失或积分恒 0），每次加新管线/工具都要人工核对是否漏调脱敏与审计（直接驱动 B-04） | **近期治理（高优先）**：修复成本低，立即消除明文隐私落库风险 |
| **D-006** | Redis Cache-Aside 活跃列表缺版本单调保护与孤儿缓存键堆积（TD-02 / TD-09） | `catalog-pricing.cache.ts:173-187` (`setActiveSkus`/`setActiveMeters`)、`catalog-pricing.seed.ts:250-260`；`connector.service.ts:240` & `connector-template.service.ts:193`（只写不读 `capabilityConnectorCache`） | 管理员改价仍可能因并发回填旧列表生效 5 分钟；孤儿版本号 Key 误导维护者以为列表已走缓存（直接驱动 B-17） | **近期治理（中优先）**：已有单键 Lua 版本号机制可直接复用 |
| **D-007** | 高频执行入口 N+1 与无界全量拉取（TD-11） | `engine-prepare.ts:772-776`（10 技能 22 事务）；`runtime-bridge.service.ts:274-307`（每步 3 事务全量拉连接器）；`connector.service.ts:405-449`（7 事务+全量扫预设）；`model-gateway.service.ts:221-232`（无缓存全量分页 `pricing_meters`）；`capability-auth-request.repo.ts:116`（无 `.limit()`） | 随着租户技能、连接器与计价项增长，首轮对话延迟与 DB 连接压力线性放大，需反复临时加缓存救火 | **中期治理（中优先）**：先解决首轮预载技能 N+1，其余随读性能观测按需批查化 |
| **D-008** | 核心编排与网关服务严重膨胀伴随逻辑重复（TD-08 / TD-07） | `model-gateway.service.ts` (1858 行)、`connector.service.ts` (1458 行)、`runtime-bridge.service.ts` (948 行)、`runtime-pipeline.ts` (767 行)、`oauth21.service.ts` (722 行)、`connector-template.service.ts` (602 行)；重复函数 `readSigningMeta` / `normalizeHttpBridgeTools` / `parseOrThrow` | 认知与评审负担极高，同一文件内相邻方法防护口径漂移（如 `probeConnector` 校验 `SUSPENDED_BY_PLATFORM` 而 `sandboxRunTool` 漏校验） | **随迭代渐进拆分**：不单开纯重构，结合 B/A 方案在触及文件时按职责抽离 |

### 重点根因因果链与反证摘要

- **D-001（计费接线多源拼装）**：`BillingQuoteService.precheckBalanceForQuote` 与 `getSpendableSummary` 已是成熟的统一防线，但 `open-media.pack`、`open-desktop-search`、`runtime-bridge` 各自直查 `getAccountSummary` 拼装判断；`platform-connector-invoker` 自行维护 `resolveToolCostMicros` 硬编码成本并漏检 MCP `isError`。**归因**：当前快照，归因未知。**反证**：`packages/agent-runtime/src/core/tool-plane.ts` 的 8 步链路顺序本身已严格遵守逾额预检最前置，且 27 个 `meterKey` 全仓已对齐 `catalog-seed-data.ts`，无需重写计价引擎，只需收口各接线点。
- **D-002（Skill 三层解析与挂载分叉）**：技能生效合并规则在 `agent-skill.service.ts`、`agent-dossier.helpers.ts`、`db-skill-catalog.ts` 三处各写一遍；预载路径 `engine-prepare.ts` 仅复用了 `loadSkillContent` 正文读取，绕开了 `step-loop-tools.ts` 的能力包/连接器自动挂载管线。**归因**：当前快照，归因未知。**反证**：`apps/api/src/modules/agent/agent-skill.service.ts` 仅为 5 行薄代理，不存在 Service 双实现；`isSkillVisibleToAgent` 已复用 `@lingshu/shared` 唯一真源，按同范式收敛合并函数与枚举即可。
- **D-003（双套 SSRF 与凭证安全基座）**：`model-runtime` 与 `capability-hub` 各自维护一套 IPv4/IPv6 判定与安全 `fetch`。**归因**：当前快照，归因未知。**反证**：`capability-hub` 面向租户任意外部地址（强制禁私网），`model-runtime` 需支持私有化部署模型（`allowPrivateNetwork`），两者策略选项确有差异，但底层 IP 归一化（含完整 128-bit IPv6 解析）与 Node 24 兼容的 `createSafeLookup` 属于同一技术原语，拆成两套只会持续产生不对称漏洞。
- **D-004（熔断与重试状态机缺统一收敛）**：`async-job-engine.ts` 已落地 `UPSTREAM_REJECTED` vs `UPSTREAM_UNKNOWN` 区分与 `resolveUnknownDispatchPlatform` 分布式锁，但同步/流式管线与 `releaseStuckHoldPlatform` 未沿用；`redis-circuit-breaker` 与 `capability-hub` 熔断器各自实现且存在非原子写与租户 Key 维度漂移。**归因**：当前快照，归因未知。

---

## 四、待核验与已排除

| 候选 | 当前线索 | 缺失证据 / 排除依据 | 最小补验动作 / 适用边界 |
|---|---|---|---|
| `apps/api/src/modules/agent/agent-skill.service.ts` 双实现嫌疑 | 与 `core-domains` 同名 | **已排除**：实读确认仅为 5 行纯 re-export 薄代理 | 无需处理 |
| `capability-hub` 熔断器进程内状态嫌疑 | `ResilienceExecutor` | **已排除**：状态完全外置 Redis，符合无状态铁律 | 仅需原子化 `INCR+EXPIRE` |
| `tool-plane.ts` 先挂起 OAuth/HITL 再查余额嫌疑 | 连接器工具执行链 | **已排除**：`tool-plane.ts:685,791,813,940` 严格遵循 ① 预检 -> ⑤ 鉴权 -> ⑥ 审批 -> ⑧ 预冻结 | 仅需修正预检内部口径（B-11） |
| `model-runtime` 其余驱动（`openai-compat` / `image` / `video` / `asr` / `tts` / `ocr`）未走 `assertSafeUpstreamUrl` | 直接 `fetch(endpoint)` | **待核验**：这些驱动通常使用管理员配置的官方 Provider `baseUrl`，需确认产品是否允许管理员填自定义域名且要求同级 SSRF 防护 | 与产品/运维确认自定义 Provider 边界；若允许，统一接入共享安全 `fetch` |
| `modelAsyncJobRepository.listStalePendingJobsPlatform` SQL 谓词 | `packages/db` 未全量展开 | **待核验**：需确认是否已过滤 `dispatchState.phase` 避免误收割在途 `SENDING`/`UNKNOWN` 任务 | 修复 B-15 时一并核对对应 SQL |
| 前端对 `authorizeUrl` 跳转方式与技能编辑页交互 | `apps/web-merchant` / `apps/web-admin` 未在本次范围 | **待核验**：B-06/B-13 在后端已 100% 证实，但前端是否对 `authorizeUrl` 有二次白名单校验未知 | 后端修复 B-13 为根治点，前端按需补协议校验 |

---

## 五、解决方案比较

> 治理目标与关联发现：消除 6 项 P0 + 12 项 P1 正确性/安全/资金缺陷，收敛 D-001 ~ D-008 核心技术债；严格保留现有对外 API 契约、多租户隔离与 30/30 静态门禁。

| 比较项 | A · 全局最优方案 | B · MVP 方案 |
|---|---|---|
| 设计与关键动作 | 1. **全仓安全基座收敛**：在 `@lingshu/shared` 下沉统一 `safe-network`（完整 128-bit IPv6/IPv4 SSRF 策略 + 兼容 Node 24 `options.all` 的 `createSafeLookup` + 流式字节上限 `fetch`）与强 AAD 绑定的 `credential-cipher`；OAuth `clientSecret` 迁移至加密凭据表。<br>2. **统一计费与预检 Facade**：全仓收口至 `BillingQuoteService.precheckBalanceForQuote` / `getSpendableSummary`，消除 `resolveToolCostMicros` 硬编码，统一同步/流式/异步三管线 `UPSTREAM_REJECTED` vs `UPSTREAM_UNKNOWN` 与 `PLATFORM_WAIVED` 策略，改造 `redis-circuit-breaker` 为单 Lua 原子状态机（含半开单探针 CAS）。<br>3. **Skill 单一合并真源与统一挂载**：抽离 `resolveEffectiveSkills` 纯函数供 Service/Dossier/Runtime 共用，`engine-prepare` 复用 `step-loop-tools` 的能力包/连接器挂载与批量加载+预算截断；补全管理端 `requiredSystemPacks` 与 `23505` 映射。<br>4. **渐进拆分超大服务与消 N+1**：按职责拆分 `connector.service.ts`、`runtime-bridge.service.ts`、`model-gateway.service.ts`，消除 `loadEnabledConnectors` 与 `loadAllModelMetersMap` 全量拉取。 | 1. **P0/P1 精准止血（不改表结构）**：<br>   - `ssrf-fetch.ts` 兼容 `options.all`；`toConnectorDto` 脱敏/剔除 `authConfig.clientSecret`；`sandboxRunTool` 补齐状态/开关/权限/审批门禁；`oauth21` 校验 `https:` 协议并修 `grantedScopes` 覆盖逻辑；统一 `MARKETPLACE` 熔断 Key 维度；MCP 补流式字节截断与 `AbortSignal` 透传。<br>   - `runtime-pipeline` / `stream-pipeline` 对齐 `UPSTREAM_REJECTED` 释冻与 `UPSTREAM_UNKNOWN` 禁切备，补调 `redactPayload` 并前移流式余额预检；`ssrf-guard` / `ssrf-policy` 补齐 IPv6 十六进制映射/SIIT/NAT64 拦截；修 `releaseStuckHoldPlatform` 锁与 `model-async-hands` 转写结果；`async-job-engine` 补 `PLATFORM_WAIVED`。<br>   - `engine-prepare` 补齐预载技能的能力包/连接器挂载、批量加载与字数上限；对齐 `SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA` 枚举；统一三处技能合并口径并捕 `23505`。<br>   - `open-web.pack` 异常返回 `{ ok: false }`、`platform-connector-invoker` 拦 `isError` 并修幂等键与 `planCode`；3 处余额预检改调 `getSpendableSummary`；`catalog-pricing.cache` 列表接入版本号 Lua。 |
| 改动与影响面 | 触及 `@lingshu/shared`、`@lingshu/model-runtime`、`@lingshu/capability-hub`、`@lingshu/agent-runtime`、`@lingshu/core-domains`、`apps/api`、`apps/agent-worker` 及 1 次凭据存储迁移（OAuth `clientSecret`）；非目标：不改动前端视觉与业务计价模型。 | 全部在既有模块内做局部修复与小范围纯函数抽离，**零 DB Schema 变更、零停机迁移**；非目标：暂不合并两套 SSRF 库、暂不拆分 1000+ 行超大服务文件、暂不重构 `loadEnabledConnectors` 缓存架构。 |
| 收益、代价与风险 | **收益**：根治 D-001 ~ D-008，后续新增模型/连接器/技能/计价规则零重复维护。<br>**代价**：约 5–8 人日，含 OAuth `clientSecret` 存量迁移与多包接口调整。<br>**风险**：跨 6 个包同步改动回归面较大，需全套 PG+Redis 集成测试护航。 | **收益**：1–2 人日内 100% 消除全部 6 项 P0 与 12 项 P1 现网高危隐患，立竿见影解除 Node 24 连接器必崩与密钥/明文/资金漏洞。<br>**代价**：极低，可拆为 4 个独立模块 PR 并行验证。<br>**风险**：低，改动边界清晰，极易回归。 |
| 实施、验证与回滚 | 按 T-01 → T-02 → T-03 → T-04 → T-05 → T-06 分阶段交付，每阶段跑对应模块真机 PG+Redis 集成测试与 `pnpm check:constraints`。凭据迁移支持双读平滑回滚。 | 仅执行 T-01 ~ T-04（4 个并行止血包），逐项补充精准负例单测与真机集成测试。修复均为安全/正确性修正，回滚时采用前滚修正而非恢复漏洞代码。 |
| 剩余债务与演进 | 仅残留非关键 P2 与前端契约细微对齐。 | 明确保留：D-003（双套 SSRF 合并与 `clientSecret` 迁加密表）、D-007（全量扫描优化）、D-008（超大文件拆分）。**演进至 A 触发条件**：① 接入新 OAuth 市场连接器或下次安全合规审计前完成凭据迁表与 SSRF 合并；② 租户连接器/计价项超 500 条或接口 P95 退化时执行 D-007 优化。 |

**推荐：B（MVP 方案）优先立即落地，随后将 A 的架构收敛项纳入下一迭代。**
- **理由**：当前存在 **Node 24 下域名连接器必崩（B-01）、OAuth 密钥全员明文泄漏（B-02）、模型重试卡冻/明文落库（B-03/B-04）、预载技能漏挂能力包（B-05）** 等直接影响线上可用性与安全的 P0 缺陷，必须以最短路径止血，不应被跨包重构与存量数据迁移阻塞。
- **会改变推荐的条件**：若当前尚未有生产存量 OAuth `clientSecret` 数据且处于发版窗口期，可直接将 B-02 的凭据迁表与 D-003 的 SSRF 合并前置合入本次治理。

---

## 六、有限偿债任务

### T-01：连接器安全与运行期阻断止血（B-01, B-02, B-07, B-08, B-12, B-13, B-14）
- **关联方案、发现与目标**：共用（A/B），修复连接器 P0/P1 阻断与安全/缓存投毒漏洞，改善 D-003/D-004。
- **范围与非目标**：`packages/capability-hub/src/{security/ssrf-fetch.ts, domain/ssrf-policy.ts, services/connector.service.ts, services/oauth21.service.ts, services/platform-connector-invoker.service.ts, adapters/mcp-client.adapter.ts, adapters/resilience-executor.ts}`、`packages/db/src/repositories/capability-credential.repo.ts`、`packages/shared/src/security/credential-cipher.ts` 及对应单测/集成测试。非目标：不拆 `connector.service.ts` 文件结构。
- **保留行为**：合法官方/租户 HTTP Bridge、MCP 与 OAuth 2.1 连接器调用契约不变；`dryRun: true` 演练继续可用。
- **动作与依赖**：① `createSafeLookup` 按 `options?.all` 返回数组或单 IP 并补真域名单测；② `toConnectorDto` 剥离 `authConfig.clientSecret`；③ `sandboxRunTool` 补状态/安装开关/`connector.manage` 与非 `dryRun` 的 L2/L3 拦截；④ `platform-connector-invoker` 拦截 `execRes.isError`、移除幂等键 `Date.now()`、透传 `planCode` 并兼容 `PLATFORM_ABSORBED`；⑤ 统一 `MARKETPLACE` 熔断 Key 租户维度；⑥ `oauth21` 校验 `https:` 协议、限制响应体大小、修正 `grantedScopes` 更新语义；⑦ `ssrf-policy` 补完整 IPv6 特殊网段，`mcp-client` 补流式字节计数与 `AbortSignal` 透传，`credential-cipher` 支持可选 AAD（平滑兼容旧密文）并在非 `development`/`test` 强制密钥校验。
- **验证与退出**：运行 `packages/capability-hub` 全量单测 + 真机 PG/Redis 集成测试，新增 Node 24 真实域名 lookup、`clientSecret` 脱敏、`sandboxRunTool` 越权拦截、MCP `isError` 免扣费且不写缓存等负例断言。
- **风险与回滚**：禁用直接回滚到明文泄漏或绕过鉴权版本；如某测试环境依赖旧密钥降级，通过显式环境变量显式声明而非静默回退。
- **负责人 / 决定**：待确认。

### T-02：model-runtime 资金防卡冻、脱敏观测与异步链路修复（B-03, B-04, B-10, B-11, B-12, B-15, B-16）
- **关联方案、发现与目标**：共用（A/B），修复模型调用资金泄漏、明文落库、SSRF 绕过与异步转写丢数据，改善 D-003/D-004/D-005。
- **范围与非目标**：`packages/model-runtime/src/{core/runtime-pipeline.ts, core/stream-pipeline.ts, core/async-job-engine.ts, domain/ssrf-guard.ts, infra/redis-circuit-breaker.ts, capabilities/chat.ts, capabilities/jev.ts, protocols/video-driver.ts, protocols/openai-compat-driver.ts, infra/redis-sticky-store.ts}`、`packages/agent-runtime/src/adapters/model-async-hands.adapter.ts` 及对应测试。非目标：不重构 `model-gateway.service.ts` 全量 CRUD。
- **保留行为**：所有同步/流式/异步模型调用接口返回结构与 `AGGREGATE_TO_PARENT` 聚合结算语义不变。
- **动作与依赖**：① 同步/流式管线重试对齐 `UPSTREAM_REJECTED`（`releaseConfirmedFailure` 后可切备）与 `UPSTREAM_UNKNOWN`（保冻并禁止切备）；② `runtime-pipeline` / `stream-pipeline` 恢复 `redactPayload` 调用与响应体截断，并将流式 `inputGuard` 移至首次余额预检后；③ `isCloudMetadataOrLinkLocal` 支持完整 IPv6 十六进制映射 IPv4 解码；④ `async-job-engine` 补 `PLATFORM_WAIVED`、`releaseStuckHoldPlatform` 加分布式锁并走 `releaseConfirmedFailure`；⑤ `model-async-hands` 在 `output` 中保留 `result: snap.result`；⑥ `chat.ts` / `jev.ts` 累计上报两步调用首步用量；⑦ `redis-circuit-breaker` 改用 Lua 原子脚本（含半开单探针 CAS 与固定窗口计数）。
- **验证与退出**：运行 `packages/model-runtime`、`packages/agent-runtime`、`apps/api/src/modules/model-gateway` 单测及真机 PG+Redis 集成测试，新增上述负例断言。
- **风险与回滚**：熔断 Lua 脚本变更可经开关或版本前滚回退，不得回滚明文脱敏与 SSRF 防护。
- **负责人 / 决定**：待确认。

### T-03：技能预载挂载闭环、分类枚举收敛与三层合并统一（B-05, B-06, B-18）
- **关联方案、发现与目标**：共用（A/B），消除技能预载失效、脏分类写入与三处合并分叉，改善 D-002/D-007。
- **范围与非目标**：`packages/agent-runtime/src/{core/engine-prepare.ts, core/system-pack-governance.ts, adapters/db-skill-catalog.ts}`、`packages/core-domains/src/agent-ops/agent-skill.service.ts`、`apps/api/src/modules/agent/{admin-agent.routes.ts, agent-dossier.helpers.ts}`、`packages/db/src/seeds/agent-skills.seed.ts`。非目标：不改动技能 UI 交互布局。
- **保留行为**：工作台对话技能胶囊点选体验、平台/行业/租户三层覆盖优先级与 `system_ops` 隔离不变。
- **动作与依赖**：① `engine-prepare` 改为单次批量解析 `selectedSkillCodes`，联动复用 `requiredSystemPacks` / `requiredConnectors` 挂载逻辑，并施加总字符/Token 上限与独立段落注入（减少 Prefix Cache 击穿）；② `SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA` 直接引用 `MerchantSkillCategorySchema` 并补 `skillCode` 正则，`agent-skill.service` 强制校验；③ 抽离统一三层合并纯函数供 Service/Dossier/Runtime 共用；④ `updatePlatformSkill` 限制仅 `PLATFORM` 可改 `locked`，补齐 `requiredSystemPacks` 读写与 `deletePlatformSkill` 审计日志；⑤ 捕获 PG `23505` 转 409；禁止停用技能写入绑定/置顶。
- **验证与退出**：运行 `agent-hitl-presets-skills-replay.pg-redis.integration.test.ts`、`official-kb-mount-and-industry-skills.pg-redis.integration.test.ts` 及 `packages/agent-runtime` 相关单测，补齐预载技能解锁按需包与总管家建技能分类校验回归用例。
- **风险与回滚**：如存量库已有总管家写入的旧非法 `category` 行，需配一次幂等只读巡检/清洗脚本映射到新枚举。
- **负责人 / 决定**：待确认。

### T-04：跨模块计价预检收口与活跃列表版本化缓存（B-09, B-11, B-17）
- **关联方案、发现与目标**：共用（A/B），统一余额预检口径、消除 `freeOnFailure` 违约与改价旧缓存回填，改善 D-001/D-006。
- **范围与非目标**：`apps/agent-worker/src/system-packs/{open-web.pack.ts, open-media.pack.ts, open-desktop-search.tool.ts}`、`packages/capability-hub/src/services/runtime-bridge.service.ts`、`packages/core-domains/src/catalog-pricing/{catalog-pricing.cache.ts, metering.service.ts}`、`apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts`、`packages/billing/src/domain/catalog-pricing.ts`。非目标：不修改计价公式与 27 个 `meterKey` 定义。
- **保留行为**：所有计费项价格、折扣与 `settleAggregatedCommit` 口径不变。
- **动作与依赖**：① `open-web.pack.ts` 搜索异常时返回结构化 `{ ok: false, message: ... }`（保留 A2UI `SEARCH_ERROR` 卡片），确保 ToolPlane 触发 `releaseHold`；② `open-media.pack`、`open-desktop-search`、`runtime-bridge` 统一改调 `getSpendableSummary`（含在途冻结/透支/冻结态/退款暂停桶校验）且错误卡展示净可用余额；③ `catalog-pricing.cache` 的 `setActiveSkus`/`setActiveMeters` 接入版本单调 Lua，`seed` 补新插 Meter 缓存失效；④ `MeteringService.estimateAndHold` 在快照中锁定 `planCode`；`calculateDynamicUpgradeProration` 补 `toSafeInteger`。
- **验证与退出**：运行 `packages/billing`、`apps/api/src/modules/catalog-pricing`、`apps/agent-worker/src/system-packs/open-web.pack.test.ts` 与 `open-media.pack.test.ts` 全量测试，新增搜索失败免扣费与在途冻结/退款暂停态预检拦截断言。
- **风险与回滚**：改动均向更严格/准确口径收敛，异常时按单文件前滚修复。
- **负责人 / 决定**：待确认。

### T-05（仅方案 A）：全仓安全基座合并与 OAuth `clientSecret` 加密迁表
- **关联方案、发现与目标**：仅 A，根治 D-003 与 B-02 深层存储问题。
- **范围与非目标**：在 `@lingshu/shared` 沉淀统一 SSRF + 安全 `fetch`；将预注册 OAuth `clientSecret` 迁入 `connector_credentials`（带 GCM AAD 绑定）；兼容旧密文平滑迁移脚本。
- **保留行为**：`model-runtime` `allowPrivateNetwork` 语义与 `capability-hub` 严格公网语义均通过策略参数保留。
- **动作与依赖**：依赖 T-01、T-02 完成；先上线双读兼容，再执行存量 `auth_config.clientSecret` 加密迁移并清空明文字段。
- **验证与退出**：跨包单测 + 真机集成测试 + 存量迁移幂等演练。
- **风险与回滚**：双读窗口内可无缝回滚至旧读取逻辑。
- **负责人 / 决定**：待确认。

### T-06（仅方案 A）：高频 N+1 消除与超大服务按职责拆分
- **关联方案、发现与目标**：仅 A，根治 D-007 与 D-008。
- **范围与非目标**：改造 `runtime-bridge.service.ts` 按 `connectorId` 点查+接入 `capabilityConnectorCache` 读缓存；为 `loadAllModelMetersMap` 增加版本化缓存；清理 `resolveToolCostMicros` 硬编码成本并联动 `pricing_meters`；按职责拆分 `connector.service.ts`、`model-gateway.service.ts`、`runtime-bridge.service.ts`。
- **保留行为**：全部 HTTP/RPC 接口契约与响应结构不变。
- **动作与依赖**：依赖 T-01 ~ T-04 稳定上线后推进。
- **验证与退出**：接口回归测试通过 + 拆分后各文件满足 ≤300 行约束 + `pnpm check:constraints` 通过。
- **风险与回滚**：纯内部结构演进，按模块分 PR 合入，单 PR 独立可回滚。
- **负责人 / 决定**：待确认。

---

## 七、下一步选择

- **A（全局最优方案）**：分阶段执行 T-01 ~ T-06，彻底止血全部 P0/P1 并同步完成全仓 SSRF/凭证基座收敛、OAuth 密钥加密迁表、N+1 消除与超大服务拆分。
- **B（MVP 方案，推荐）**：立即执行 T-01 ~ T-04（零表结构变更），优先修复全部 6 项 P0 与 12 项 P1 正确性/安全/资金缺陷并补齐真机回归测试；将 T-05/T-06 留待后续迭代按触发条件演进。
- **C（暂缓治理 / 先补证）**：暂不改码，先针对待核验项（`modelAsyncJobRepository` 滞留扫描 SQL、其余模型驱动自定义端点 SSRF 策略、存量 DB 是否已有总管家写入的非法技能分类）做只读核查与复现验证。

选择状态：用户已选择 **A（全局最优方案，分阶段执行 T-01 ~ T-06）**（来源：2026-12-31 对话交互选择） · 下一阶段范围与授权：方案选择已记录，但尚未授予改码实施权限；待用户确认是否直接创建 Feature 或授权按 T-01 → T-06 分阶段启动实施与真机验证。

---

## 八、复查与知识回流

- **复查触发**：T-01 ~ T-04 任一任务合入后、升级 Node 主版本时、新增模型异步能力或外部连接器协议时，或租户连接器/计价项突破 500 条时。
- **旧发现**：本次为该四模块组合的首次专项分析；与 `2026-12-31-billing-order-credit-subscription.md` 关联的 899 D-007（单键缓存版本化）已确认在单键生效，但活跃列表缓存（B-17）仍存同类缺口。
- **授权后回流建议**：
  - 在 `scripts/check-constraints.mjs` 新增静态规则：拦截 `runtime-pipeline` / `stream-pipeline` 未脱敏写入 `redactedRequestBody`、拦截业务层直接读 `getAccountSummary().availablePoints` 做余额拦截（强制引导走 `getSpendableSummary` / `precheckBalanceForQuote`）；
  - 在 `.agents/rules/05-saas-security-billing.md` 补充 `UPSTREAM_REJECTED` vs `UPSTREAM_UNKNOWN` 重试与 Hold 处理统一不变量；
  - 将 Node 24 真实域名 `createSafeLookup`、`::ffff:169.254.169.254` SSRF、MCP `isError` 免扣费、预载技能解锁按需包纳入常驻回归测试集。
- **剩余问题**：前端页面（`apps/web-merchant`、`apps/web-admin`）与 `model-gateway.service.ts` L801–1858 尚未纳入本次审查范围，建议后续按需补充专项审查。
