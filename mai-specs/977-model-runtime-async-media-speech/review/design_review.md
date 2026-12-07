# 977 技术方案评审报告（Design Review）

> Feature：977（异步 AIGC 媒资与语音模型引擎） | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[TECH_DESIGN.html](../design/TECH_DESIGN.html) | 需求真源：[PRD.md](../spec/PRD.md)（v3） | 代码基线：`main@adac5d7` | 首轮评审：2026-12-07 | 复评通过：2026-12-07

[返回需求简报](../BRIEF.md) · [查看技术方案](../design/TECH_DESIGN.md) · [查看代码设计](../design/CODE_DESIGN.md) · [查看 HTML 审阅版](../design/TECH_DESIGN.html)

---

## 总体结论

- **评审结论**：**通过（复评通过）** — 首轮 **2 项 P0、4 项 P1、2 项 P2** 全部逐条闭环；复评过程中新增识别的 **3 项实施级细化（R2-01 ~ R2-03）** 亦已同步修订落盘，当前 **0 项未解决阻断项**，可进入 `my-implement-code` 按 T1 ~ T8 顺序实施。
- **复评核验摘要（2026-12-07 二轮复核）**：
  - **DR-01（已闭环）**：`model_async_jobs` 新增 `plan_code` 与 `actor_role` 固化列，`CODE_DESIGN.md` 模块 3 显式给出 `rebuildJobTenantContext(job)` 还原 `role` 与 `entitlements.planCode`，T5 验收补充 `PRO` 套餐折扣终态一致性测试。
  - **DR-02（已闭环）**：Submit 改为两阶段落库（`createPendingPlaceholder` 先落 `PENDING` 借 `uq_majob_tenant_idem` 在 DB 层串行化并发 → 占槽 + Hold + Submit Failover → CAS `PENDING → QUEUED`），`enqueuePollJob` 移出 Submit `try/catch`（失败仅记 warn 不回滚 Hold，由 `reconcile` 补队自愈）；`reconcile` 同步覆盖异常滞留 `PENDING` 清理；T5 补充 5 并发压测与入队失败自愈用例。
  - **DR-03（已闭环）**：分布式锁已对齐 `packages/redis/src/lock.ts` 的 `DistributedLockPort.acquire({ target, ttlMs: 60_000, waitTimeoutMs: 0, autoRenew: true })` 与 `lockHandle.release()`；限流器释放已修正为 `rateLimiter.release`；`TenantEntitlements` 新增 `mediaAsyncConcurrency` 并在 `candidate-planner.ts` 对齐 `media_async` 套餐分档与企业覆写；`quarantineFile` 明确复用 `FileQueryPort.markFileDeleted`。
  - **DR-04（已闭环）**：`ssrf-guard.ts` 已剥离 IPv6 URL 方括号（`replace(/^\[|\]$/g, '')`）、覆盖完整 `fe80::/10`（`/^fe[89ab][0-9a-f]:/i`），并采用 Node 24 原生 `node:https`/`node:http` 自定义 `lookup` + `servername` 固定已校验 IP 建连，零新增依赖消除 DNS Rebinding TOCTOU 窗口。
  - **DR-05（已闭环 — 采用方案 A）**：`image_openai` 在 Worker 执行前先 CAS `QUEUED → RUNNING` 防读超时重跑（`reconcile` 同步拦截 `image_openai` `RUNNING` 态禁止补队重跑）；仅当首次同步请求返回明确 HTTP `429/5xx`（严格排除读超时/网络中断）时，按方案 A 在 Worker 内对剩余候选执行一次 Failover（释放旧 Hold、按新模型重算倍率并重新 Hold）；`enqueuePollJob` 显式指定 `attempts: 1`。
  - **DR-06（已闭环）**：3 个薄适配器（`createModelBillingAdapter`、`createModelFileResolverAdapter`、`createModelMediaStorageAdapter`）统一收口至 `packages/model-runtime/src/adapters/`（结构化窄依赖，零新增包依赖、零循环依赖），`apps/api` 与 `apps/job-worker` 共享；`FileService.ingestServerStream` 明确跳过前端 `requiredPermission`、使用 `majob:{jobId}:{index}` 幂等键、Multipart 异常 `catch` 强制 `AbortMultipartUpload`。
  - **DR-07 / DR-08（已闭环）**：管理端试跑抽屉明确复用 `@lingshu/ui` `FileUploader`、详情抽屉禁裸 `JSON.stringify`、`VoiceCatalogEditor` / `BpsMultiplierEditor` 独立拆分；删除冗余的 `RedisKeys.modelAsyncPollLock`。
  - **复评新增细化并当场闭环（R2-01 ~ R2-03）**：
    - **R2-01**：明确 `model_async_jobs` 的 `provider_id`、`model_key`、`protocol` 在 `PENDING` 占位态可空（`QUEUED` 锁定写入），避免 0015 DDL `NOT NULL` 阻断两阶段插入；
    - **R2-02**：新增可空列 `worker_payload_json` 供延迟执行协议（`image_openai` 首次执行 / 方案 A Failover / `reconcile` 补队）读取完整生图参数，终态清空置 `NULL` 且管理端接口严禁返回；
    - **R2-03**：核实仓库 `package.json` 未显式安装 `undici`，将固定 IP 建连改为 Node 24 原生 `node:https`/`node:http` `request({ lookup, servername })`，零新增第三方依赖且直接输出 `Readable` 流。
- **本次审查重点与未覆盖范围**：
  - **已核验**：核心状态机与资金/并发不变量、`packages/shared` / `packages/db` / `packages/redis` / `packages/core-domains` / `packages/model-runtime` / `apps/job-worker` 真实代码接口与 `package.json` 依赖方向、`lingshu-ui-ux` 与 `scripts/check-constraints.mjs` 工程门禁、`TECH_DESIGN.md` / `CODE_DESIGN.md` / `TECH_DESIGN.html` 三文档一致性。
  - **未覆盖**：各上游厂商（百炼/火山方舟/智谱/OpenAI）真实 HTTP 报文与错误码映射细节（属 T4 实施期单测与联调核验范围）；`spec/prototype/index.html` 视觉像素级走查。

---

## 历史发现与复核状态追踪

| ID | 优先级 | 状态 | 类别 | 问题摘要 | 复核依据 |
|---|---|---|---|---|---|
| **DR-01** | **P0** | **已解决** | 资金正确性 | 异步作业固化提交时 `plan_code` 与 `actor_role`，Worker 终态还原 `TenantContext` 保障套餐折扣一致 | `TECH_DESIGN.md` 2.1.1 / 2.3.1 / T1 / T5、`CODE_DESIGN.md` 模块 3 `rebuildJobTenantContext` |
| **DR-02** | **P0** | **已解决** | 幂等/资损 | Submit 改为 `PENDING` 占位 + CAS `QUEUED` 两阶段落库，`enqueuePollJob` 移出 `try/catch` 由 `reconcile` 自愈 | `TECH_DESIGN.md` 2.1.2 / 2.3.3 / T5、`CODE_DESIGN.md` 模块 1 & 模块 3 `submitAsyncModelJob` |
| **DR-03** | **P1** | **已解决** | 契约/并发 | 对齐 `DistributedLockPort.acquire(..., autoRenew: true)`、`rateLimiter.release`、`mediaAsyncConcurrency` 分档覆写与 `markFileDeleted` | `TECH_DESIGN.md` D5 / 2.1.3 / 2.3.2 / 2.3.3、`CODE_DESIGN.md` 模块 3 |
| **DR-04** | **P1** | **已解决** | 安全 | 剥离 IPv6 方括号、覆盖 `fe80::/10`、Node 原生 `http/https` 自定义 `lookup` 固定 IP 消除 DNS Rebinding | `TECH_DESIGN.md` 2.3.3 / 第 3 节、`CODE_DESIGN.md` 模块 4 `fetchSafeRemoteMediaStream` |
| **DR-05** | **P1** | **已解决** | 容灾/状态机 | 按方案 A 明确 `image_openai` CAS `QUEUED → RUNNING` 防重跑 + 明确 `429/5xx` 单次 Failover，入队固定 `attempts: 1` | `TECH_DESIGN.md` D2 / 2.1.2 / 2.3.3、`CODE_DESIGN.md` 模块 3 `executeSyncImageWithPlanAFailover` |
| **DR-06** | **P1** | **已解决** | 架构边界 | 3 个薄适配器收口 `packages/model-runtime/src/adapters/` 共享；补全 `ingestServerStream` 权限、幂等键与 Multipart `Abort` | `TECH_DESIGN.md` D1 / 2.3.2 / 2.3.3 / T2 / T5 / T6 |
| **DR-07** | **P2** | **已解决** | UI 门禁 | 明确复用 `@lingshu/ui` `FileUploader`、禁裸 `JSON.stringify`、拆分 `VoiceCatalogEditor` 与 `BpsMultiplierEditor` | `TECH_DESIGN.md` 2.3.5 / T7 |
| **DR-08** | **P2** | **已解决** | 减法简化 | 删除冗余的 `RedisKeys.modelAsyncPollLock` | `TECH_DESIGN.md` 2.1.3 A / D5 |

---

## 首轮详细发现归档（已全部闭环，保留作审计轨迹）

### DR-01（P0 — 阻断）：异步终态结算丢失租户 `planCode`，导致付费套餐折扣失效与多扣费

- **证据**：
  - 真实代码 [metering.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/catalog-pricing/metering.service.ts#L74-L79)（`estimateAndHold`）与 [metering.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/catalog-pricing/metering.service.ts#L129-L134)（`settleCommit`）以及 [model-billing.adapter.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-billing.adapter.ts#L64-L76)（`calculateSubCallMetering`）均依赖 `ctx.entitlements?.planCode` 计算套餐折扣。
  - [tenant.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/tenant.ts#L7-L12) 明确：`planCode` 缺失时按无套餐折扣 `10000 bps` 兜底。
  - `TECH_DESIGN.md` 2.1.1 的 `model_async_jobs` 表未存储 `plan_code`，`CODE_DESIGN.md:424` 中 Worker 调用 `rebuildJobTenantContext(job)` 无法还原提交时的套餐编码。
- **触发条件与影响**：
  - 任何配置了套餐折扣的 `LITE` / `PRO` / `ENTERPRISE` 租户提交异步任务时，API 侧 `estimateAndHold` 按折扣价冻结，Worker 侧 `settleCommit` 因 `planCode` 缺失按原价 `10000 bps` 结算，直接造成**付费客户多扣费、账实与预估矛盾、甚至触发非预期补扣透支**。
- **可执行修正动作**：
  1. 在 `model_async_jobs` 新增可空列 `plan_code TEXT`（中文注释：提交时固化的租户套餐编码快照，供异步终态计费折扣对齐），Submit 落库 `ctx.entitlements?.planCode ?? null`；
  2. `rebuildJobTenantContext(job)` 还原 `entitlements: job.planCode ? { planCode: job.planCode } : undefined`；同时明确 Worker 侧 `jobCtx.role` 的约定值（如固定内部系统角色或固化 `actorRole`）避免下游服务触发误鉴权。

---

### DR-02（P0 — 阻断）：Submit 先调上游后落库导致并发双提上游，且 `enqueuePollJob` 异常会触发错误 Failover 并误释放已落库 Hold

- **证据**：
  - `CODE_DESIGN.md:271-277` 仅在事务外先 `findByIdempotencyKey`，随后在 346 行直接调用 `input.submitToVendor(candidate, webhookUrl)`，拿到 `vendorTaskId` 后才在 352 行 `INSERT model_async_jobs`。
  - `CODE_DESIGN.md:377-398` 将 `enqueuePollJob` 放在同一个 `try/catch` 内。
- **触发条件与影响**：
  1. **并发幂等击穿（违反 BR-02）**：同一 `(tenantId, idempotencyKey)` 在前端双击或上游超时重试时并发进入，两个请求都会通过 272 行查重并**同时向模型厂商提交两次生成请求**，后落库者撞 23505 释放 Hold 但厂商已产生双倍云账单。
  2. **入队失败引发灾难性误回滚（违反 BR-03）**：若 352 行 `create` 已成功落库 `QUEUED`（含 `vendorTaskId` 与 `holdId`），但 377 行 `enqueuePollJob` 因瞬时 Redis 抖动抛错，代码会进入 385 行 `catch` → 若错误 `retryable` 则继续循环向备渠道重复提交（或全链失败进入 403 行**把已落库运行中作业的 Hold 给释放了**），造成双提 + 白嫖资损。
- **可执行修正动作**：
  - 改为**两阶段落库（复用已定义的 `PENDING` 状态）**：
    1. **先占位**：进入 `submitAsyncModelJob` 第一步即执行 `INSERT model_async_jobs (status = 'PENDING', ...)`（利用 `uq_majob_tenant_idem` 唯一约束在 DB 层彻底串行化同幂等键并发；冲突方直接回读已有记录返回，零重复调上游）；
    2. **再占槽 + Hold + Submit Failover**：仅占位成功的请求执行后续候选链提交；若全链提交失败，将 `PENDING → FAILED`（释放 Hold 与槽位）；
    3. **固化 `QUEUED`**：拿到 `vendorTaskId` 后将 `PENDING → QUEUED`（写入 `providerId`/`modelKey`/`vendorTaskId`/`holdId`/`expiresAt`/`nextPollAt`）；
    4. **入队与提交解耦**：将 `enqueuePollJob` 移出 Submit `try/catch`；一旦 `QUEUED` 落库成功，即使 `enqueuePollJob` 抛错也**绝不回滚 Hold、绝不切换候选**，记 warn 日志正常返回 `AsyncJobHandle`，由 5 分钟 `reconcile-stale-async-jobs` 自动补队自愈。

---

### DR-03（P1 — 重要）：4 处与既有真实代码契约不匹配及长耗时转存锁过期风险

- **证据与逐项核实**：
  1. **分布式锁签名错配 + 300MB 转存缺 Watchdog**：`CODE_DESIGN.md:415,468` 调用 `deps.redisLock.tryAcquire(lockKey, 60_000)` / `deps.redisLock.release(lockKey)`，但真实 [lock.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/redis/src/lock.ts#L31-L34) 仅提供 `DistributedLockPort.acquire({ target, ttlMs, waitTimeoutMs: 0, autoRenew: true })` 返回 `LockHandle | null`，通过 `handle.release()` 释放。且 300MB 视频流式转存（NFR-03）可能超过 60s，若不开启 `autoRenew: true`，锁提前过期会导致另一 Worker 并发重入重复转存。
  2. **限流器释放方法名错配**：`CODE_DESIGN.md:389,404` 调用 `deps.rateLimiter.releaseConcurrency(...)`，真实 [redis-rate-limiter.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/infra/redis-rate-limiter.ts#L81) 方法名为 `release(tenantId, pool, invocationId)`。
  3. **`media_async` 套餐分档与企业版定制覆写漏改**：[candidate-planner.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/candidate-planner.ts#L282) 的 `resolveEffectiveRateLimits` 硬编码了 `if (pool !== 'kb_ingest') return ...`；[tenant.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/tenant.ts#L7-L12) 的 `TenantEntitlements` 仅有 `kbIngestConcurrency`。PRD BR-10 要求 `media_async` 按套餐分档且「企业版支持定制权益覆写」，方案 2.1.3 与 T1/T5 均未列出对应变更。
  4. **`quarantineFile` 落库语义缺失**：[storage.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/schema/storage.ts#L40-L41) 中 `storage_files.status` 仅有 `PENDING / CONFIRMED / EXPIRED / DELETED`，[file-query.port.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/file/file-query.port.ts#L19-L34) 仅有 `markFileDeleted`（标记 `DELETED` 后立即禁读并由 `storage.orphan-sweep` 物理清理 COS）。方案未说明 `quarantineFile` 是复用 `markFileDeleted` 还是新增状态。
- **可执行修正动作**：
  1. `CODE_DESIGN.md` 统一改为 `deps.redisLock.acquire({ target: { scope: 'system', resource: \`model_async_poll:\${jobId}\` }, ttlMs: 60_000, waitTimeoutMs: 0, autoRenew: true })` 与 `handle.release()`；
  2. 将 `releaseConcurrency` 修正为 `release`；
  3. 在 T1/T5 补充：`TenantEntitlements` 新增 `mediaAsyncConcurrency?: number`；`resolveEffectiveRateLimits` 对 `pool === 'media_async'` 增加与 `kb_ingest` 对称的分档与企业版覆写逻辑；
  4. 在 2.3.2 明确：`quarantineFile` 直接复用 `fileQueryPort.markFileDeleted(tenantId, fileId)`（零改 993 表结构，立即阻断任何租户/管理端读取，并由现有 `storage.orphan-sweep` 回收 COS 物理对象）。

---

### DR-04（P1 — 重要）：SSRF 防护存在 IPv6 方括号解析 Bug、`fe80::/10` 覆盖不全与 DNS Rebinding 窗口

- **证据**：
  - `CODE_DESIGN.md:527`：`if (net.isIP(parsed.hostname))`。在 Node.js 中，`new URL('http://[::1]/a.png').hostname` 返回 `'[::1]'`（含方括号），`net.isIP('[::1]')` 返回 **`0`**！同理 `[::ffff:127.0.0.1]` 也会漏过 IP 字面量分支落入 `dns.lookup`。
  - `CODE_DESIGN.md:508`：仅检查 `lower.startsWith('fe80')`，而 RFC 4291 链路本地段为 `fe80::/10`（`fe80` ~ `febf`），`fe81::` ~ `febf::` 会被放行。
  - `assertSafeRemoteMediaUrl` 先 `dns.lookup` 再由 `fetch` 重新解析 DNS，存在 DNS Rebinding（TOCTOU）窗口。
- **触发条件与影响**：
  - 异常或被劫持的上游返回 IPv6 字面量内网地址或使用短 TTL DNS Rebinding 时，可能绕过 SSRF 防护或触发非预期 DNS 异常。
- **可执行修正动作**：
  1. 对 `parsed.hostname` 先剥离方括号 `const host = parsed.hostname.replace(/^\[|\]$/g, '')` 再调用 `net.isIP(host)`；
  2. IPv6 链路本地改为匹配 `/^fe[89ab][0-9a-f]:/i`（覆盖完整 `fe80::/10`）；
  3. 明确拉取临时 URL 时使用带自定义 `lookup` 的 `undici.Agent`（在底层连接回调中复用已校验的 IP 列表，消除 DNS Rebinding），并在重定向每一跳强制重新校验。

---

### DR-05（P1 — 重要）：D2（`image_openai` 延迟到 Worker 执行）导致 Submit 阶段 Failover 失效与超时重跑风险，且未约定 BullMQ `attempts`

- **证据**：
  - `TECH_DESIGN.md` D2 与 `CODE_DESIGN.md:344-346`：`image_openai` 在 Submit 阶段跳过上游调用，直接落 `QUEUED`（`vendorTaskId = null`）并固化首个候选的 `providerId + modelKey`；Worker 在 `processAsyncPollTick` 严格禁止 Failover（BR-03）。
  - `TECH_DESIGN.md:377-383` 入队 `poll-async-job` 时未指定 `attempts`。
- **触发条件与影响**：
  1. 当路由策略主候选为 `image_openai` 且该渠道返回 `503`/`429` 时，由于 API 侧未探测、Worker 侧禁 Failover，**无法切换到备渠道**（与 AC-03 场景 1 冲突）；
  2. 若 Worker 执行 `image_openai` 时在 HTTP 响应阶段网络超时，`vendorTaskId` 仍为 `null`，若被 `reconcile` 补队或 BullMQ 自动重试，会**重复请求上游生图产生双倍云账单**；
  3. 若 BullMQ 使用默认多 `attempts`，与 `async-job-engine` 自身的阶梯重入队/转存重试叠加，会放大上游 QPS 并在异常时误入 DLQ。
- **可执行修正动作**：
  1. 明确 `image_openai` 在 Worker 侧的状态推进：执行同步生图前先 CAS `QUEUED → RUNNING`（一旦进入 `RUNNING`，`reconcile` 仅允许超期置 `TIMEOUT`，严禁再次触发同步生图 HTTP 请求）；对于 `image_openai` 的 429/5xx 容灾，若要在 D2 下满足 AC-03，须在方案中明确二选一：
     - **方案 A（推荐）**：`model_async_jobs` 在 `QUEUED` 阶段对 `image_openai` 允许在首次请求返回明确 `429/5xx`（非读超时）时，在 Worker 内按策略剩余候选做一次 Failover（并释放旧 Hold、按新模型重新 Hold）；
     - **方案 B**：若保持 Worker 绝对单渠道，须在 PRD/设计中明确 `image_openai` 仅在熔断器已开时于规划期跳过，运行期不跨渠道重提（需负责人确认是否调整 AC-03 口径）。
  2. 在 `enqueuePollJob` 中显式指定 `attempts: 1`，所有查单退避与 3 次转存重试统一由 `async-job-engine` 内部状态机驱动。

---

### DR-06（P1 — 重要）：跨 `apps/api` 与 `apps/job-worker` 共享适配器归属违规风险 & `ingestServerStream` 边界未明确

- **证据**：
  - `TECH_DESIGN.md` T6 将 `model-media-storage.adapter.ts` 放在 `apps/api/src/modules/model-gateway/`，而 `apps/api` 现有 `model-billing.adapter.ts`、`model-file-resolver.adapter.ts` 也在该目录下；2.3.4 节要求 `apps/job-worker/src/worker-app.ts` 同样装配 `ModelBillingPort`、`ModelMediaStoragePort`、`ModelFileResolverPort`。
  - 项目铁律 #1 禁止 `apps/*` 间直接互引。
  - [file.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/file/file.service.ts#L110-L112) 的 `presignUpload` 会校验 `policy.requiredPermission`。
- **触发条件与影响**：
  - 实施 T6 时若不将这 3 个薄适配器下沉至 `packages/*`，`apps/job-worker` 只能复制粘贴 3 份代码（制造规则副本）；
  - `ingestServerStream` 若未明确跳过用户 `requiredPermission`、未规定幂等键与 Multipart 分片异常 `AbortMultipartUpload`，在 Worker 上下文或大视频中断时会触发 403 或 COS 分片垃圾泄漏。
- **可执行修正动作**：
  1. 在 T2/T6 中将 `createModelBillingAdapter`、`createModelFileResolverAdapter`、`createModelMediaStorageAdapter` 下沉至 `packages/core-domains`（或 `packages/model-runtime` 侧统一适配导出），供 `apps/api` 与 `apps/job-worker` 共同复用；
  2. 在 2.3.2 明确 `FileService.ingestServerStream` 契约：服务端代传不校验前端用户 `requiredPermission`、使用 `majob:{jobId}:{index}` 幂等键、Multipart 上传在 `catch` 分支必须调用 COS `AbortMultipartUpload` 清理残留分片。

---

### DR-07（P2 — 建议）：管理端 UI 门禁对齐提醒（`FileUploader` 复用与禁裸 `JSON.stringify`）

- **证据**：
  - [check-constraints.mjs](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/scripts/check-constraints.mjs#L186) 严禁 `apps/web-admin/src/**/*.tsx` 出现任何原生 `<input>`（含 `<input type="file">`）。
  - 经核查，[packages/ui/src/file-uploader.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/file-uploader.tsx) 已实现通用文件上传组件。
  - `lingshu-ui-ux/SKILL.md:54` 规定运营/审计视图禁止裸 `JSON.stringify`。
- **可执行动作**：
  - 在 2.3.5 / T7 中明确：`VideoGenPlayground`（首尾帧）与 `AsrPlayground`（本地音频）直接复用 `@lingshu/ui` 的 `FileUploader`；`AsyncJobDetailDrawer` 的脱敏输入摘要与成本明细采用结构化键值列表渲染，禁裸 `JSON.stringify`；将 `VoiceCatalogEditor` 与 `BpsMultiplierEditor` 拆为独立组件文件以守住单文件 ≤ 300 行红线。

---

### DR-08（P2 — 建议）：减法清理冗余 Redis 锁 Key 定义

- **证据**：`TECH_DESIGN.md:271` 计划在 `packages/shared/src/tenant.ts` 的 `RedisKeys` 新增 `modelAsyncPollLock(jobId)`，但复用了 [lock.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/redis/src/lock.ts#L58-L62) 的 `DistributedLockPort` 后，`resolveLockKey({ scope: 'system', resource: \`model_async_poll:\${jobId}\` })` 已自动生成规范化 Key `ls:sys:lock:model_async_poll:{jobId}`。
- **可执行动作**：删除 `RedisKeys.modelAsyncPollLock` 新增项，仅保留 `RedisKeys.modelAsyncJobDoneChannel(tenantId)`。

---

## 必须补齐 / 可删减 / 保持现状清单

| 分类 | 事项 |
|---|---|
| **本次必须补齐（修完复评后进入实施）** | DR-01（`model_async_jobs.plan_code` 持久化与 `rebuildJobTenantContext` 还原）、DR-02（`PENDING` 占位防并发双提 + `enqueuePollJob` 移出 Submit `try/catch`）、DR-03（修正锁/限流器签名、开启 `autoRenew`、补齐 `media_async` 分档与 `quarantineFile` 语义）、DR-04（修复 IPv6 方括号与 `fe80::/10` + 防 DNS Rebinding）、DR-05（明确 D2 `image_openai` 容灾/防重跑与 `attempts: 1`）、DR-06（共享适配器下沉 `packages/*` + `ingestServerStream` 分片清理与权限边界） |
| **可以删除或简化** | DR-08（删除冗余的 `RedisKeys.modelAsyncPollLock` 构造器） |
| **保持现状（认可且无需过度设计）** | `MODEL_PRESET_SPECS` 静态字典零建表、万分比 `bps` 换算零改 985 表、`catalog-pricing` 最小 5 文件下沉、Webhook 零信任只唤醒不入账、管理端 720px 上下文试跑抽屉范式 |

---

## 待验证与测试规划建议

- **业务测试缺口提示（供编排者参考）**：本方案覆盖资金预冻结/续约/结算、并发幂等、跨租户 FORCE RLS、SSRF 拦截、300MB 流式内存上限及 4 模态 UI，现有任务分解 T5/T6/T7 已覆盖大部分 AC，但建议补充 3 个针对本次评审发现的高价值验证用例：
  1. **套餐折扣一致性测试（对应 DR-01）**：`PRO` 租户提交异步任务并完成终态 `settleCommit`，断言实扣积分与 `PRO` 套餐折扣价一致（不退回原价）；
  2. **高并发同 `idempotencyKey` 提交压测（对应 DR-02）**：`Promise.all` 并发发起 5 次相同 `idempotencyKey` 的 `submitVideoJob`，断言上游 `submitToVendor` 仅被调用 **1 次**、995 Hold 仅创建 **1 笔**；
  3. **入队失败容灾测试（对应 DR-02）**：Mock `enqueuePollJob` 首次抛错，断言作业保持 `QUEUED`、Hold 未被释放，随后运行 `reconcile-stale-async-jobs` 能自动补队推进至 `SUCCEEDED`。
