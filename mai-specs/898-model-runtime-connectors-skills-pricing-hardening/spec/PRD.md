# PRD：model-runtime、连接器、技能与积分计价全局缺陷修复与架构治理

> 状态：已确认（基于 2026-12-31 深度审计报告与用户选定方案 A） | 负责人：汪小帅

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：2026-12-31 对 `model-runtime`、连接器（`capability-hub`）、技能（`skills`）与积分计价规则（`catalog-pricing` / `metering`）进行深度源码审查（详见 [技术债分析报告](../../../docs/technical-debt/2026-12-31-model-runtime-connectors-skills-pricing.md)），证实存在 **6 项 P0 级阻断/安全/资金缺陷**（含 Node 24 下真实域名连接器必崩、OAuth `clientSecret` 全员明文泄漏、模型重试卡冻与双扣、明文入库观测表、预载技能漏挂能力包及总管家写入非法技能分类）与 **12 项 P1 级高优缺陷**，以及 **8 项系统性技术债（D-001 ~ D-008）**。
- **目标**：按用户选定的 **方案 A（全局最优）**，在不破坏既有对外 API 与业务契约的前提下，分阶段彻底修复全部 6 项 P0 与 12 项 P1 缺陷，并完成全仓 SSRF/凭证安全基座收敛、OAuth `clientSecret` 加密存储迁移、跨模块余额预检/计费收口、Skill 三层合并唯一真源统一、高频 N+1 消除与超大服务按职责拆分。
- **成功指标**：
  - 6 项 P0 与 12 项 P1 缺陷 100% 闭环并配有可复现的负例自动化测试；
  - `pnpm check:constraints`（30/30 约束测试 + UI 规范）全绿，受影响包构建与 `typecheck` 0 报错；
  - 本地真机 PG 16 + Redis 7 全量受影响集成测试 100% 通过且测试数据零残留。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家运营 / 老板 | 在工作台或连接器中心调用外部真实域名 HTTP/MCP/OAuth 连接器 | 作为商家，我希望连接器在 Node 24 下稳定连通且 OAuth 密钥与审批门禁安全可靠，以便安全对接外部业务系统 | FR-01, FR-02, FR-03 |
| US-02 | 平台管理员 | 在管理端紧急熔断官方市场连接器或配置平台技能能力包 | 作为平台管理员，我希望一键熔断立即阻断商家侧运行期调用，且可在后台维护技能 `requiredSystemPacks` | FR-03, FR-06 |
| US-03 | 商家用户 | 在工作台点选技能胶囊发起对话，或让总管家新建私有技能 | 作为商家，我希望点选技能后直接解锁对应能力包与工具且不因非法分类破坏后续编辑 | FR-05, FR-06 |
| US-04 | 商家用户 | 使用模型对话、流式输出、长音频转写与联网搜索 | 作为商家，我希望模型失败/搜索故障时不卡冻或误扣积分、余额不足前置拦截、转写文本完整返回、隐私数据脱敏落库 | FR-04, FR-07, FR-08 |

## 3. 总体业务流程

### BF-01：跨模块安全调用与计费统一闭环

**参与者与起止**：商家/平台发起模型调用、连接器调用或工具执行 → 前置安全与余额校验 → 外部执行与熔断控制 → 终态结算与脱敏观测。

```mermaid
flowchart LR
    A[请求入口] --> B[统一最前置净额预检\ngetSpendableSummary]
    B -->|不足/冻结/退款暂停| C[402/403/409 快速拦截]
    B -->|通过| D[凭证/权限/HITL 门禁\n+ 统一 SSRF 校验]
    D --> E[原子 Hold 预冻结\n+ 分布式原子熔断器]
    E --> F[外部执行\n模型/MCP/HTTP/搜索]
    F -->|成功| G[按实耗 Commit + 脱敏观测]
    F -->|明确拒单/业务错误| H[releaseConfirmedFailure / releaseHold\n不写共享缓存]
    F -->|状态未知| I[markFeeUnknown 保冻禁切备]
```

## 4. 功能需求（What）

### 4.1 变更与加固需求（纯后端与 Runtime，零 UI 交互变更）

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联缺陷/债务 |
|---|---|---|---|---|---|
| **FR-01** | 任意连接器、OAuth 或模型上游发起外部 HTTP/MCP 请求 | 外部域名 URL / IPv4 / IPv6 / 重定向响应 | 在 `@lingshu/shared` 收敛统一 SSRF 策略（完整 128-bit IPv6 解析：拦截 `::ffff:a9fe:a9fe`、SIIT、NAT64、IPv4-compatible、非压缩环回）与兼容 Node 24 `options.all` 的 `createSafeLookup`；MCP 客户端补流式响应字节截断与 `AbortSignal` 透传 | Node 24 真实域名连接器 100% 正常连通；全部 SSRF 变体被 403/422 拦截；chunked/SSE 超 1MB 被流式中止；8s 超时生效 | B-01, B-12, B-14, D-003 |
| **FR-02** | 配置/读取 OAuth 2.1 连接器或加密存储凭据 | OAuth `authConfig` / 授权回调 / 凭据密文 | `toConnectorDto` 彻底剥离 `clientSecret`；预注册 OAuth `clientSecret` 迁入加密凭据存储（兼容双读平滑过渡）；`buildAuthorizeUrl` 强制校验 `https:` 协议并限制 OAuth 响应体大小；`upsertActive` 不再对 `grantedScopes` 强制并集（支持降权覆盖且先校 scope 再落库）；`credential-cipher` 支持 GCM AAD 绑定（兼容旧密文）并在非 `development`/`test` 环境强制密钥环 | `GET /connectors` 永不返回 `clientSecret`；`javascript:` 授权地址被拒；OAuth 降权不再误唤醒 Turn；非 dev/test 缺失密钥环启动即 Fail-Fast | B-02, B-13, D-003 |
| **FR-03** | 商家调用 `sandboxRunTool`、平台连接器 `invoke` 或管理员操作一键熔断 | 沙箱试跑请求 / MCP 工具调用 / 熔断指令 | `sandboxRunTool` 补齐 `row.status`（拦截 `SUSPENDED_BY_PLATFORM`/`DISABLED`）、安装/工具开关、`connector.manage` 权限及非 `dryRun` 的 L2/L3 审批拦截；`platform-connector-invoker` 检查 `execRes.isError === true`（免扣费且不写 24h 缓存）、移除幂等键 `Date.now()`、透传 `planCode`、支持 `PLATFORM_ABSORBED`/`PLATFORM_TENANT_ID`；管理端与商家侧对 `PLATFORM` 连接器统一读写 `PLATFORM_TENANT_ID` 熔断键；`resilience-executor` 原子化 `INCR+EXPIRE` | 普通成员无法经沙箱绕过下线或 L3 审批；MCP 业务报错零投毒零扣费；平台一键熔断立即阻断 `MARKETPLACE` 商家运行期调用 | B-07, B-08, B-14, D-004 |
| **FR-04** | 模型同步/流式/异步调用、候选重试、运维卡冻释放或长音频转写 | 模型请求 / 候选列表 / 异步作业 | 同步与流式管线重试对齐 `async-job-engine`：`UPSTREAM_REJECTED` 调 `releaseConfirmedFailure` 后才允许切备，`UPSTREAM_UNKNOWN` 保冻并禁止切备；`runtime-pipeline` / `stream-pipeline` 恢复 `redactPayload` 脱敏与 8KB 截断；流式 `inputGuard` 移至首次余额预检之后；`async-job-engine` 支持 `PLATFORM_WAIVED`、`releaseStuckHoldPlatform` 加分布式锁并走安全释冻；`model-async-hands` 保留 `result: snap.result`；`chat`/`jev` 两步调用累计首步用量；`redis-circuit-breaker` 改用单 Lua 原子状态机（含半开单探针 CAS） | 重试不泄漏卡冻 Hold 也不双扣；观测表零明文 PII/Base64；`speech.asr` 返回完整转写文本；熔断器无半开惊群与脏 Key | B-03, B-04, B-10, B-11, B-15, B-16, D-004, D-005 |
| **FR-05** | 工作台首轮点选 `selectedSkillCodes` 或总管家调用 `sys_agent_upsert_private_skill` | 技能编码列表 / 私有技能写参数 | `engine-prepare` 改为单次批量解析 `selectedSkillCodes`，联动挂载 `requiredSystemPacks`（含 `usageGuides`）与 `requiredConnectors`，并施加总字符上限与独立注入避免击穿 Prefix Cache；`SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA` 引用 SSOT `MerchantSkillCategorySchema` 并补 `skillCode` 正则，`agent-skill.service` 强制校验 | 预载技能首轮即解锁所需系统包工具（消除 `TOOL_NOT_FOUND`），DB 事务从 22 次降至 ≤3 次；总管家无法写入非法分类 | B-05, B-06, D-002, D-007 |
| **FR-06** | 查询/合并/维护三层技能（平台/行业/租户） | 技能 CRUD 与 Dossier/Runtime 解析请求 | 抽离唯一 `resolveEffectiveSkills` 纯函数供 `agent-skill.service`、`agent-dossier.helpers`、`db-skill-catalog` 共用，统一停用技能、`locked` 与 `industryCode` 语义；`updatePlatformSkill` 限制仅 `PLATFORM` 可设 `locked`；管理端 API 暴露 `requiredSystemPacks` 读写；创建重名捕获 PG `23505` 转 409；禁止停用技能写入员工绑定/置顶；`deletePlatformSkill` 补审计日志且按剩余有效层判断清理预设引用 | 三处技能解析 100% 一致；重名返回 409；管理员可维护 `requiredSystemPacks` | B-18, D-002, D-005 |
| **FR-07** | 工具/连接器/模型执行前余额预检、搜索失败释放与目录缓存更新 | 余额预检请求 / `web_search` 异常 / 改价写操作 | `open-web.pack.ts` 搜索异常返回 `{ ok: false, message }` 触发 ToolPlane `releaseHold`（保留 A2UI `SEARCH_ERROR` 卡）；`open-media.pack`、`open-desktop-search`、`runtime-bridge` 统一改调 `getSpendableSummary`（扣在途冻结/透支并检冻结态与退款暂停桶）且 402 卡片展示净可用余额；`catalog-pricing.cache` 的 `setActiveSkus`/`setActiveMeters` 接入版本单调 Lua；`seed` 补新插 Meter 缓存失效；`MeteringService` 在 Hold 快照锁定 `planCode`；`calculateDynamicUpgradeProration` 补 `toSafeInteger` | 搜索故障 0 扣费；余额预检零二次打断；改价并发无旧列表回填 | B-09, B-11, B-17, D-001, D-006 |
| **FR-08** | 高频读路径与超大核心服务治理（方案 A 收敛） | 运行期连接器解析 / 网关 Meter 拉取 / 核心服务拆分 | `runtime-bridge` 接入 `capabilityConnectorCache` 与按需点查减少全量事务；`model-gateway` `loadAllModelMetersMap` 接入缓存；消除 `platform-connector-invoker` 硬编码 `resolveToolCostMicros` 改从计价规则读取；按职责将 `connector.service.ts`、`runtime-bridge.service.ts`、`model-gateway.service.ts` 的高膨胀子能力抽离为高内聚辅助模块 | 消除无意义全表扫描与孤儿缓存 Key；单文件职责清晰，保留 100% 对外兼容与 `pnpm check:constraints` 全绿 | D-001, D-006, D-007, D-008 |

## 5. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| **BR-01** | **逾额预检最前置（铁律 #8）**：所有余额预检必须基于 `getSpendableSummary`（扣除在途冻结、透支，校验账户冻结态与退款暂停桶），且严格排在输入合规审核、OAuth 授权与 HITL 审批之前。 | FR-04, FR-07 |
| **BR-02** | **模型重试与 Hold 收敛不变量**：已派发 Hold 仅在 `UPSTREAM_REJECTED`（确认上游未受理/未扣费）经 `releaseConfirmedFailure` 成功释放后才允许切备；`UPSTREAM_UNKNOWN` 必须 `markFeeUnknown` 保冻并立即中止切备。 | FR-04 |
| **BR-03** | **多租户与密文平滑兼容**：任何新增加密 AAD 或 OAuth `clientSecret` 迁表必须向后兼容存量旧格式密文/配置读取，绝不导致存量已配置连接器失效。 | FR-02 |
| **BR-04** | **脱敏与零物理外键约束**：观测日志 `redacted_request_body` / `redacted_response_body` 严禁落入未脱敏 PII 或超长 Base64；如涉及数据库变更严禁使用物理外键，表与字段必须带中文注释。 | FR-02, FR-04 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| **NFR-01** | 静态工程约束门禁 `pnpm check:constraints` 30/30 通过且受影响包 `typecheck` / `build` 0 报错 | 全仓静态门禁与 Turborepo 构建 |
| **NFR-02** | 本地真机 PG 16 + Redis 7 受影响模块集成测试 100% 通过，且测试数据零残留 | 注入 `TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL` 执行 |

## 6. 范围与边界（Scope）

- **包含**：FR-01 ~ FR-08 所覆盖的后端包（`@lingshu/shared`、`@lingshu/billing`、`@lingshu/db`、`@lingshu/model-runtime`、`@lingshu/capability-hub`、`@lingshu/agent-runtime`、`@lingshu/core-domains`、`apps/api`、`apps/agent-worker`）及对应单测与真机 PG/Redis 集成测试。
- **不包含**：前端页面 UI 改造（`apps/web-merchant`、`apps/web-admin`、`packages/ui`）、桌面端 Electron 改造、对外已发布 HTTP 契约破坏性变更。
- **依赖**：本地 PostgreSQL 16（5432）与 Redis 7（6379）运行正常。

## 7. 验收标准（Acceptance Criteria）

### AC-01：Node 24 真实域名连接器与统一 SSRF 防护（关联 FR-01）
- **Given**：在 Node 24 环境下通过 `createSsrfSafeFetch` 请求真实域名（经自定义 DNS mock 或 localhost dev 域名）与各类 SSRF 绕过地址（`http://[::ffff:169.254.169.254]/`、`http://[::ffff:0:127.0.0.1]/`、`http://[64:ff9b::169.254.169.254]/`、`http://[::127.0.0.1]/`、`http://[0:0:0:0:0:0:0:1]/`）。
- **When**：发起请求或校验 `isCloudMetadataOrLinkLocal` / `isPrivateOrReservedIp`。
- **Then**：真实域名在 `options.all === true` 下正常解析建连（不抛 `ERR_INVALID_IP_ADDRESS`）；所有 SSRF 变体均被拦截；MCP chunked/SSE 响应超 1MB 在流式阶段即中止且 `AbortSignal` 能中断 `connect`/`listTools`。
- **验证方式**：自动化单元测试覆盖。

### AC-02：OAuth 密钥防泄漏、加密存储与授权安全（关联 FR-02, BR-03）
- **Given**：配置含预注册 `clientSecret` 的 OAuth 连接器。
- **When**：普通成员调用 `GET /connectors`；恶意 OAuth 元数据返回 `javascript:alert(1)`；OAuth 回调返回缩窄后的 `grantedScopes`。
- **Then**：DTO 中不含明文 `clientSecret`；`clientSecret` 存入加密存储并兼容旧配置双读；非 `https:` 授权地址被拒；降权回调不保留旧 scope 且拒绝唤醒；非 `development`/`test` 缺失密钥环抛出启动错误，GCM 支持 AAD 绑定并兼容旧密文。
- **验证方式**：单测 + 真机 PG/Redis 集成测试。

### AC-03：沙箱越权封堵、平台连接器防投毒与熔断对齐（关联 FR-03）
- **Given**：平台已将某 `MARKETPLACE` 连接器设为 `SUSPENDED_BY_PLATFORM` 或手动开启一键熔断；内置 MCP 返回 `{ isError: true }`。
- **When**：普通成员调用 `sandboxRunTool(dryRun: false)`；商家运行期调用已熔断的 `MARKETPLACE` 连接器；业务调用 `platformConnectorInvoker.invoke`。
- **Then**：沙箱调用被 403 拦截；商家运行期立即触发熔断；MCP `isError: true` 不写入 24h Redis 缓存且释放 Hold 0 扣费；同参数重试幂等键稳定且携带 `planCode` 享套餐折扣。
- **验证方式**：单测 + 真机 PG/Redis 集成测试。

### AC-04：model-runtime 重试防卡冻、脱敏落库与异步转写闭环（关联 FR-04, BR-02, BR-04）
- **Given**：多候选模型链路中候选 1 返回 `429`（`UPSTREAM_REJECTED`）或超时（`UPSTREAM_UNKNOWN`）；请求含手机号/Base64；异步提交 `PLATFORM_WAIVED` 任务与 `speech.asr` 任务。
- **When**：分别触发同步/流式重试、异步提交与 `model-async-hands.queryExecution`。
- **Then**：`429` 经 `releaseConfirmedFailure` 释放 Hold #1 后切备成功；`UPSTREAM_UNKNOWN` 保冻并中止切备；观测表 `redactedRequestBody` 已脱敏截断；流式余额预检早于 `inputGuard`；`PLATFORM_WAIVED` 异步任务走 `COST_ONLY` 不建 Hold；`model-async-hands` 返回包含 `result` 的完整转写文本；`redis-circuit-breaker` 半开态仅放行单探针。
- **验证方式**：`packages/model-runtime` 与 `packages/agent-runtime` 单测 + `model-gateway` 真机集成测试。

### AC-05：技能预载联动挂载、枚举对齐与三层合并统一（关联 FR-05, FR-06）
- **Given**：工作台传入含 `requiredSystemPacks` 的 `selectedSkillCodes`；总管家调用 `sys_agent_upsert_private_skill`；存在停用态租户技能覆写启用态平台技能。
- **When**：执行 `prepareRunContext`、技能创建/更新与三处列表/解析查询。
- **Then**：首轮即挂载所需系统包工具且 DB 事务显著减少并有字数上限；非法 `category` 或非法 `skillCode` 在工具 Schema 与 Service 层均被 400 拦截；三处合并结果 100% 一致；重名创建返回 409；停用技能无法绑定/置顶；管理端支持 `requiredSystemPacks` 读写且删除平台技能落审计日志。
- **验证方式**：单测 + 真机 PG/Redis 集成测试。

### AC-06：计费预检收口、搜索失败免扣与列表缓存版本化（关联 FR-07, FR-08, BR-01）
- **Given**：租户账户存在在途冻结或退款暂停桶导致净可用余额不足；`web_search` 上游抛错；管理员并发改价。
- **When**：触发 `open-media` / `open-desktop-search` / `runtime-bridge` 预检、执行 `web_search`、并发读写 `active_list` 缓存。
- **Then**：预检在 HITL/外部调用前即按净可用余额拦截；`web_search` 失败释放 Hold 扣 0 分；`setActiveSkus`/`setActiveMeters` 拒绝旧版本回填；`runtime-bridge` 与 `model-gateway` 消除无谓全量查询且拆分后所有改动均通过 `pnpm check:constraints` 与全量受影响包测试。
- **验证方式**：单测 + `catalog-pricing` / `capability-hub` / `agent-worker` 真机集成测试 + `pnpm check:constraints`。

## 待确认事项

无（方案 A 已由用户在 `/my-analyze-debt` 交互中明确选定并通过 `/my-auto-feature` 授权全流程执行）。
