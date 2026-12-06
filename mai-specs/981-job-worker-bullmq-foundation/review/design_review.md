# 981 技术方案评审报告（Design Review）

> Feature：[981](../BRIEF.md) | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 代码基线：`main@9d6f1ba` | 评审结论：**通过（第二轮复评：全部 P0/P1/P2 已闭环，可进入编码实现）**

---

## 1. 总体结论与依据

- **结论**：**需要修改**（方案整体方向正确、架构干净且高度契合 MVP 与多进程物理隔离原则，但在 **BullMQ 连接隔离**、**`jobId` 碰撞/重入**、**Wave 1 既有测试与 `TenantsPage` 清理清单** 及 **DLQ 查询态语义** 上存在 1 项阻断级 P0 缺陷和 4 项重要 P1 缺口，须先更新方案并确认 `bullmq` 依赖后再进入编码）。
- **已核实亮点（保持现状，无需加戏）**：
  - 新建单一 `@lingshu/core-domains` 并按子路径导出、且 `subscription` 仅下沉守护任务必需最小子集（`store` + `lifecycle.jobs` + `syncTenantEntitlementsInTx`），经真实代码核查零循环依赖、`credit/order/file` 均无反向耦合 `apps/api`；
  - 彻底清理 `apps/api` 残留 `setInterval`、废弃 `*_SWEEP_INTERVAL_MS` 与 Wave 1 两处旧手动触发入口，同时精准保留单租户 `POST /api/v1/admin/credits/accounts/:tenantId/reconcile`，符合零历史兼容原则；
  - 零新增 PG 表迁移、原生 `node:http` 探针，克制无过度设计。

---

## 2. 评审发现清单（按优先级排序）

| 编号 | 级别 | 发现摘要 | 证据位置 | 触发条件与影响 | 可执行修正动作 |
|---|---|---|---|---|---|
| **P0-1** | **P0（阻断）** | **BullMQ `Worker` 与 `Queue`/`ping()` 共用同一 Redis 连接会导致阻塞假死** | `CODE_DESIGN.md` §4 `worker-app.ts`（单 `redisBullMq` 实例同时用于 Queue、2 个 Worker 及 `isReady()` 的 `redisBullMq.ping()`） | BullMQ `Worker` 持续执行阻塞命令（`BZPOPMIN` 等），共享连接会直接卡死 `/readyz` 探针（误报 503）及队列入队/停机流程 | 改为传入 `redisUrl` 工厂：每个 `Worker` 独占 1 个 `purpose: 'bullmq'` 连接，所有 `Queue` 共用 1 个独立非阻塞连接；`/readyz` 仅探活 `pgPool`、`redisGeneral` 与 `queueRegistry` 连接 + `workerHost.isRunning()` |
| **P1-1** | **P1（重要）** | **`sanitizeBullMqJobId` 截断碰撞 + 已完工 `jobId` 重复入队被 BullMQ 静默忽略** | `CODE_DESIGN.md` §2 `sanitizeBullMqJobId`；`TECH_DESIGN.md` §2.1.1（`removeOnComplete: { count: 500 }`） | ① 超长 `idempotencyKey` 截断或 `:`/`__` 混用产生碰撞；② BullMQ 历史队列仍保留同 `jobId` 时，重复入队会被静默忽略返回旧任务，导致人工触发/重放“假成功” | ① 超长或含特殊字符时采用 `safePrefix(48) + '_' + sha256(rawKey).slice(0, 16)`；② `triggerMaintenanceJob` 与 `replayDlqJob` 强制生成带唯一 ID 的 `idempotencyKey` |
| **P1-2** | **P1（重要）** | **清理 `apps/api` 守护任务装配与 `AdminCreditCalibrationDrawer` 漏列 3 处真实调用方** | `apps/api/src/modules/kyb/kyb.pg-redis.integration.test.ts:313`、`apps/api/src/modules/subscription/subscription.pg-redis.integration.test.ts:508-675`、`apps/web-admin/src/pages/TenantsPage.tsx:11,518` | 执行 T5 删除 `app.ts` 4 组任务实例与抽屉组件后，上述 2 个真库集成测试与 `TenantsPage.tsx` 将直接编译失败 | ① 在 T3/T5 明确将两个集成测试改为在测试内直接调用 `@lingshu/core-domains` 工厂；② 在 T5 补列 `TenantsPage.tsx` 移除「手动账务校准」按钮与抽屉引用 |
| **P1-3** | **P1（重要）** | **DLQ 查询状态语义与路径参数白名单校验未显式定稿** | `TECH_DESIGN.md` §2.1.3、`CODE_DESIGN.md` §2 | DLQ 队列无 Worker 消费，任务停留在 `waiting` 态（若误查 `failed` 态将恒返回空）；未校验 `:queueName`/`:dlqQueueName` 白名单会导致非法入参在 Redis 凭空建空队列 | 明确 `listDlqJobs` 读取 `dlqQueue.getWaiting()` / `getWaitingCount()`；所有控制面路由对 `queueName`、`dlqQueueName`、`jobName` 强制 Zod 白名单校验，非法值返回 `404 JOB_QUEUE_NOT_FOUND` |
| **P1-4** | **P1（重要）** | **新增第三方依赖 `bullmq` 需在实施前获得用户显式确认** | `TECH_DESIGN.md` §1.3 D5、`AGENTS.md` 铁律 10 | 未经确认引入新 npm 依赖违反工程宪章 | 由用户显式批准在 `packages/redis` 引入 `bullmq`（^5.x），其余包零新增依赖 |
| **P2-1** | **P2（建议）** | **995 积分 3 个守护任务缺少任务级系统锁** | `apps/api/src/modules/credit/credit-maintenance.jobs.ts` | 多实例或定时+人工并发触发时会重复扫描全表（虽有租户行锁保数据正确，但有额外 DB 扫描开销） | 可选在 T3 下沉时为 995 的 3 个任务补齐系统级非阻塞锁（`waitTimeoutMs: 0`），与 984/994/993 保持一致 |
| **P2-2** | **P2（建议）** | **`QueueOverviewDto.workerCount` 在托管 Redis 禁用 `CLIENT LIST` 时需降级** | `TECH_DESIGN.md` §2.1.3 | 云 Redis 若禁 `CLIENT LIST`，`queue.getWorkersCount()` 抛错会导致 `GET /queues` 整体 500 | 捕获异常并降级返回 `workerCount: null` + `warn` 日志，不阻断队列总览接口 |

---

## 3. 范围与动作区分

- **本次必须补齐（实施前修订方案）**：`P0-1`、`P1-1`、`P1-2`、`P1-3`、`P1-4`。
- **可选顺手增强（不阻塞实施）**：`P2-1`、`P2-2`。
- **保持现状 / 不纳入本次**：不新增 PG 任务表、不开发管理端 `/jobs` 前端页面、保留单租户 `POST /api/v1/admin/credits/accounts/:tenantId/reconcile`。

---

## 4. 测试与验证缺口核查

- `TECH_DESIGN.md` T2/T4/T5 已覆盖真实 Redis 队列/DLQ 集成测试、`apps/job-worker` 9 任务真库端到端测试及 `/api/v1/admin/jobs/*` RBAC 控制面测试；
- 修正 `P0-1` 后，需在 T4 集成测试中增加一条**“Worker 消费中并行请求 `/readyz` 返回 200 且不阻塞超时”**用例，专门锁死连接隔离不变量。

---

## 5. 第二轮复评记录（2026-12-06）

- **复评结论**：**通过**（零残余 P0 / P1，方案与代码设计具备直接实施条件）。
- **逐项闭环核验**：
  - **P0-1（已解决）**：`TECH_DESIGN.md` §2.1.3/§2.3.3/T4 与 `CODE_DESIGN.md` §4 已改为传入 `redisUrl` 按需建连——`Queue` 组共用 1 个非阻塞连接，每个 `Worker` 独占 1 个独立 `purpose: 'bullmq'` 连接；`/readyz` 仅探活 `pgPool`、`redisGeneral` 与 `queueRegistry` 非阻塞连接 + `workerHost.isRunning()`，并已在 T4 纳入“Worker 消费中并发请求 `/readyz` 不阻塞超时”集成测试用例。
  - **P1-1（已解决）**：`CODE_DESIGN.md` §2 `sanitizeBullMqJobId` 已升级为 SHA-256 防截断碰撞编码；`TECH_DESIGN.md` §2.1.1 与 `CODE_DESIGN.md` 已明确手动触发与 DLQ 重放强制携带唯一 `IdFactory.trace()` 后缀。
  - **P1-2（已解决）**：`TECH_DESIGN.md` §2.3.4 与 T5 已补齐 `kyb.pg-redis.integration.test.ts`、`subscription.pg-redis.integration.test.ts` 测试内就地实例化 `@lingshu/core-domains` Job 工厂，并补齐 `apps/web-admin/src/pages/TenantsPage.tsx` 清理清单。
  - **P1-3（已解决）**：`TECH_DESIGN.md` §2.1.3 与 `CODE_DESIGN.md` §2 已明确 DLQ 通过 `getWaiting()`/`getWaitingCount()` 分页读取，所有控制面路由对 `queueName`/`dlqQueueName`/`jobName` 强制 Zod 白名单校验。
  - **P1-4（已解决）**：用户已于 2026-12-06 明确批准仅在 `packages/redis` 新增 `bullmq`（^5.x）依赖，`TECH_DESIGN.md` D5 已登记确认状态。
  - **P2-1 & P2-2（已一并纳入）**：995 的 3 个守护任务已补齐系统级非阻塞锁规划（9 项守护任务全统一），`QueueOverviewDto.workerCount` 已明确支持 `number | null` 托管 Redis 降级。
