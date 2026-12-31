# model-runtime、连接器、技能与积分计价全局缺陷修复与架构治理技术方案

> Feature：898 | 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-06） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`HEAD 7e459db` | 状态：已确认（已闭环架构评审 2 P0 / 3 P1 / 3 P2）

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案对应 [PRD.md](../spec/PRD.md) 的 **FR-01 ~ FR-08**、**BR-01 ~ BR-04**、**NFR-01 ~ NFR-02** 与 **AC-01 ~ AC-06**，并承接 [2026-12-31 深度技术债分析报告](../../../docs/technical-debt/2026-12-31-model-runtime-connectors-skills-pricing.md) 中用户选定的 **方案 A（全局最优：T-01 ~ T-06）**。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **零破坏性变更、零物理表迁移**：不改动对外 HTTP 契约，不新增物理表或破坏存量密文/配置兼容性，全部通过代码级收敛、Redis Lua 原子脚本、纯函数抽离与平滑双读实现。
- **单一真源（SSOT）优先**：
  - 将 IPv4/IPv6 完整 128-bit SSRF 判定原语与 Node 24 兼容的 `createSafeLookup` 下沉至 `@lingshu/shared/security/ssrf-ip.ts`，消除 `model-runtime` 与 `capability-hub` 两套不对称防线。
  - 将三层技能合并规则收敛为 `@lingshu/shared` 的 `resolveEffectiveSkills` 纯函数，供 `agent-skill.service`、`agent-dossier.helpers` 与 `db-skill-catalog` 共同复用。
  - 将余额预检口径统一收口至 `creditQueryPort.getSpendableSummary`（扣在途冻结/透支，检冻结态与退款暂停桶）。
- **严格遵守工程宪章**：严禁进程内业务状态、严禁物理外键、所有单测与真机 PG 16 + Redis 7 集成测试清零残留数据、新拆分子模块遵循单文件 ≤300 行。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Shared["@lingshu/shared（公共安全与领域真源）"]
        S1["security/ssrf-ip.ts\n128-bit IPv6/IPv4 归一化与私网/元数据判定"]
        S2["security/credential-cipher.ts\nGCM AAD 绑定（兼容旧密文）+ 非 dev/test Fail-Fast"]
        S3["skill-resolution.ts\n三层技能合并纯函数 + MerchantSkillCategorySchema"]
    end

    subgraph Cap["@lingshu/capability-hub（连接器）"]
        C1["ssrf-fetch.ts：兼容 Node 24 options.all"]
        C2["oauth21.service.ts：https 校验 + clientSecret 加密双读 + 降权覆盖"]
        C3["connector.service.ts（按职责拆出 sandbox/metrics 辅助模块）"]
        C4["platform-connector-invoker.service.ts：拦 isError + 稳定幂等键 + planCode + 规则读成本"]
        C5["mcp-client.adapter.ts：流式字节截断 + AbortSignal 透传"]
        C6["runtime-bridge.service.ts：getSpendableSummary + 统一熔断 Key + 读缓存"]
    end

    subgraph Model["@lingshu/model-runtime & @lingshu/agent-runtime"]
        M1["runtime-pipeline / stream-pipeline：UPSTREAM_REJECTED 释冻、UPSTREAM_UNKNOWN 禁切备、redactPayload"]
        M2["async-job-engine：PLATFORM_WAIVED + releaseStuckHoldPlatform 加锁"]
        M3["redis-circuit-breaker：单 Lua 原子状态机（含半开单探针 CAS）"]
        M4["engine-prepare：批量预载技能 + 联动挂载系统包/连接器 + 字数预算"]
        M5["model-async-hands：保留 speech.asr snap.result"]
    end

    subgraph Pricing["@lingshu/core-domains & apps/agent-worker"]
        P1["catalog-pricing.cache：active_list 版本单调 Lua"]
        P2["metering.service：Hold 快照锁 planCode"]
        P3["open-web / open-media / open-desktop-search：失败返回 ok:false + getSpendableSummary"]
    end

    Shared --> Cap
    Shared --> Model
    Shared --> Pricing
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：OAuth `clientSecret` 加密存储** | 经 `CredentialVaultService.encryptInlineSecret/decryptInlineSecret`（AAD 强制绑定 `connector.tenantId` + `connector.id`，严禁使用调用方 `ctx.tenantId`）存入 `connectors.auth_config.encryptedClientSecret` 并剔除明文 `clientSecret`；读取时优先解密、兼容旧明文双读；`toConnectorDto` 彻底剥离 `clientSecret` 与 `encryptedClientSecret`（仅暴露 `hasClientSecret: boolean`）。 | 备选：新建表或复用 `connector_credentials` 行（需改动 `authScope` 唯一索引与大量查询）。当前方案零 DDL 变更、100% 加密落库、零迁移停机。 | 已确定 | 见 2.2.1 |
| **D2：GCM AAD 平滑兼容格式** | 密文前缀从 `v1:` 扩展支持 `v2:`（带 AAD 校验）；`encryptCredentialPayload` 传入 `aad` 时生成 `v2:` 密文，`decryptCredentialPayload` 遇 `v1:` 自动无 AAD 解密（兼容存量数据），遇 `v2:` 强制校验 AAD。`resolveCredentialKeyRing` 对 `NODE_ENV` 为 `production`/`staging`/`preprod` 等非 `development`/`test`/`undefined` 环境缺失密钥环 Fail-Fast。 | 备选：原地升级 `v1:` 要求全库重写密文（高风险）。双版本前缀零风险且可随每次轮换自然升级至 `v2:`。 | 已确定 | 见 2.2.1 |
| **D3：同步/流式重试 Hold 收敛** | 直接复用 `error-classifier.ts` 既有的 `classified.dispatchCategory`（校准 HTTP 404 归类）：`UPSTREAM_REJECTED` 调用 `deps.billingPort.releaseConfirmedFailure(params.ctx, activeHold.holdId, invocationId, reason)`（4 位置参数）后允许切备；`UPSTREAM_UNKNOWN` 调用 `markInterrupted` 并**立即中止切备抛错**。 | 备选：允许 `UPSTREAM_UNKNOWN` 继续切备（会导致双模型双扣与 Hold 孤儿单，违背 BR-02）。 | 已确定 | 见 2.2.2 |
| **D4：熔断器单 Lua 原子化** | `redis-circuit-breaker.ts` 改用 2 个短 Lua 脚本（`LUA_CHECK_AND_ACQUIRE_PROBE` 与 `LUA_RECORD_FAILURE`）：半开态通过 Hash `probe_in_flight` 仅放行 1 个探针；失败计数用固定窗口（仅首错设置 `EXPIRE`）避免滑动 TTL 慢错累积误熔断。 | 备选：继续用多次 Redis 往返（存在竞态脏 Key 与半开惊群）。 | 已确定 | 见 2.2.2 |
| **D5：预载技能首轮挂载与 Prefix Cache 保护** | 在 `engine-prepare.ts`（`assembleFiveLayerMessages` 之前）通过 `loadSkillsContentBatch` 单次解析全部 `selectedSkillCodes`，直接读取 `SYSTEM_PACK_PRUNED_VIEW_STATE_KEY` 挂载 `requiredSystemPacks` 工具并透出 `usageGuides`，将 `requiredConnectors` 合并至首轮连接器挂载；预载正文设总上限 `24_000` 字并注入 `pluginCtx.dynamicTailHints`（Layer 5）以保护 `stablePrefixHash`。 | 备选：推迟到 `step-loop` 挂载（首轮仍 `TOOL_NOT_FOUND`）或无上限拼接进 Layer 3（击穿 Prefix Cache）。 | 已确定 | 见 2.2.3 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 零 DDL 数据结构与契约变更
- 不新增物理表，不改列定义。
- `@lingshu/shared` 新增导出：
  - `packages/shared/src/security/ssrf-ip.ts`：`parseIpv6To128Bit`、`isCloudMetadataOrLinkLocalIp`、`isPrivateOrReservedIp`（覆盖标准 IPv4、IPv6 十六进制映射 `::ffff:a9fe:a9fe`、SIIT `::ffff:0:0/96`、NAT64 `64:ff9b::/96` & `64:ff9b:1::/48`、IPv4-compatible `::/96`、废弃站点本地 `fec0::/10`、链路本地 `fe80::/10`、ULA `fc00::/7`、环回 `::1` 与任意非压缩形式）。
  - `packages/shared/src/skill-resolution.ts`：`resolveEffectiveSkills` 纯函数（统一 `PLATFORM` / `INDUSTRY` / `TENANT` 三层覆盖、`enabled` 跳过、`locked` 仅 `PLATFORM` 生效、`industryCode` 严格匹配逻辑）。
- `packages/shared/src/security/credential-cipher.ts`：扩展 `encryptCredentialPayload(payload, keyRing, aad?)` 与 `decryptCredentialPayload(ciphertext, keyRing, aad?)`，支持 `v2:`（带 AAD）与 `v1:`（向后兼容）。

#### 2.1.2 跨模块接口变更（向后兼容）
- `AdminCreatePlatformSkillBodySchema` / `AdminUpdatePlatformSkillBodySchema`（`apps/api/src/modules/agent/admin-agent.routes.ts`）与 `agent-skill.service.ts`：新增可选字段 `requiredSystemPacks?: string[]`。
- `SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA`（`packages/agent-runtime/src/core/system-pack-governance.ts`）：`category` 改为复用 `MerchantSkillCategorySchema.optional()`，`skillCode` 补 `/^[a-z][a-z0-9_-]{1,63}$/` 校验。
- `SkillCatalogPort`（`packages/agent-runtime/src/ports/extension-ports.ts`）：新增可选批量方法 `loadSkillsContentBatch?(ctx, codes, opts)`（保留原 `loadSkillContent` 兼容）。
- `PlatformConnectorInvokerDeps`：新增可选 `pricingService?: PricingService`；`PlatformConnectorInvokeInput`（同步 `packages/core-domains/src/legal/ports.ts`）新增可选 `planCode?: PlanCode`。
- `RedisKeys`（`packages/shared/src/redis-keys.ts`）：新增 `catalogActiveListVersion()` 与 `pricingActiveListVersion()`；`CatalogPricingCachePort` 扩展版本读取与 `expectedVersion` 参数。

### 2.2 分模块详细设计

#### 2.2.1 连接器与安全基座（T-01 + T-05）
1. **Node 24 `createSafeLookup` 修复（`packages/capability-hub/src/security/ssrf-fetch.ts`）**：
   - 检查 `options && typeof options === 'object' && options.all === true`：为 `true` 时回调 `callback(null, records.map((r) => ({ address: r.address, family: r.family })))`；否则回调 `callback(null, first.address, first.family)`。
   - 跨 Origin 重定向时剥离全部自定义认证头（传入 `sensitiveHeaderNames` 集合）与敏感 query；对 `301`/`302`/`303` 将 `POST` 转为 `GET` 并清空 body。
2. **统一 SSRF IP 策略（`packages/shared/src/security/ssrf-ip.ts`）**：
   - `packages/capability-hub/src/domain/ssrf-policy.ts` 与 `packages/model-runtime/src/domain/ssrf-guard.ts` 均委托至 `ssrf-ip.ts` 的 128-bit 解析函数，彻底消除两套实现漂移。
3. **OAuth 2.1 与凭据安全（`oauth21.service.ts`、`connector.service.ts`、`capability-credential.repo.ts`、`credential-cipher.ts`）**：
   - `sanitizeAuthConfigForDto(authConfig)`：剔除 `clientSecret` 与 `encryptedClientSecret`，若存在任一则附加 `hasClientSecret: true`。
   - 创建/更新连接器时，先确定 `connector.id` 与 `connector.tenantId`，若 `authConfig.clientSecret` 为非空字符串，调用 `credentialVault.encryptInlineSecret(clientSecret, buildConnectorSecretAad(connector.tenantId, connector.id))` 存入 `authConfig.encryptedClientSecret` 并删除明文 `clientSecret`。
   - `resolveOAuthClient` 通过 `credentialVault.decryptInlineSecret`（绑定 `connector.tenantId` + `connector.id`）优先解密 `encryptedClientSecret`，兜底兼容存量明文 `clientSecret`。
   - `discoverOAuthEndpoints` / `buildAuthorizeUrl` 强制校验 `authorizationEndpoint` 必须为 `https:`（仅 `allowLocalhostDev` 允许本地 `http:`）；所有 OAuth HTTP 响应改用 `readResponseWithByteLimit`（1MB 上限）。
   - `capabilityCredentialRepository.upsertActive` 新增 `replaceScopes?: boolean`（默认 `false` 保持兼容，OAuth 回调传 `true` 以新授权 scope 覆盖旧值），且 `handleOAuthCallback` **先校验新 scope 覆盖 `requiredScopes`，通过后再落库覆盖 Token**。
   - `resolveCredentialKeyRing`：当 `env.NODE_ENV` 已设置且不为 `'development'` / `'test'`（例如 `production`/`staging`/`preprod`）且未配置 `CAPABILITY_CREDENTIAL_KEY_RING` 时立即抛错 Fail-Fast（本地脚本未设置 `NODE_ENV` 时保持开发默认行为不阻断单测）。
4. **沙箱越权、平台连接器防投毒与熔断对齐（`connector.service.ts`、`platform-connector-invoker.service.ts`、`runtime-bridge.service.ts`、`mcp-client.adapter.ts`、`resilience-executor.ts`）**：
   - `sandboxRunTool`：校验 `row.status === 'ACTIVE'`（拦截 `SUSPENDED_BY_PLATFORM`/`DISABLED`）；对 `MARKETPLACE` 检查租户安装开关 `install.enabled` 与 `toolOverrides[rawToolName]?.enabled`；非 `dryRun` 时校验 `connector.manage` 权限，且拦截 `L2_CONFIRM`/`L3_STRONG_APPROVAL` 工具（提示在对话审批流中执行或强制 `dryRun: true`）。
   - `platform-connector-invoker.service.ts`：
     - 检查 `if (execRes.isError)`：不写 Redis 缓存、走 `releaseHold('UPSTREAM_TOOL_ERROR')`、审计记 `status: 'FAILED'` 并抛出结构化错误；
     - 幂等键移除 `:${Date.now()}`，改为基于 `(tenantId, traceId, connector.slug, toolName, stableArgsHash)` 确定性构造；
     - 构造 `meteringCtx` 时透传 `input.planCode`（来自调用方 `ctx.entitlements?.planCode`）；
     - 跳过 `PLATFORM_TENANT_ID` 与 `pricingPolicy === 'PLATFORM_ABSORBED'` 的 Hold（通过 `pricingService?.getActiveMeterByKey` 前置读取规则策略，避免调用 `estimateAndHold` 抛 400）；
     - 移除 `resolveToolCostMicros` 硬编码单价：未命中缓存时优先采用 `settled.costCnyMicros` 或 `rule.costConfig.unitCostMicros` 写审计，缓存命中时审计记 `estimatedCostMicros: 0`（保留现行账本 `SettleCommitInput` 契约零破坏）。
   - 熔断器租户 Key 统一：对 `row.ownerScope === 'PLATFORM'` 的连接器，商家运行期（`runtime-bridge`）、沙箱（`sandboxRunTool`）与管理端手动熔断统一使用 `PLATFORM_TENANT_ID` 作为熔断维度。
   - `mcp-client.adapter.ts`：对 `fetch` 包装流式字节计数 TransformStream/ReadableStream 拦截器（超 1MB 立即 `cancel` 抛 `CONNECTOR_RESPONSE_TOO_LARGE`），并将 `params.signal` 透传给 `fetch` 与 `connect`/`listTools`。
   - `resilience-executor.ts`：`INCR` + `EXPIRE` 合并为单条 Lua 脚本保证原子性。
   - `merchant-capability.routes.ts`：`UpdateMerchantConnectorSchema` 限制 `status` 仅允许 `'ACTIVE' | 'DISABLED'`（禁止商家自设 `SUSPENDED_BY_PLATFORM`）。

#### 2.2.2 model-runtime 与 agent-runtime 适配（T-02）
1. **同步/流式重试 Hold 收敛（`runtime-pipeline.ts`、`stream-pipeline.ts`、`error-classifier.ts`）**：
   - 直接复用 `classified.dispatchCategory`（并在 `error-classifier.ts` 校准上游 HTTP 404 为 `UPSTREAM_REJECTED`）：
     - 若为 `UPSTREAM_REJECTED` 且无输出/无用量：`await deps.billingPort.releaseConfirmedFailure(params.ctx, activeHold.holdId, invocationId, \`UPSTREAM_REJECTED:${classified.code}\`)`，清空 `activeHold`/`dispatchedHoldId`，允许继续切备；
     - 若为 `UPSTREAM_UNKNOWN`（超时/5xx/网络中断）：`await deps.billingPort.markInterrupted(...)`，记录 `unresolvedHoldId`，**立即 `throw classified.appError` 禁止切备**。
2. **脱敏与流式预检前置（`runtime-pipeline.ts`、`stream-pipeline.ts`、`modality-pipeline.ts`）**：
   - `redactedReq = redactPayload(plainReqJson)`（8KB 截断 + 手机号/身份证/Token/Base64 脱敏）；`runtime-pipeline` 响应体 `redactedResponseBody` 同样过 `redactPayload`。
   - `stream-pipeline.ts` 将 `inputGuard.checkInput` 移至首次 `estimateAndHold`（余额预检）通过之后、外调上游之前执行一次（对齐 `runtime-pipeline.ts`）。
   - `modality-pipeline.ts` 结算异常分支补 `recordObservationSafely`。
3. **异步引擎与驱动修复（`async-job-engine.ts`、`model-async-hands.adapter.ts`、`chat.ts`、`jev.ts`、`video-driver.ts`、`openai-compat-driver.ts`、`redis-sticky-store.ts`）**：
   - `resolveBillingMode` 补 `if (billingContext?.mode === 'PLATFORM_WAIVED') return 'COST_ONLY'`，并在日志写入 `parentBizKey: billingContext.reason`。
   - `releaseStuckHoldPlatform`：加 `model_async_poll:${jobId}` 分布式锁，校验 `vendorTaskId === null && dispatchState?.phase !== 'SENDING' && dispatchState?.phase !== 'UNKNOWN'`，优先先 `releaseConfirmedFailure` 成功再落 `CANCELLED` 终态。
   - `model-async-hands.adapter.ts`：`queryExecution` / `cancelExecution` 的 `output` 改为 `JSON.stringify({ jobId, outputFiles: snap.outputFiles, ...(snap.result !== undefined ? { result: snap.result } : {}) })`。
   - `chat.ts`（L3 纠错）与 `jev.ts`（logprobs 降级）：第 2 步抛非 `StructuredOutputRepairError` 异常时，将首步 `first.usage` 包装抛出供 `runtime-pipeline` 准确扣费而非误判 0 用量。
   - `video-driver.ts`：终态 `SUCCEEDED`/`SUCCESS` 却缺失 `video_url` 时返回 `{ state: 'FAILED', errorMessage: '上游返回成功但缺少视频产物地址' }`。
   - `openai-compat-driver.ts`：`finish_reason === 'length'` / `'content_filter'` 抛出带 `retryable: false` 的 `AppError`（不计入熔断）。
   - `redis-sticky-store.ts`：对 `redis.get(key)` 预先挂 `.catch(() => null)` 消除 `UnhandledPromiseRejection`。
4. **原子化熔断器（`redis-circuit-breaker.ts`）**：
   - 使用 Lua 脚本原子处理：半开态设置 `probe_in_flight` TTL 锁仅放行单探针；失败计数仅在首次失败（`count == 1`）时设固定窗口 TTL，且达阈值原子置 `state = 'open'`。

#### 2.2.3 技能模块统一与预载闭环（T-03）
1. **唯一三层合并真源（`packages/shared/src/skill-resolution.ts`）**：
   - 规则统一：仅处理 `enabled === true` 的技能进入生效集合；`PLATFORM` 优先于 `INDUSTRY`（严格匹配非空 `industryCode`）与 `TENANT`；仅启用态 `PLATFORM` 技能的 `locked === true` 阻止下层覆写。
   - `agent-skill.service.ts`、`agent-dossier.helpers.ts`、`db-skill-catalog.ts` 全部改为调用 `resolveEffectiveSkills`。
2. **首轮预载联动挂载与批量化（`engine-prepare.ts`、`db-skill-catalog.ts`）**：
   - `db-skill-catalog.ts` 新增 `loadSkillsContentBatch(ctx, codes, opts)`：单次 `resolveForTenant` 批量返回命中技能列表（含 `content`、`requiredSystemPacks`、`requiredConnectors`）。
   - `engine-prepare.ts` 在 `assembleFiveLayerMessages` 之前直接读取 `pluginCtx.state.get(SYSTEM_PACK_PRUNED_VIEW_STATE_KEY)` 挂载 `requiredSystemPacks` 工具（并透出 `usageGuides`），将 `requiredConnectors` 合并到首轮连接器预挂载列表；预载正文总字符上限 `24_000` 字（超限截断并附提示），写入 `pluginCtx.dynamicTailHints`（Layer 5）以保护 `stablePrefixHash`。
3. **写路径契约与校验收口（`system-pack-governance.ts`、`agent-skill.service.ts`、`admin-agent.routes.ts`、`agent-skills.seed.ts`）**：
   - `SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA` 的 `category` 改为 `MerchantSkillCategorySchema.optional()`，`skillCode` 补 `/^[a-z][a-z0-9_-]{1,63}$/`；`agent-skill.service.ts` 同样强制校验。
   - `createTenantSkill` / `createPlatformSkill` 捕获 PG `23505` 转 `AppError.conflict('技能编码已存在')`。
   - `updatePlatformSkill` 仅允许 `existing.scope === 'PLATFORM'` 修改 `locked`；暴露 `requiredSystemPacks` 读写；`deletePlatformSkill` 补平台审计日志，且仅当全库已无同名其他有效层技能时才调用 `removeSkillCodeFromVersionsPlatform`。
   - `updateTenantSkill` 检查生效后的 `effectiveEnabled`（`input.enabled ?? existing.enabled`），为 `false` 时拒绝绑定/置顶。
   - `agent-skills.seed.ts` 构建 Map 时过滤掉软删行（或按 `${scope}:${industryCode ?? ''}:${skillCode}` 建键且活跃行优先）。

#### 2.2.4 积分计价预检收口、缓存版本化与超大服务治理（T-04 + T-06）
1. **搜索失败免扣费（`apps/agent-worker/src/system-packs/open-web.pack.ts`）**：
   - `catch` 块返回 `{ __a2uiSurfaces: [surface], data: { ok: false, message: '联网搜索服务暂时不可用，请先基于已有知识谨慎作答并说明未能完成最新联网核查。' } }`，确保 `tool-plane.ts:369` 命中 `businessRejected = true` 并调用 `releaseHold`。
2. **统一净额预检（`open-media.pack.ts`、`open-desktop-search.tool.ts`、`runtime-bridge.service.ts`）**：
   - 全部改调 `creditQueryPort.getSpendableSummary(ctx.tenantId)`（检查 `status === 'ACTIVE'`、`!refundBlocked` 及 `spendablePoints >= estimatedPoints`）；402 卡片展示 `spendablePoints`。
3. **活跃列表缓存双 Key 版本单调 Lua（`catalog-pricing.cache.ts`、`catalog-pricing.seed.ts`、`pricing.service.ts`）**：
   - 在 `RedisKeys` 新增 `catalogActiveListVersion()` / `pricingActiveListVersion()`；新增双 Key Lua 脚本（`KEYS[1]=listKey, KEYS[2]=verKey`，仅当 `tonumber(redis.call('GET', KEYS[2]) or '0') == tonumber(ARGV[2])` 时写入列表），任意 SKU/Meter 变更与 `seed` 新插均原子 `INCR verKey` + `DEL listKey`。
4. **Hold 快照锁定 `planCode` 与溢出守卫**：
   - `MeteringService.estimateAndHold` 在 `hold.meta.metering` 中保存 `planCode`，`settleCommit` 优先读取快照中的 `planCode`（对存量老 Hold 缺失字段时优雅回落至 `ctx.entitlements?.planCode`）。
   - `catalog-pricing.ts:227` `bonusGrantPoints` 接入 `toSafeInteger`。
5. **高频 N+1 消除与超大服务拆分（T-06）**：
   - `runtime-bridge.service.ts` 接入 `capabilityConnectorCache` 读缓存（按租户版本键校验）并抽离 `runtime-bridge-billing.helpers.ts`（≤300 行）；
   - `PricingService` 新增 `listActiveMeters()`；核实 `model-gateway.service.ts` 的 `loadAllModelMetersMap` 是否需要非 `ACTIVE` 规则（若仅需 `ACTIVE` 则改调 `listActiveMeters()`，若需全态则保留管理端全态批量查询并加短缓存），并抽离 `model-gateway-provider.helpers.ts`（≤300 行）；
   - `connector.service.ts` 抽离 `connector-sandbox.helpers.ts`（≤300 行）。

### 2.3 供评审的关键代码设计（for review check）

#### 片段 1：Node 24 兼容的 `createSafeLookup`（`packages/capability-hub/src/security/ssrf-fetch.ts`）
```ts
function createSafeLookup(allowLocalhostDev: boolean): LookupFunction {
  return (hostname, options, callback) => {
    const returnAll = typeof options === 'object' && options !== null && options.all === true;
    dnsLookup(hostname, { all: true })
      .then((records) => {
        if (records.length === 0) {
          throw AppError.of({ code: 'CONNECTOR_SSRF_BLOCKED', httpStatus: 403, message: `域名解析为空：${hostname}` });
        }
        for (const rec of records) {
          assertSafeRemoteIp(rec.address, allowLocalhostDev);
        }
        if (returnAll) {
          (callback as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(
            null,
            records.map((r) => ({ address: r.address, family: r.family })),
          );
          return;
        }
        const first = records[0]!;
        callback(null, first.address, first.family);
      })
      .catch((err) => {
        if (returnAll) {
          (callback as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(err as NodeJS.ErrnoException, []);
          return;
        }
        callback(err as NodeJS.ErrnoException, '', 4);
      });
  };
}
```

#### 片段 2：同步/流式管线已派发 Hold 的重试收敛（`runtime-pipeline.ts` / `stream-pipeline.ts`）
```ts
if (activeHold && activeHold.holdId === dispatchedHoldId && !producedUsage) {
  if (classified.dispatchCategory === 'UPSTREAM_REJECTED' && deps.billingPort.releaseConfirmedFailure) {
    await deps.billingPort.releaseConfirmedFailure(
      params.ctx,
      activeHold.holdId,
      invocationId,
      `UPSTREAM_REJECTED:${classified.code}`,
    );
    activeHold = null;
    dispatchedHoldId = null;
  } else if (deps.billingPort.markInterrupted) {
    await deps.billingPort.markInterrupted(params.ctx, { holdId: activeHold.holdId, actionId: invocationId });
    unresolvedHoldId = activeHold.holdId;
    activeHold = null;
    dispatchedHoldId = null;
    // UPSTREAM_UNKNOWN 绝不允许继续切备，防止双模型双扣
    throw classified.appError;
  }
}
```

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| `v2:` GCM AAD 升级导致存量 `v1:` 凭证无法解密 | 存量已绑定连接器调用 500 | `decryptCredentialPayload` 显式区分 `v1:`（无 AAD）与 `v2:`（强校 AAD），单测覆盖双版本互操作 | `credential-cipher` 兼容单测 |
| `sandboxRunTool` 补齐 `connector.manage` 与 L2/L3 拦截影响已有测试 | 既有沙箱集成测试可能以普通成员身份调用 | 先排查所有引用 `sandboxRunTool` 的测试，按需修正合法角色/演练参数，保留越权负例测试 | `capability.pg-redis.test.ts` |
| `UPSTREAM_UNKNOWN` 禁止切备后，偶发超时的请求不再自动换模型 | 单次超时直接报错 | 这是防双扣/防孤儿卡冻的硬不变量（BR-02），仅明确拒单（429/401/403 等）切备 | `runtime-pipeline.test.ts` |

---

## 4. 任务分解（映射方案 A：T-01 ~ T-06）

| 任务 | 关联模块/决策 | 变更文件（核心） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T-01 & T-05** | `@lingshu/shared`, `@lingshu/capability-hub`, `@lingshu/db`, `apps/api` (D1, D2) | `shared/src/security/{ssrf-ip.ts, credential-cipher.ts}`, `capability-hub/src/{security/ssrf-fetch.ts, domain/ssrf-policy.ts, services/connector.service.ts, services/connector-sandbox.helpers.ts, services/oauth21.service.ts, services/platform-connector-invoker.service.ts, adapters/mcp-client.adapter.ts, adapters/resilience-executor.ts}`, `db/src/repositories/capability-credential.repo.ts`, `api/src/modules/capability/merchant-capability.routes.ts` | 无 | AC-01, AC-02, AC-03 单测 + 真机 PG/Redis 集成测试全绿 |
| **T-02** | `@lingshu/model-runtime`, `@lingshu/agent-runtime` (D3, D4) | `model-runtime/src/{core/runtime-pipeline.ts, core/stream-pipeline.ts, core/async-job-engine.ts, core/modality-pipeline.ts, domain/ssrf-guard.ts, infra/redis-circuit-breaker.ts, infra/redis-sticky-store.ts, capabilities/chat.ts, capabilities/jev.ts, protocols/video-driver.ts, protocols/openai-compat-driver.ts}`, `agent-runtime/src/adapters/model-async-hands.adapter.ts` | T-01 (`ssrf-ip.ts`) | AC-04 单测 + `model-gateway` 真机集成测试全绿 |
| **T-03** | `@lingshu/shared`, `@lingshu/agent-runtime`, `@lingshu/core-domains`, `@lingshu/db`, `apps/api` (D5) | `shared/src/skill-resolution.ts`, `agent-runtime/src/{core/engine-prepare.ts, core/system-pack-governance.ts, core/types.ts, adapters/db-skill-catalog.ts}`, `core-domains/src/agent-ops/agent-skill.service.ts`, `api/src/modules/agent/{admin-agent.routes.ts, agent-dossier.helpers.ts}`, `db/src/seeds/agent-skills.seed.ts` | 无 | AC-05 单测 + 真机技能集成测试全绿 |
| **T-04 & T-06** | `apps/agent-worker`, `@lingshu/capability-hub`, `@lingshu/core-domains`, `@lingshu/billing`, `apps/api` | `agent-worker/src/system-packs/{open-web.pack.ts, open-media.pack.ts, open-desktop-search.tool.ts, sys-routine.pack.ts}`, `capability-hub/src/services/{runtime-bridge.service.ts, runtime-bridge-billing.helpers.ts}`, `core-domains/src/catalog-pricing/{catalog-pricing.cache.ts, metering.service.ts}`, `api/src/modules/catalog-pricing/catalog-pricing.seed.ts`, `api/src/modules/model-gateway/model-gateway.service.ts`, `billing/src/domain/catalog-pricing.ts` | T-01 | AC-06 单测 + 真机计价/连接器/网关集成测试 + `pnpm check:constraints` 全绿 |
