# 业务测试计划：Feature 898（model-runtime、连接器、技能与积分计价全局缺陷修复与架构治理）

[返回需求简报](../BRIEF.md)

## 范围与依据

- **有效需求来源**：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-06、BR-01 ~ BR-04、NFR-01 ~ NFR-02）
- **技术方案**：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（T-01 ~ T-06）
- **验证目标**：通过单元测试 + 本地真机 PG 16 / Redis 7 集成测试 + `pnpm check:constraints` 静态门禁，证明全部 6 项 P0、12 项 P1 缺陷已闭环，且保留行为（旧密文兼容、合法连接器/模型/技能/计价链路）零回归、本地库零测试数据残留。

## 已有测试覆盖

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| SSRF 与安全 fetch | `packages/capability-hub/src/domain/domain-security.test.ts` | 已覆盖基础 IPv4 拦截与 `127.0.0.1` fetch | 补 Node 24 真实域名 `options.all === true`、IPv6 SIIT/NAT64/非压缩拦截 |
| 凭据加解密 | `packages/shared/src/security/credential-cipher` 相关单测 | 基础加解密 | 补 `v2:` AAD 绑定、跨租户篡改拒解、`v1:` 旧密文兼容、非 dev/test Fail-Fast |
| 连接器 CRUD/沙箱/计费/OAuth | `packages/capability-hub/src/services/{capability,capability-billing-oauth,connector-template}.pg-redis.test.ts` | 真机 PG+Redis 集成测试 | 补 `clientSecret` 脱敏、沙箱越权/下线拦截、MCP `isError` 免扣费且不写缓存、平台熔断维度对齐、OAuth 降权与 `javascript:` 拦截 |
| model-runtime 管线与熔断 | `packages/model-runtime/src/{core/runtime-pipeline.test.ts, core/async-job-engine.test.ts, domain/domain.test.ts}` + `apps/api/src/modules/model-gateway/*.pg-redis.integration.test.ts` | 同步/异步管线与网关真机测试 | 补 `UPSTREAM_REJECTED` 释冻切备 vs `UPSTREAM_UNKNOWN` 保冻禁切备、`redactedRequestBody` 脱敏、流式余额预检前置、`PLATFORM_WAIVED` 异步豁免、`::ffff:169.254.169.254` SSRF、半开单探针熔断、`speech.asr` `snap.result` |
| 技能管理与运行期挂载 | `apps/api/test/{agent-hitl-presets-skills-replay,official-kb-mount-and-industry-skills}.pg-redis.integration.test.ts` + `packages/agent-runtime/src/core/engine-prepare.test.ts` | 技能 CRUD 与运行期基础流程 | 补预载技能自动挂载 `requiredSystemPacks`、非法分类 400 拦截、三层合并统一、重名 409、停用技能禁绑定、管理端 `requiredSystemPacks` |
| 计价与工具扣费 | `packages/billing/src/domain/*.test.ts`、`apps/api/src/modules/catalog-pricing/*.pg-redis.integration.test.ts`、`apps/agent-worker/src/system-packs/{open-web,open-media}.pack.test.ts` | 计价公式、目录缓存、工具包单测 | 补 `web_search` 失败释放 Hold 0 扣费、在途冻结/退款暂停态净额预检拦截、`active_list` 版本单调防旧列表回填 |

## 待验业务用例

### TC-01：Node 24 真实域名连接器与全变体 SSRF 拦截（AC-01）
- **前提与数据**：Node 24 运行时；构造 mock DNS 返回公网 IP 与各类私网/保留 IP。
- **操作步骤**：1) 传 `{ all: true }` 调用 `createSafeLookup`；2) 校验 `::ffff:169.254.169.254`、`::ffff:0:127.0.0.1`、`64:ff9b::169.254.169.254`、`::127.0.0.1`、`0:0:0:0:0:0:0:1`；3) 触发 MCP chunked 响应超 1MB 与 `AbortSignal` 取消。
- **预期结果**：真实域名返回 `LookupAddress[]` 正常建连；全部 SSRF 变体被拒；chunked 响应流式中止且 `AbortSignal` 立即中断。

### TC-02：OAuth 密钥加密脱敏、协议校验与降权保护（AC-02）
- **前提与数据**：配置含 `clientSecret` 的 OAuth 连接器；构造 `javascript:alert(1)` 授权地址与缩窄 scope 回调。
- **预期结果**：落库为 `encryptedClientSecret` 且 DTO 零明文（仅 `hasClientSecret: true`）；`javascript:` 被拒；降权回调拒绝唤醒且不覆盖旧有效 Token；`v1:` 与 `v2:` 密文均正常加解密。

### TC-03：沙箱权限/下线封堵、MCP `isError` 防投毒与平台熔断对齐（AC-03）
- **前提与数据**：`SUSPENDED_BY_PLATFORM` 或已手动熔断的 `MARKETPLACE` 连接器；返回 `{ isError: true }` 的内置 MCP。
- **预期结果**：普通成员 `sandboxRunTool(dryRun: false)` 被 403 拒绝；商家运行期命中平台熔断；MCP 报错 0 扣费且 24h Redis 缓存无污染；重试幂等键稳定且携带 `planCode`。

### TC-04：model-runtime 重试防卡冻、脱敏落库与异步转写（AC-04）
- **前提与数据**：双候选模型链路；含手机号与大 Base64 的请求；`PLATFORM_WAIVED` 异步任务；`speech.asr` 异步任务。
- **预期结果**：`429` 释放 Hold #1 并切备成功；超时保冻并中止切备；观测表 `redactedRequestBody` 已脱敏截断；流式 `inputGuard` 在余额预检之后；`PLATFORM_WAIVED` 0 Hold；`model-async-hands` 返回含 `result` 的转写文本；半开熔断仅放行 1 探针。

### TC-05：技能预载联动系统包、枚举校验与三层合并一致（AC-05）
- **前提与数据**：含 `requiredSystemPacks` 的官方技能；停用态同名租户技能；总管家调用 `sys_agent_upsert_private_skill`。
- **预期结果**：预载技能首轮即解锁对应系统包工具并受总字数上限约束；旧非法分类 `'content'` 被 400 拦截；三处合并结果一致；重名返回 409；停用技能无法绑定置顶；管理端可读写 `requiredSystemPacks`。

### TC-06：搜索失败 0 扣费、净额预检与活跃列表版本化缓存（AC-06）
- **前提与数据**：存在在途冻结/退款暂停桶的租户；`web_search` 抛错；并发读写 `active_list` 缓存。
- **预期结果**：`web_search` 失败返回 `{ ok: false }` 并释放 Hold；`open-media` / `open-desktop-search` / `runtime-bridge` 按净可用余额拦截；`setActiveSkus`/`setActiveMeters` 拒绝旧版本回填。

## 执行结果

> 执行时间：2026-12-31 · 环境：Windows Node 24 + 本地 PostgreSQL 16 (5432) + Redis 7 (6379) · 静态门禁 `pnpm check:constraints` 30/30 全绿

| 用例 / 已有测试引用 | 结果 | 实际观察与证据 | 问题或复验事项 |
|---|---|---|---|
| TC-01 (`ssrf-ip.test.ts`, `hardening-898.test.ts`, `domain-security.test.ts`, `media-metering-ssrf.test.ts`) | 通过 | `shared` 3/3、`capability-hub` 13/13、`model-runtime` 12/12 全绿；Node 24 `options.all === true`、IPv6 十六进制映射/SIIT/NAT64/非法 `1.2.3.4::1` 均通过 | 无 |
| TC-02 (`ssrf-ip.test.ts`, `hardening-898.test.ts`, `capability-billing-oauth.pg-redis.test.ts`) | 通过 | `v1:`/`v2:` AAD 密文兼容、非 dev/test Fail-Fast、`clientSecret` 脱敏、OAuth 真机 PG+Redis 6/6 全绿 | 无 |
| TC-03 (`hardening-898.test.ts`, `capability.pg-redis.test.ts`) | 通过 | 沙箱紧急下线/权限/L3 审批拦截、平台连接器熔断维度统一、真机 PG+Redis 3/3 全绿 | 无 |
| TC-04 (`runtime-pipeline.test.ts`, `capability-introspector.test.ts`, `model-gateway.pg-redis.integration.test.ts`) | 通过 | 同步/流式重试防卡冻、全路径脱敏、真机 Redis 熔断 Lua 5/5、网关真机 PG+Redis 5/5 全绿 | 无 |
| TC-05 (`ssrf-ip.test.ts`, `engine-prepare.test.ts`, `official-kb-mount-and-industry-skills.pg-redis.integration.test.ts`) | 通过 | `resolveEffectiveSkills` 单一真源、`engine-prepare` 5/5、真机 PG+Redis 行业与技能集成 4/4 全绿 | 无 |
| TC-06 (`open-web.pack.test.ts`, `open-media.pack.test.ts`, `catalog-pricing.pg-redis.integration.test.ts`) | 通过 | `open-web` 4/4、`open-media` 3/3、`catalog-pricing` 真机 PG+Redis 6/6 全绿，测试数据零残留 | 无 |
