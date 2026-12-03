# 993 代码评审报告（Code Review）

> Feature：993 | 有效需求来源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 代码基线：`main @ b931c62` + 当前工作区变更（评审日期：2026-12-03）

[返回需求简报](../BRIEF.md)

---

## 1. 总体结论

**复评通过 · 建议合并（2026-12-03）**：初评全部 **3 项 P1 阻断项与 P2 `server.ts` 定时扫表均已修复并经真实 PG17（`lingshu_app` 强制 RLS）+ Redis 7 全量复验通过**，无剩余合并阻塞项。

### 复评核验记录（2026-12-03）

| 原发现项 | 复核状态 | 修复与运行证据 |
|---|---|---|
| **P1-1**：升级为「多单据归档 + 同租户同时仅 1 条生效/审批中单据」与租户级认证历史 | **已关闭** | `0008` 移除无条件 `UNIQUE(tenant_id)`，改为 `uq_kyb_verifications_active_tenant WHERE status IN ('APPROVED', 'MANUAL_REVIEW_PENDING')`；`tenants` 新增 `kyb_remaining_free_attempts`；`attempts.kyb_id` 改为可空（首次 `503` 记 `NULL` 彻底消除孤儿 ID）；管理端详情返回 `tenantVerifications`（完整多单据归档）+ `attempts`（完整 1:N 历史），真机复验通过 |
| **P1-2**：`presignUpload` 并发相同 `idempotencyKey` 捕获 `23505` 幂等回查 | **已关闭** | `apps/api/src/modules/file/file.service.ts` 捕获 `uq_storage_files_tenant_idem`（`23505`）回查并校验参数一致性；真机 2 并发同键 `presign` 均返回 `200` 且 `fileId` 相同 |
| **P1-3**：补齐 NFR-01 / AC-04 / AC-05 / AC-08 并发与负向真机测试 | **已关闭** | `kyb.pg-redis.integration.test.ts` 已补齐并全部跑绿：同租户 5 并发 `submit`、双租户同 `creditCode` 并发竞争（`[200, 409 KYB_CREDIT_CODE_OCCUPIED]`）、第 3 次 `403 KYB_ATTEMPTS_EXCEEDED`、管理端先 `REJECT` 后 `APPROVE`、30 天内二次解除 `429 KYB_SELF_REVOKE_RATE_LIMITED`、非 `tenant_owner` `403 AUTH_FORBIDDEN` |
| **P2-1**：`server.ts` 挂载 `STORAGE_ORPHAN_SWEEP_INTERVAL_MS` 定时清理任务 | **已关闭** | `apps/api/src/server.ts` 已参照 `ORDER_TIMEOUT_SWEEP_INTERVAL_MS` 挂载定时器并在优雅停机时 `clearInterval` |

- **复评门禁实测**：`pnpm build`（8/8）、`pnpm typecheck`（13/13）、`@lingshu/api` 真机测试 **10/10 文件 52/52 用例全绿**、`pnpm check:constraints`（SQL: 8, TS: 214, UI: 63）全绿。

---

## 初评归档（2026-12-03）

---

## 2. 范围与证据

- **比较对象**：`HEAD = b931c62` + 当前工作区修改（33 个已跟踪文件修改、16 个新增源码/迁移/测试目录与文件）。
- **已执行门禁证据**：
  - `pnpm db:migrate`：真实 PG17 执行 `0008_storage_files_and_kyb.sql` 成功；
  - `pnpm build` & `pnpm typecheck`：8/8 包编译与 13/13 类型检查全绿；
  - `pnpm test`（直连真实 PG `lingshu_app` 非超管强制 RLS + Redis 7）：`@lingshu/shared` 9/9 通过，`@lingshu/api` 10 个测试文件 51/51 通过；
  - `pnpm check:constraints`：L3 工程约束门禁全绿（SQL: 8, TS: 214, UI: 63）。
- **AC 覆盖核对**：
  - `AC-01`（通用对象存储直传与 RLS 隔离）、`AC-02`（孤儿/已删自愈清理）、`AC-03`（付费门槛/0 元单/欠费只读前置引导）、`AC-06`（管理端撤销与 `requireKyb` 正交门禁）、`AC-07`（生产 Fail-Fast 与非超管 RLS）：**已充分覆盖并实测通过**；
  - `AC-04` / `NFR-01`（5 并发提交 & 不同租户同 `creditCode` 并发一照多开竞争 & 第 3 次 `KYB_ATTEMPTS_EXCEEDED`）、`AC-05`（管理端先 `REJECT` 后重提再 `APPROVE`）、`AC-08`（30 天内二次自助解除 `429` & 非 `tenant_owner` 角色 `403` RBAC）：**实现逻辑已写但集成测试未覆盖**（见 P1-3）。

---

## 3. 关键发现

| 优先级 | 位置 | 问题与触发机制 | 影响 | 归因 / 证据状态 | 是否阻断合并 | 最小修复与复验方式 |
|---|---|---|---|---|---|---|
| **P1** | [kyb.service.ts#L420](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/kyb/kyb.service.ts#L420)、[L466](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/kyb/kyb.service.ts#L466) | **新租户首次自动核验触发上游 `503` 时写入了孤儿 `kyb_id` 尝试流水**：`precheck.existing` 为 `null` 时，L420 临时生成 `IdFactory.kyb()` 仅写入 `kyb_verification_attempts` 而未建档案；下次重试成功时 L466 又生成了新 `kybId`，导致首次 `PROVIDER_ERROR` 流水与档案脱节，管理端详情按 `kyb_id` 查不到首次故障记录 | 管理端审计时间线缺失首次上游故障记录，违反 1:N 完整留痕预期 | 本次新增 / **已证实缺陷** | **阻断** | 方案二选一（推荐 ①）：① `listAttemptsByKybId` 改为按 `tenant_id` 查该租户全部尝试流水（因单租户唯一档案，`tenant_id` 与档案严格 1:1）；或在 `recordProviderError` 时先查该租户已有 `attempts` 的 `kybId` 复用。补测验证首次 `503` 后管理端详情可见该条 `ERROR` 流水 |
| **P1** | [file.service.ts#L105-L166](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/file/file.service.ts#L105-L166) | **`presignUpload` 并发相同 `idempotencyKey` 时未捕获 PG `23505` 唯一冲突**：两个并发请求同时查 `findByIdempotencyKey` 为 `null` 后同时 `createPending`，后者命中 `uq_storage_files_tenant_idem` 直接抛 `500` 而非幂等返回原记录 | 前端双击或网络重试并发触发 `presign` 时偶发 `500` | 本次新增 / **已证实缺陷** | **阻断** | 捕获 `23505`（`uq_storage_files_tenant_idem`）后回查 `findByIdempotencyKey` 校验参数一致性并幂等返回（参数不一致报 `409`）；在集成测试中补 2 并发同 `idempotencyKey` 申请 `presign` 断言均返回 `200` 且 `fileId` 相同 |
| **P1** | [kyb.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/kyb/kyb.pg-redis.integration.test.ts) | **关键验收路径测试缺口（NFR-01、AC-04、AC-05、AC-08）**：缺少 ① 同租户 5 并发 `submit`；② 双租户同 `creditCode` 并发通过防一照多开竞争（仅 1 成功、1 返回 `409 KYB_CREDIT_CODE_OCCUPIED`）；③ 第 3 次 `submit` 返回 `403 KYB_ATTEMPTS_EXCEEDED`；④ 管理端先 `REJECT` 后重提 `APPROVE`；⑤ 30 天内二次自助解除 `429 KYB_SELF_REVOKE_RATE_LIMITED`；⑥ 非 `tenant_owner` 调写接口 `403` | 无法以真实运行证据证明 NFR-01 并发防线与 AC-05/AC-08 关键边界达标 | 本次新增 / **已证实缺口** | **阻断** | 在 `kyb.pg-redis.integration.test.ts` 补齐上述 6 项真机 PG17 + Redis 7 断言并跑绿 |
| **P2** | [server.ts#L13-L21](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/server.ts#L13-L21) | **`STORAGE_ORPHAN_SWEEP_INTERVAL_MS` 已在 `env.ts` 定义，但 `server.ts` 尚未挂载定时调度循环** | 生产环境配置该环境变量后不会自动定时触发 `StorageOrphanSweepJob`（仅能手动触发） | 本次新增 / **已证实遗漏** | 非阻断（建议顺手补齐） | 参照 `ORDER_TIMEOUT_SWEEP_INTERVAL_MS` 在 `server.ts` 挂载 `if (env.STORAGE_ORPHAN_SWEEP_INTERVAL_MS > 0 && app.fileCenter)` 定时器并在优雅关闭时 `clearInterval` |
| **P2** | [kyb.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/kyb/kyb.service.ts)（787 行） | **单文件超过 300 行风格建议上限**（[04-code-style-comments.md#L8](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/.agents/rules/04-code-style-comments.md#L8)） | 后续维护人脸/核验/解除逻辑时定位成本偏高 | 本次新增 / **已证实** | 非阻断 | 按职责将 `kyb.service.ts` 拆出子模块（如 `kyb-face.handlers.ts` / `kyb-self-service.handlers.ts`）并保持对外 `createKybService` 导出不变 |

---

## 4. 待验证事项

| 缺口 | 验证动作 | 完成条件 |
|---|---|---|
| NFR-01 同租户 5 并发 & 跨租户并发一照多开 | 在 `kyb.pg-redis.integration.test.ts` 中使用 `Promise.all` 发起真实并发请求 | 5 并发仅 1 次核验生效；双租户同 `creditCode` 并发仅 1 个 `200 APPROVED`、另 1 个 `409 KYB_CREDIT_CODE_OCCUPIED` |
| 真实云厂商生产账号联调（COS / 阿里云四要素 V2 / 腾讯慧眼） | 预发环境填入真实凭证执行一次端到端冒烟（当前仅离线签名向量与协议级 mock 验证） | 预发实测直传 PUT、四要素查询与慧眼扫码回跳闭环通过 |
