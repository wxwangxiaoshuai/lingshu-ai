# 932 代码审查记录（L4 风险）

---

## 第五轮复评（2026-12-22）

### 1. 总体结论

**建议合并（0 P0 / 0 P1，全部真机测试已通过）**。

- **风险分级与评审分工（L4，3 位独立只读评审者 + 主审交叉复核）**：
  - 独立评审者 A（`turn-poller` 鉴权收口、`async-job-engine` 延迟生图参考图解析、异常恢复与单测/集成测试）：`code-review` subagent（`d95f53a2`）——**域内通过（0 P0 / 0 P1）**。首轮复核确认 P0-1 核心状态机与 P1-3 闭合，同时检出 1 项本轮新增 P1（`turn-poller.ts` `liveUser` 查询位于 `try` 块外，PG 瞬断将触发 `unhandledRejection`）与 1 项 P2（鉴权早退事件传悬空 `runId`）；已当场修复并经其二次复核确认完全闭合。
  - 独立评审者 B（GEO 双向素材闭环后端、`agent-worker`/`job-worker` 装配、多租户隔离与 PostgreSQL 事务锁序）：`code-review` subagent（`5875fd7f`）——**域内通过（0 P0 / 0 P1）**。确认 P1-1、P1-2、P1-4 全部闭合，多租户隔离、跨域只调公开 Service 边界及顶级咨询锁序防 AB-BA 死锁均成立。
  - 独立评审者 C（前端 UI 稳定性、测试可信度与交付洁净度）：`code-review` subagent（`7768e7d0`）——**域内通过（0 P0 / 0 P1）**。主审已核对 `git status` 确认本轮未触及 `packages/ui`、`apps/web-*`、`apps/desktop-agent` 且无临时调试文件，第四轮双 UI 门禁通过结论持续有效；B/C 共同指出的 P1-4 并发死锁测试夹具瑕疵已当场加固并真机复验通过。
- **第四轮 5 项发现（P0-1、P1-1 ~ P1-4）复核**：**全部 5 项均已完全关闭 ✅**。
- **环境补验闭环**：本机已安装 `ffmpeg 9.1` / `ffprobe 9.1` 并补跑完成 `media-probe.integration.test.ts`（2/2 通过）与 `library.pg-redis.integration.test.ts`（1/1 通过），原「合并前置条件」已全部清零。

---

### 2. 范围、基线与验证证据

- **比较基线**：Git `HEAD` `998605a8a40e1061769c583fcd97805dbdb67e0d`，暂存区为空；`apps/` 与 `packages/` 工作区变动及未跟踪条目共 129 项，`git status -s -- apps packages | sort` SHA256 为 `f10105733cd2a7024b25bb9b369f0f7ed23dcd0fa9948b53bc585d4327a83698`（较第四轮仅新增后端修复与对应回归测试，未触及前端/UI 目录）。
- **有效需求与设计**：[BRIEF.md](../BRIEF.md)、[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[TEST_REPORT.md](../test/TEST_REPORT.md)。
- **已执行检查**：
  1. 5 个受影响包 `tsc -p tsconfig.json` 全量构建通过（`@lingshu/core-domains`、`@lingshu/model-runtime`、`@lingshu/agent-worker`、`@lingshu/job-worker`、`@lingshu/api`，同时顺手修复 `apps/api/src/app.ts:1606` `getSnapshot` 传参类型错误）。
  2. `GOVERNANCE_BASE_SHA=$(git rev-parse HEAD) pnpm check:constraints`：退出码 `0`（SQL 57 / TS 1633 / UI 657，30/30 规则测试通过，UI 规范校验通过）。
  3. 本地真机 PG + Redis 与定向测试（显式注入 `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL` 同上、`TEST_REDIS_URL=redis://localhost:6379/0`）：
     - `@lingshu/model-runtime`：21 个测试文件（114 用例，含新增 `src/core/async-job-engine.test.ts` 2/2）全通过；
     - `@lingshu/agent-worker`：`src/system-packs/geo-approvals.test.ts` 1/1 通过、`src/worker-app.pg-redis.integration.test.ts` 6/6 全通过（含新增 P0-1 不存在用户 Turn 立即收口 `FAILED (AUTH_FORBIDDEN)` + `activeTurnId === null` 真机用例，夹具 `users` 行已在 `afterAll` 清理）；
     - `@lingshu/api`：`src/modules/assets/review-fixes.pg-redis.integration.test.ts` 1/1 通过（含新增 P1-2 `createAssetWorker` -> `settlement.publish` 异步理解变 `BLOCKED` 同事务下线线上 GEO 名片并清公开缓存、P1-4 5 轮已绑定名片并发 `publishAnchorPage` + `manage.edit(BLOCKED)` 零 `40P01` 死锁与终态不变量校验）；
     - `@lingshu/db`：`src/repositories/assets/quota.integration.test.ts` 1/1 通过；
     - `@lingshu/core-domains`：`src/assets/media-probe.integration.test.ts` 2/2 通过（`ffmpeg 9.1` / `ffprobe 9.1` 真机静帧/音频/短视频封面/超时长拦截/12 采样帧与单声道 WAV 音轨提取）；
     - `@lingshu/api`：`src/modules/assets/library.pg-redis.integration.test.ts` 1/1 通过（2663ms，真实解码、万条向量检索 P95 52.6ms、配额/回收站/调店隔离与 BullMQ 投递）。
- **检查限制**：真实外部付费模型供应商与真实云端 COS 未覆盖（沿用本地可控适配器）。

---

### 3. 第四轮 5 项发现复核状态（全部关闭）

| 第四轮发现 | 第五轮状态 | 复核代码与测试证据 |
|---|---|---|
| **P0-1**：`turn-poller.ts` 鉴权拦截在 `slotAcquired` 获取前抛错被吞致卡死 `RUNNING` | **已关闭** ✅ | `apps/agent-worker/src/turn-poller.ts:244-309` 已将 `liveUser` 查询收入 `try` 块（防 PG 瞬断 `unhandledRejection`），命中拦截后凭 `fencingToken` 同事务 `transitionStatusFenced(..., 'FAILED', 'AUTH_FORBIDDEN')`、清空 `activeTurn`、回写 `proactiveRoutineRun` 并以 `runId = null` 写 `appendTurnStateInTx` 后 `notifyCommitted` 返回；`worker-app.pg-redis.integration.test.ts:614-660` 真机通过。 |
| **P1-1（阻断）**：`agent-worker` 装配 `geoAnchorService` 遗漏 `assetPort` | **已关闭** ✅ | `apps/agent-worker/src/worker-app.ts:603-627` 已装配 `assetDistribution` 并注入与 `apps/api/src/app.ts:1602-1620` 一致的 `assetPort`（含 `syncReferencesInTx`）；`apps/api/src/app.ts:1606` 同步修正 `getSnapshot` 对象传参；`geo-approvals.test.ts` 1/1 通过。 |
| **P1-2（阻断）**：`settlement.ts` 异步理解变 `BLOCKED` 漏联动下线 GEO 名片与清缓存 | **已关闭** ✅ | `packages/core-domains/src/assets/settlement.ts:63-90` 与 `worker.ts:27` 已接入 `onGeoAnchorsBlocked`，同事务下线命中 `GEO_ANCHOR_COVER`/`GEO_ANCHOR_QR` 的线上名片、事务提交后清公开缓存；`apps/job-worker/src/worker-app.ts:524-559` 通过公开 Service `createGeoAnchorService` 注入钩子；`review-fixes.pg-redis.integration.test.ts:638-778` 真机全链路通过。 |
| **P1-3（回归）**：延迟生图 Worker 误读 `signedUrl` 致外部 `imageUrl` 100% 失败 | **已关闭** ✅ | `packages/model-runtime/src/core/async-job-engine.ts:1124-1160` 抽出 `resolveDeferredImageRefs`，兼容 `ref.imageUrl ?? ref.signedUrl` 与 `cosFileId` 实时现签；`async-job-engine.test.ts` 2/2 通过。 |
| **P1-4（重要）**：`publishAnchorPage` 与 `manage.edit` 跨表锁序反转触发 `40P01` 死锁 | **已关闭** ✅ | `packages/core-domains/src/geo/services/geo-anchor.service.ts:211-215` 与 `settlement.ts:66` 在锁表前均先获取可重入租户咨询锁 `lockAssetQuota(tx, ctx.tenantId)`，与 `manage.ts:126` 统一顶级锁序；`review-fixes.pg-redis.integration.test.ts:780-835` 5 轮真机并发压测零 `40P01` 且终态不变量全通过。 |

---

### 4. 第五轮剩余非阻断建议（P2，不阻断合并）

1. **`packages/core-domains/src/assets/settlement.ts:90`**：事务已提交后的 `postCommitTasks`（清公开缓存）建议做 best-effort 捕获并打结构化 `warn` 日志，避免 Redis 瞬时抖动触发多余的「素材任务待核账」告警。
2. **`apps/agent-worker/src/turn-poller.ts:279-299`**：鉴权早退路径后续可统一收敛至 `deps.settlementHooks`（覆盖 Handoff / 子委派场景的早退终态）。
3. **`packages/model-runtime/src/core/async-job-engine.ts:797,1175-1211`**：延迟生图在 `claimDeferred` 前（未派发上游、`vendorTaskId === null`）的本地拦截失败，后续可显式传 `forceCancel = true` 以兼容 `freeOnFailure: false` 计量配置。
4. **测试深度后续补强**：`geo-approvals.test.ts` 可补真实 `createGeoAnchorService` + `assetPort` 装配集成断言；`worker-app.pg-redis.integration.test.ts` 可补 `status = 'DISABLED'` 与降权分支；`async-job-engine.test.ts` 可补 `processAsyncPollTick` 编排层用例。
5. **延续第四轮非阻断 P2**：`distribution.ts:163` 幂等键改 sha256、`worker.ts`/`compensation.ts`/`media-probe.ts` 既有非阻断 P2 及第四轮 `web-design-guidelines` P2 清单可按优先级迭代处理。

---

### 5. 合并前置条件（待验证事项）

- **已全部清零 ✅**：`ffmpeg 9.1` / `ffprobe 9.1` 依赖的 `media-probe.integration.test.ts`（2/2）与 `library.pg-redis.integration.test.ts`（1/1）已真机全绿；已新增多目标生产 [docker/Dockerfile](../../../docker/Dockerfile)（`api` 与 `job-worker` 镜像内置 `ffmpeg`/`ffprobe`）与 [.dockerignore](../../../.dockerignore)。可直接进入 Feature 932 结项流程。

---

## 第四轮复评（2026-12-22，存档）

### 1. 总体结论

**修改后重新审查**（不建议合并）。

- **风险分级与评审分工（L4，3 位独立只读评审者 + 主审交叉复核）**：
  - 独立评审者 A（计费与多模态理解管线、异步状态机、延迟任务执行、异常恢复与并发唤醒）：`code-review` subagent（`27ceaf8e`）——检出 1 项 P0（`turn-poller` 鉴权抛错在 `slotAcquired` 前被静默吞掉致卡死 `RUNNING`）、1 项 P1 回归（延迟生图 `imageUrl` 字段名错配）、1 项新增 P2（`freeOnFailure: false` 预检失败未强制释放 Hold）；核心素材理解与计费管线无回归。
  - 独立评审者 B（多租户隔离、文件安全边界与场景白名单、配额防穿仓与 GEO 品牌名片双向素材闭环后端）：`code-review` subagent（`8a0d5d61`）——确认 P0-2 白名单、P0-3、P1-6 全部闭合，检出 2 项 P0-4 残余阻断 P1（`agent-worker` 漏注 `assetPort`、`settlement.ts` 异步理解变 `BLOCKED` 漏联动下线名片）、1 项重要 P1（`publishAnchorPage` 与 `manage.edit` AB-BA 死锁）、2 项 P2。
  - 独立评审者 C（前端 UI、GEO 品牌名片前端闭环、A2UI 契约、双 UI 门禁、测试可信度与交付洁净度）：`code-review` subagent（`1cdf4414`）——**域内通过**（0 P0 / 0 P1，P0-1、P1-2、P1-3、P1-4、P1-5 全部闭合，附 P2 建议与 `web-design-guidelines` 清单）。
  - 主审交叉核验与裁决：逐行复核全部 P0/P1 真实源码（`turn-poller.ts:246,262-269,599-600`、`async-job-engine.ts:1150-1196`、`media.ts:67-79`、`types.ts:710-713`、`agent-worker/src/worker-app.ts:602-608`、`settlement.ts:62-73`、`job-worker/src/worker-app.ts:518-522`、`geo.repository.ts:233-257`），全部确认成立；执行 `pnpm check:constraints` 与多包真机 PG + Redis 集成及前端测试。
- **第三轮 10 项发现复核（P0-1~P0-4、P1-1~P1-6）**：
  - **已完全关闭（7 项）**：**P0-1、P0-3、P1-2、P1-3、P1-4、P1-5、P1-6**；
  - **部分关闭 / 仍余阻断或回归（3 项）**：**P0-2**（白名单与先验权现签已修，但新增 `imageUrl` 字段名错配回归 P1-3 与 `freeOnFailure: false` P2）、**P0-4**（API 与编辑复检路径已修，但遗漏 `agent-worker` 入口 P1-1、`settlement.ts` 异步理解反向联动 P1-2，且引入跨表 AB-BA 死锁 P1-4）、**P1-1**（已加 Fail-Closed 校验，但因位于 `slotAcquired` 前导致异常被 `catch` 静默吞掉卡死 `RUNNING`，升级为 P0-1）。
- **本轮最终阻断项**：共 **1 项 P0 + 2 项阻断 P1**（另 2 项重要/回归 P1 建议同修），须全部消除并补齐对应真机/单元测试后再次复评。

---

### 2. 范围、基线与验证证据

- **比较基线**：Git `HEAD` `998605a8a40e1061769c583fcd97805dbdb67e0d`，暂存区为空；`apps/` 与 `packages/` 工作区变动及未跟踪条目共 126 项，`git status -s -- apps packages | sort` SHA256 为 `3a1c307dbca219d109360a2c6e9361fb68a5ea519301d81df5d470608f385599`。
- **有效需求与设计**：[BRIEF.md](../BRIEF.md)、[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[TEST_REPORT.md](../test/TEST_REPORT.md)。
- **已执行检查**：
  1. `GOVERNANCE_BASE_SHA=$(git rev-parse HEAD) pnpm check:constraints`：退出码 `0`（SQL 57 / TS 1631 / UI 657，30/30 规则测试通过，UI 规范校验通过）；启发式提示 17 条（第三轮 `geo-anchor.service.ts:283,294` 提示已消除）。
  2. 本地真机 PG + Redis 与定向测试（显式导出 `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL` 同上、`TEST_REDIS_URL=redis://localhost:6379/0`）：
     - `@lingshu/shared`：29 个测试文件（137 用例）全通过；
     - `@lingshu/billing`：12 个测试文件（62 用例，含 `credit-gate.pg-redis.integration.test.ts`）全通过；
     - `@lingshu/db`：`src/repositories/assets/quota.integration.test.ts` 1/1 通过（已加载 `0055`/`0056`）；
     - `@lingshu/model-runtime`：20 个测试文件全通过；
     - `@lingshu/ui`：`src/ai/a2ui-renderer.test.tsx` 10/10 通过（含 `asset_picker_card`、`asset_understand_card`、`LibraryPreview` 合规高亮）；
     - `@lingshu/web-merchant`：`merchant-nav.test.ts` 4/4 通过、`GeoAnchor.test.tsx` 2/2 通过、`App.test.tsx` 16/16 通过（合计 3/3 文件 22/22 用例全通过）；
     - `@lingshu/api`：`review-fixes.pg-redis.integration.test.ts` **1/1 通过**；`library.pg-redis.integration.test.ts` 失败 1/1（`503 FILE_UPLOAD_VERIFY_FAILED: 媒体解码服务不可用`，环境缺 `ffmpeg`/`ffprobe`）；
     - `@lingshu/core-domains`：14/15 测试文件通过（49/51 用例），唯一失败为 `media-probe.integration.test.ts` 2/2（`spawn ffmpeg ENOENT`）。
- **检查限制**：本机当前 shell PATH 仍缺少 `ffmpeg`/`ffprobe`，未能在当前环境复跑依赖真实音视频解码与 60s WAV 切片的真机用例；真实模型供应商与真实云端 COS 未覆盖。

---

### 3. 第三轮 10 项发现复核状态

| 第三轮发现 | 第四轮状态 | 复核代码与测试证据 |
|---|---|---|
| **P0-1**：`GeoAnchor.tsx` `/assets/presign` 漏传 `understand` | **已关闭** ✅ | `GeoAnchor.tsx:46-49` 已补 `understand: false`；`GeoAnchor.test.tsx:79-130` 2/2 通过。 |
| **P0-2**：延迟生图 Worker 复验与 `model-file-resolver` 白名单 | **部分关闭**（余 P1-3、P2-1） | `model-file-resolver.adapter.ts:12-16,38-55` 默认绑定推理白名单（`review-fixes:367-373` 通过）；`async-job-engine.ts:1134-1196` 已在 `claimDeferred` 前回查 `users` 并现签，失败收口 `FAILED`；**但 `:1153-1154,1173-1176` 误用 `signedUrl` 替代 `imageUrl` 致外部图生图回归（P1-3）**。 |
| **P0-3**：`read_attachment` `agent/tool_spill` 缺主体归属 | **已关闭** ✅ | `file.service.ts:714-718` 持久化 `originStoreId`；`file-query.port.ts:17-20` 纳入 `tool_spill` 主体归属校验；`review-fixes:375-397` 真机通过。 |
| **P0-4**：GEO 双向闭环允许 `BLOCKED`/跨事务半状态/缺反向保护 | **部分关闭**（余 P1-1、P1-2、P1-4） | `apps/api/src/app.ts:1609-1620,1281-1294`、`geo-anchor.service.ts:269-315,325-339`、`distribution.ts:99-102,137-168`、`manage.ts:131-154` 已完成 API 发布同事务校验与编辑复检联动；**但遗漏 `agent-worker` 入口（P1-1）、`settlement.ts` 异步理解变 `BLOCKED` 联动（P1-2），且引入跨表 AB-BA 死锁（P1-4）**。 |
| **P1-1**：`turn-poller.ts` `liveUser === null` Fail-Open | **未闭合（升级 P0-1）** ❌ | `turn-poller.ts:263-265` 已补 Fail-Closed 与 `workspace.chat` 校验，**但抛错发生在 `:269` `slotAcquired` 获取前，被 `:600` `if (!slotAcquired ...) return;` 静默吞掉，Turn 卡死 `RUNNING` 至租约超时循环毒丸**。 |
| **P1-2**：GEO 选图未按 `storeId` 过滤、`UNCHECKED` 错色、`BLOCKED` 未禁 | **已关闭** ✅ | `GeoAnchor.tsx:66-68,79,83-84,112` 全部修齐；`GeoAnchor.test.tsx:49-77` 通过。 |
| **P1-3**：`GrowthGeoPage`/`GeoAnchor` 未接入 `useMerchantReadOnly()` | **已关闭** ✅ | `GrowthGeoPage.tsx:6,24-25` 已叠加 `!readOnly` 门控 `edit`/`publish`（`:47` 保留门店入口见 P2-4）。 |
| **P1-4**：详情弹窗缺合规违规片段高亮与替换建议 | **已关闭** ✅ | `shared/assets.ts:81-96`、`core-domains/assets/index.ts:55-94`、`app.ts:1279-1280`、`media-library.tsx:15-23,109-132` 全链路落地；`review-fixes:399-403` 与 `a2ui-renderer.test.tsx:366-411` 双端通过。 |
| **P1-5**：测试回归失败与覆盖缺口 | **已关闭** ✅ | `merchant-nav.test.ts` 4/4 通过；`asset-test-setup.ts` 与 `quota.integration.test.ts` 已补载 `0055`/`0056`；新增 `GeoAnchor.test.tsx`、`a2ui-renderer.test.tsx`（3 项）与 `review-fixes` 多项反例真机全通过。 |
| **P1-6**：`input-materializer` 白名单/批量查与 `geo-anchor` 批量引用 | **已关闭** ✅ | `input-materializer.ts` 8 处均透传 `CHAT_ATTACHMENT_SCENES` 且 `:355` 优先走 `getConfirmedFilesBatch`；`geo-anchor.service.ts:269-313` + `db/assets/distribution.ts:33-69` 合并单次批量同步并明确降级保留引用策略。 |

---

### 4. 第四轮关键发现（按 P0 / P1 / P2 排序）

#### P0（阻断合并）

1. **[P0-1] `turn-poller.ts` 鉴权拦截在 `slotAcquired` 获取前抛错，被 `catch` 块静默吞掉，导致 Turn 卡死 `RUNNING` 阻塞线程并触发毒丸循环**
   - **位置**：`apps/agent-worker/src/turn-poller.ts:246,262-269,599-600`
   - **触发条件**：排队 Turn 被 `claimNextRunnableTurnPlatform` 认领为 `RUNNING` 后，发起人被删除（`liveUser === null`）、停用（`status !== 'ACTIVE'`）或降权失去 `workspace.chat` 权限。
   - **机制与影响**：`:263-264` 抛 `AppError.forbidden` 时 `:269` `acquireConcurrencySlot` 尚未执行，`slotAcquired` 为 `null`；异常进入 `:599` 后被 `:600` `if (!slotAcquired || ...) return;` 直接吞掉。已认领为 `RUNNING` 的 Turn 不流转 `FAILED`、不清空 `activeTurn`、不回写 `proactiveRoutineRun`，阻塞整个 Thread 直到租约过期重领并反复循环直至 `POISON_FAILED (TURN_MAX_RETRIES_EXCEEDED)`。
   - **归因 / 证据 / 阻断**：第三轮 P1-1 修复未闭合且放大 / 主审与评审者 A 静态代码双确认 / **阻断**。
   - **最小修复与复验**：`:263` 命中鉴权失败时，不抛给 `:600`，直接凭 `fencingToken` 在 `withTenantTransaction` 中执行 `transitionStatusFenced(..., targetStatus: 'FAILED', errorCode: 'AUTH_FORBIDDEN')`、`updateActiveTurn(..., null)`（含 `proactiveRoutineRun` 失败回写）与 `appendTurnStateInTx`，`notifyCommitted` 后直接 `return`。补单测/集成测试验证立即收口 `FAILED (AUTH_FORBIDDEN)`。

---

#### P1（重要）

2. **[P1-1，阻断] `apps/agent-worker` 装配 `geoAnchorService` 遗漏 `assetPort`，经 AI 总管家 `geo_publish_anchor` 发布名片完全绕过 P0-4 素材校验与引用登记**
   - **位置**：`apps/agent-worker/src/worker-app.ts:602-608`、`apps/agent-worker/src/system-packs/geo-approvals.ts:31-45`、`packages/core-domains/src/geo/services/geo-anchor.service.ts:269`
   - **触发条件**：商家名片草稿绑定了 `BLOCKED` 违规素材、跨门店素材或合法素材后，经 AI 总管家调用 `geo_publish_anchor` 审批上线。
   - **机制与影响**：`worker-app.ts:602-608` 未传 `assetPort`，`geo-anchor.service.ts:269` 静默跳过校验与引用登记，导致 `BLOCKED`/跨门店素材可直接上线，且合法素材失去 `GEO_ANCHOR_*` 防误删与反向保护。
   - **归因 / 证据 / 阻断**：第三轮 P0-4 装配遗漏 / 主审与评审者 B 静态代码双确认 / **阻断**。
   - **最小修复与复验**：在 `apps/agent-worker/src/worker-app.ts:602-608` 装配 `assetDistribution` 并注入与 `apps/api/src/app.ts:1610-1620` 一致的 `assetPort`（含 `syncReferencesInTx`）；补回归测试。

3. **[P1-2，阻断] 素材异步 AI 理解（`settlement.ts`）合规体检变 `BLOCKED` 时，未联动下线引用该素材的线上 GEO 品牌名片并失效公开缓存**
   - **位置**：`packages/core-domains/src/assets/settlement.ts:62-73`（`:68`）、`apps/job-worker/src/worker-app.ts:518-522`
   - **触发条件**：商家在 GEO 名片页本地上传同步入库（`understand: false`，`UNCHECKED`）并发布名片上线；随后在素材库对该素材触发 AI 理解，OCR/视觉识别命中极限词/违规内容后 `review.light === 'BLOCKED'`。
   - **机制与影响**：`settlement.ts:68` 仅调 `detachAsset` 摘除品牌锚点，未调用 `onGeoAnchorsBlocked` 下线命中 `GEO_ANCHOR_*` 的线上名片与失效公开缓存，主路径下违规素材继续公网展示。
   - **归因 / 证据 / 阻断**：第三轮 P0-4 反向保护漏口 / 主审与评审者 B 静态代码双确认 / **阻断**。
   - **最小修复与复验**：`settlement.ts` 增加 `onGeoAnchorsBlocked?: OnGeoAnchorsBlockedHook`，在 `:68` 事务内下线受影响名片、提交后清缓存；`apps/job-worker/src/worker-app.ts:518-522` 注入对应钩子；补真机集成测试。

4. **[P1-3，回归，建议同修] 延迟生图 Worker 读取外部直链字段名错误（`signedUrl` vs `imageUrl`），导致 `image_openai` 传入外部 `imageUrl` 参考图/遮罩图 100% 失败**
   - **位置**：`packages/model-runtime/src/core/async-job-engine.ts:1153-1154,1165-1177`（对照 `packages/model-runtime/src/types.ts:710-713`、`packages/model-runtime/src/capabilities/media.ts:71-72`）
   - **触发条件**：`submitImageJob` 命中 `image_openai` 延迟协议，且 `referenceImages` 或 `maskImage` 传入 `MediaImageRef.imageUrl`。
   - **机制与影响**：`media.ts:71-72` 原样持久化 `{ cosFileId?, imageUrl? }`，`async-job-engine.ts:1173` 却仅读 `ref.signedUrl` 并在缺失时抛 422 校验错，导致外部直链图生图/局部重绘 100% 失败。
   - **归因 / 证据 / 阻断**：本轮修复第三轮 P0-2 新增回归 / 主审与评审者 A 静态代码双确认 / **建议同修**。
   - **最小修复与复验**：兼容 `ref.imageUrl ?? ref.signedUrl` 并补单测覆盖 `{ imageUrl }` 与 `{ cosFileId }` 双路径。

5. **[P1-4，重要，建议同修] `publishAnchorPage` 与 `manage.edit` 跨表锁顺序反转，并发执行触发 PostgreSQL AB-BA 死锁（`40P01`）**
   - **位置**：`packages/core-domains/src/geo/services/geo-anchor.service.ts:210-315`、`packages/core-domains/src/assets/distribution.ts:148-150`、`packages/core-domains/src/assets/manage.ts:125-147`、`packages/db/src/repositories/geo.repository.ts:240-251`
   - **触发条件**：同租户并发执行「发布 GEO 名片」与「编辑素材触发复检变 `BLOCKED`（或修复 P1-2 后与 `settlement.publish` 并发）」。
   - **机制与影响**：`publishAnchorPage` 先锁 `geo_anchor_pages` 再通过 `syncAssetReferencesInTx` 锁 `pg_advisory_xact_lock('assets:'+tenantId)`/`media_assets`；`manage.edit` 先锁 `pg_advisory_xact_lock('assets:'+tenantId)`/`media_assets` 再 `UPDATE geo_anchor_pages`，形成严格 AB-BA 锁序反转。
   - **归因 / 证据 / 阻断**：本轮 P0-4 合并单事务新增 / 主审与评审者 B 静态代码双确认 / **重要（建议同修）**。
   - **最小修复与复验**：在 `publishAnchorPage`（存在 `deps.assetPort` 时）于锁 `geo_tenant_states`/`geo_anchor_pages` **之前**先获取可重入咨询锁 `lockAssetQuota(tx, ctx.tenantId)`（或与 `settlement.publish` 统一先持租户资产咨询锁），统一全局顶级锁序。

---

#### P2（建议改进，非阻断）

- **[P2-1]** `packages/model-runtime/src/core/async-job-engine.ts:788-798,1137-1143,1188-1194`：延迟生图在 `claimDeferred` 前预检失败返回 `FAILED` 时未强制 `forceCancel: true`，遇 `freeOnFailure: false` 计量规则将滞留 Hold 至过期；建议对未派发上游（`vendorTaskId === null`）的预检失败强制 `forceCancel: true`。
- **[P2-2]** `packages/core-domains/src/assets/distribution.ts:163`：`syncAssetReferencesInTx` 拼接幂等键后 `.slice(0, 120)` 在同时变更封面与企微码时会截断后半段键，建议改用 `sha256` 64 字符摘要。
- **[P2-3]** `packages/core-domains/src/assets/worker.ts:39,185-210`、`compensation.ts:45-53`、`media-probe.ts:15-16,128`、`geo-syndicate-933.methods.ts:112-114`：既有非阻断 P2 延续（`user === null` 前置判空、并发满/429 不设 `releasedSlot = true`、`refundId` 回查、WAV `data` chunk 扫描、`validateMediaFilesWhitelist` 透传 `allowedScenes`）。
- **[P2-4]** `apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:47`（降级保留门店按钮叠加 `!readOnly`）、`packages/ui/src/ai/a2ui-business-cards.tsx:615,623`（parse fallback 用 `LiquidSurfaceFrame`/`Text`）、`packages/ui/src/media-library.tsx:103`（`BLOCKED` 外层容器区分危险浅底）、`merchant-nav.test.ts:13`（同步路由数量描述文案）。

---

### 5. 双 UI 门禁审查摘要（含 `web-design-guidelines` 离线 `file:line`）

- **`lingshu-ui-ux`**：**全部通过 ✅**（零紫色 ✅、零原生控件 ✅、零 `Drawer` ✅、三层 Token 与 `@layer components` ✅、画廊登记 ✅、A2UI 五类动作契约 ✅、`GeoAnchor.tsx:170,171` 主 CTA 与 `:184` 去裸 `JSON.stringify` ✅、`LibraryPreview` 合规高亮与替换建议 ✅）。
- **`web-design-guidelines`（离线 `command.md` 逐行审计，无 P0/P1 阻断，以下为最新 P2 `file:line`）**：
  - `GeoAnchor.tsx` 已修复 `:158,:163,:165` `tabular-nums` 与 `:166` `↗` `aria-hidden="true"` ✅；剩余 `:130` URL 输入缺 `type="url"`/`autoComplete="off"`、`:175` slug 缺 `spellCheck={false}`、`:178` FAQ 用数组索引作 `key`。
  - `GrowthGeoPage.tsx:47` 缺显式 `Intl.DateTimeFormat` locale、`:67` KPI 缺 `tabular-nums`。
  - `media-library.tsx:88-89`、`asset-picker-card.tsx:10`、`AssetsPage.tsx:168-170`、`AssetUpload.tsx:125`、`AssetAnchors.tsx:43,100`、`AssetBatchBar.tsx:38,43`、`AssetEstimate.tsx:53`、`AssetUnderstand.tsx:45`：数字缺 `tabular-nums`。
  - `media-generation-card.tsx:366-372,389`：`<video>`/`<audio>` 缺 `aria-label`。
  - `AssetsPage.tsx:172`、`AssetEstimate.tsx:64`：页面跳转用 `<Button onClick={navigate}>`；`AssetsPage.tsx:186`、`AssetUpload.tsx:138`、`AssetEstimate.tsx:57,64`：装饰符号缺 `aria-hidden="true"`。
  - `AssetUpload.tsx:145,148`：`<label>` 包裹 Radix `SelectInput`；`AssetAnchors.tsx:110-111`：长标题缺 `truncate`/`min-w-0`；`AssetActions.tsx:47,49,86,97`（`<img>` 缺宽高、索引 `key`、下载用 `window.location.assign`、缺可见 `<label>`）；`AssetBatchBar.tsx:47`：索引 `key`。

---

### 6. 待验证事项（合并前置条件）

1. 修复本轮 **P0-1**、阻断 **P1-1 / P1-2**（建议同修 **P1-3 / P1-4**）。
2. 补充并运行回归测试：① `turn-poller` 停用/删除/降权用户 Turn 立即收口 `FAILED (AUTH_FORBIDDEN)` 不卡 `RUNNING`；② `agent-worker` `geo_publish_anchor` 拦截 `BLOCKED`/跨门店素材并登记 `GEO_ANCHOR_*` 引用；③ `settlement.ts` 异步理解变 `BLOCKED` 自动下线已上线 GEO 名片并清公开缓存；④ 延迟生图外部 `imageUrl` 解析通过与并发 `publishAnchorPage` + `manage.edit(BLOCKED)` 无死锁。
3. 在具备 `ffmpeg`/`ffprobe` 的环境下，显式注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`，复跑 `media-probe.integration.test.ts`、`library.pg-redis.integration.test.ts` 与 `review-fixes.pg-redis.integration.test.ts`，确认全绿且 PG/Redis/队列零残留。
4. 修复后重新发起第五轮 L4 代码复评，确认无新增阻塞项。

---

## 第三轮复评（2026-12-22，存档）

### 1. 总体结论

**修改后重新审查**（不建议合并）。

- **风险分级与评审分工（L4，3 位独立只读评审者 + 主审交叉复核）**：
  - 独立评审者 A（计费、多模态理解管线、异步状态机、异常恢复与并发唤醒）：`code-review` subagent（`5deaeee1`）——**域内通过**（无 P0/P1，4 项 P2）
  - 独立评审者 B（多租户隔离、文件安全边界、延迟队列复验、配额防穿仓与 GEO 品牌名片双向素材闭环）：`code-review` subagent（`e3a7385a`）——发现 3 项 P0、3 项 P1、2 项 P2
  - 独立评审者 C（前端 UI、GEO 品牌名片前端闭环、A2UI 契约、双 UI 门禁、测试可信度与交付洁净度）：`code-review` subagent（`88aa7834`）——发现 1 项 P0、4 项 P1、若干 P2 与 `web-design-guidelines` 清单
  - 主审交叉核验与裁决：逐行复核全部 P0/P1 真实源码，结合新增 `review-fixes.pg-redis.integration.test.ts` 实跑结果修正并收敛 P1-6 覆盖评估，新增检出 `apps/web-merchant/src/layout/merchant-nav.test.ts` 2 项回归失败，执行 `pnpm check:constraints` 与多包真机 PG + Redis 测试。
- **第二轮 11 项发现复核（P0-1~P0-5、P1-1~P1-6）**：
  - **已完全关闭（7 项）**：P0-1、P0-4、P0-5、P1-1、P1-2、P1-3、P1-5；
  - **部分关闭 / 仍余阻断或重要缺口（4 项）**：P0-2（余 `agent/tool_spill` 归属与 `model-file-resolver` 白名单）、P0-3（余延迟生图 Worker 未回查 `users` 与 `SENDING` 卡死、`turn-poller` `liveUser === null` Fail-Open）、P1-4（余详情弹窗合规高亮与替换建议）、P1-6（已补 `review-fixes` 980 摘锚点/P0-2/P1-1/P1-3/GEO 后端闭环，但仍缺 `0055`/`0056` setup、409/402/超报字节/降级拦截、GEO 前端与 A2UI 单测，且 `merchant-nav.test.ts` 2 项失败）。
- **本轮最终阻断项**：共 **4 项 P0 + 2 项建议阻断 P1**（含 GEO 品牌名片双向素材闭环前后端各 1 项 P0），须全部消除并完成真机复验后再次复评。

---

### 2. 范围、基线与验证证据

- **比较基线**：Git `HEAD` `998605a8a40e1061769c583fcd97805dbdb67e0d`，暂存区为空；`apps/` 与 `packages/` 工作区变动及未跟踪条目共 121 项，`git status -s -- apps packages | sort` SHA256 为 `b4ac94288f41b3474d05c01b9787b9d009a7b89e69b63bddbd8ad92d7d4d63ad`。
- **有效需求与设计**：[BRIEF.md](../BRIEF.md)、[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[TEST_REPORT.md](../test/TEST_REPORT.md)。
- **已执行检查**：
  1. `GOVERNANCE_BASE_SHA=$(git rev-parse HEAD) pnpm check:constraints`：退出码 `0`（SQL 57 / TS 1630 / UI 656，30/30 规则测试通过，UI 规范校验通过）；19 条启发式提示已核对（新增 `geo-anchor.service.ts:283,294` 归入 P1-6）。
  2. 本地真机 PG + Redis 定向测试（显式注入 `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL` 同上、`TEST_REDIS_URL=redis://localhost:6379/0`）：
     - `@lingshu/shared`：29 个测试文件全通过；
     - `@lingshu/billing`：12 个测试文件全通过；
     - `@lingshu/db`：13 个测试文件（34 用例，含 `quota.integration.test.ts`）全通过；
     - `@lingshu/model-runtime`：20 个测试文件全通过；
     - `@lingshu/api`：`review-fixes.pg-redis.integration.test.ts` **1/1 通过**（真机验证 P0-2 下载与聊天白名单、P1-3 `presign` 重放不撤销、980 极限词复检摘 `BRAND_LOGO` 锚点、P1-1 槽位唤醒与分钟级补发、GEO 名片发布登记/移除释放引用）；`library.pg-redis.integration.test.ts` 失败 1/1（`503 FILE_UPLOAD_VERIFY_FAILED: 媒体解码服务不可用`，环境缺 `ffmpeg`/`ffprobe`）；
     - `@lingshu/core-domains`：14/15 测试文件通过（49/51 用例，含 `geo-domain.test.ts` 4/4），唯一失败为 `media-probe.integration.test.ts` 2/2（`spawn ffmpeg ENOENT`）；
     - `@lingshu/web-merchant`：33/34 测试文件通过（`App.test.tsx` 16/16 通过），**`src/layout/merchant-nav.test.ts` 失败 2/2**（932 上线 `/assets` 未同步更新 `ACTIVE_PATHS` 断言）；
     - `@lingshu/web-admin`：`src/App.test.tsx` 8/9 通过，1 项失败（`AC-02` 期望导航链接 18 实得 19，历史漂移）。
- **检查限制**：本机当前 shell PATH 缺少 `ffmpeg`/`ffprobe`，未能在当前工作区复跑依赖真实音视频解码与 60s WAV 切片的真机用例；真实模型供应商与真实云端 COS 未覆盖。

---

### 3. 第二轮 11 项发现复核状态

| 第二轮发现 | 第三轮状态 | 复核代码与测试证据 |
|---|---|---|
| **P0-1**：长音视频（>60s / >25MB）ASR 硬限卡死 | **已关闭** | `understanding.ts:9,15-22,33-49` 按 60s 拆分 `ASR` 步骤并逐段计价；`media-probe.ts:12-38,128-135` 切 60s 16kHz mono WAV（≤1.92MB）；`execution.ts:25-29,73-77,129` 按索引执行与合并；总步数 ≤31 满足 `manifest.max(32)`。 |
| **P0-2**：`canReadSourceFile` 黑名单放行致跨场景越权 | **部分关闭**（余 P0-2、P0-3） | `file.service.ts:570-576`、`app.ts:693-720,874-908`、`agent.service.ts:398-402`、`agent-turn-control.service.ts:98-102`、`executor-facade.ts:169-189`、`open-media.pack.ts:204-228` 已补白名单/`SERVER_ONLY`/`readPermission` 并通过真机测试；**但 `read-attachment.tool.ts` 放行的 `agent/tool_spill` 缺主体归属校验，且 `model-file-resolver.adapter.ts` 缺 `allowedScenes` 白名单**。 |
| **P0-3**：延迟生图参考图与排队 Turn 附件绕过复验 | **部分关闭**（余 P0-2、P1-1） | `media.ts:67-79,130-133` 已改为仅存 `cosFileId` 引用；`turn-poller.ts:213-227,262-264` 已回查 `users` 表拦截停用与调店；**但延迟生图 Worker（`async-job-engine.ts:696,1130-1170`）未回查 `users` 表且先 `claimDeferred` 后现签失败会卡死 `SENDING` 锁分；`turn-poller` 在 `liveUser === null` 时 Fail-Open 回退快照**。 |
| **P0-4**：残留 `visual-temp.test.ts` | **已关闭** | 文件已删除。 |
| **P0-5**：残留 `library-validation.{html,tsx}` | **已关闭** | 两文件已删除。 |
| **P1-1**：批量理解 >2 并发唤醒依赖小时级巡检 | **已关闭** | `jobs.ts:67,224-230` 注册分钟级 `ASSET_ATTEMPT_SWEEP`；`maintenance.ts:70-87` 与 `worker-app.ts:523,718-721` 已装配；`worker.ts:201-210` 与 `attempts.ts:32-45` 实现槽位释放即时唤醒；`review-fixes.pg-redis.integration.test.ts:330-357` 真机通过。（小瑕疵见 P2-1） |
| **P1-2**：`settleAggregatedCommit` 涨价卡死 `SETTLING` | **已关闭** | `metering.service.ts:250-291,317-332` 已移除 `actualPoints > hold.estimatedPoints` 硬截断，保留非负/整数/加总零误差校验并走 `FORCE_COMMIT` 多退少补。 |
| **P1-3**：`presign` 幂等重放异常误撤销 `PENDING` | **已关闭** | `ingest.service.ts:33-38,51,156-167` 显式区分 `created` 仅新建撤销；`review-fixes.pg-redis.integration.test.ts:194-226` 真机通过。 |
| **P1-4**：`AssetPickerCard` 错标合规、详情缺高亮、画廊漏登记 | **部分关闭**（余 P1-4） | `asset-picker-card.tsx:23,36,55-60` 已区分 `PASS`/`WARNING` 并补 `onError`；`registry.ts:200-201`、`LibrarySpecimen.tsx:3,29-35` 已补画廊登记与样张；**`media-library.tsx:91-99` 仍仅展示两段静态泛化文案，缺违规片段高亮与替换建议**。 |
| **P1-5**：`tokens.css` unlayered 与 35+ 裸色值 | **已关闭** | `tokens.css:1650-1778` 全部 `.library-*` 已收入 `@layer components` 并替换为 `var(--color-*)`/`var(--ref-*)`/`color-mix(...)`。 |
| **P1-6**：后端集成测试覆盖缺口 | **部分关闭**（余 P1-5） | 新增 `review-fixes.pg-redis.integration.test.ts` 已真机通过 980 极限词复检摘锚点/P0-2/P1-1/P1-3/GEO 后端闭环；**但 `asset-test-setup.ts` 仍漏 `0055`/`0056`，仍缺 409/超报字节/降级拦截/402 降级/GEO 前端/A2UI 单测，且 `merchant-nav.test.ts` 2 项失败**。 |

---

### 4. 第三轮关键发现（按 P0 / P1 / P2 排序）

#### P0（阻断合并）

1. **[P0-1] GEO 品牌名片「本地上传同步存入素材库」漏传必填字段 `understand`，运行态 100% 触发 `/assets/presign` 422 失败**
   - **位置**：`apps/web-merchant/src/pages/growth/GeoAnchor.tsx:46-49`（对照契约 `packages/shared/src/assets.ts:45-49`、`apps/api/src/modules/assets/merchant-assets.routes.ts:26-30`）
   - **触发条件**：商家在 GEO 官方品牌名片编辑弹窗中保持默认勾选「本地上传同步存入素材库」，选择本地封面图或企微二维码上传。
   - **机制与影响**：`AssetPresignSchema` 为 `.strict()` 且 `understand: z.boolean()` 必填；`GeoAnchor.tsx:48` 仅发送 `{idempotencyKey, fileName, mimeType, sizeBytes, target}`，服务端必抛 422 参数校验错，前端 `:104` 每次弹出误导性警告，GEO → 素材库同步入库闭环完全不可用。
   - **归因 / 证据 / 阻断**：932 本轮新增 GEO 闭环 / 主审与评审者 C 静态代码双确认 / **阻断**。
   - **最小修复与复验**：`GeoAnchor.tsx:48` 补传 `understand: false`；补前端/联调回归测试验证 `presign -> PUT -> confirm` 成功返回 `assetId`。

2. **[P0-2] 延迟生图 Worker 消费前未回查发起人实时状态、先 `claimDeferred` 后现签失败卡死 `SENDING` 锁分，且 `model-file-resolver` 缺场景白名单**
   - **位置**：`packages/model-runtime/src/core/async-job-engine.ts:696,1130-1170`、`packages/model-runtime/src/core/async-job-helpers.ts:124-133`、`packages/model-runtime/src/adapters/model-file-resolver.adapter.ts:23-29`、`packages/core-domains/src/file/file-query.port.ts:8-19`
   - **触发条件**：① 发起延迟生图后排队期间用户停用/调店；② 排队期间参考图被源释放；③ 经 `modelRuntime` 任意入口传入同租户 `kyb`/`compliance`/`kb` `cosFileId`。
   - **机制与影响**：① `processAsyncPollTick` 仅用 `rebuildJobTenantContext` 还原入队快照，未查 `users` 表；② `:1130` 先 CAS `RUNNING`/`SENDING` 绑 Hold，`:1165` 现签参考图抛 404 冒泡至 `:744`，作业卡死 `RUNNING`/`SENDING` 且未释放 Hold；③ `model-file-resolver.adapter.ts:24-28` 未传 `allowedScenes`，命中 `file-query.port.ts:9,17` 默认放行，可将同租户敏感文件签发 300s 链接外发给模型供应商。
   - **归因 / 证据 / 阻断**：二轮 P0-2/P0-3 未闭合 / 主审与评审者 B 静态代码双确认 / **阻断**。
   - **最小修复与复验**：在 `claimDeferred` **之前**查 `userRepository.findById` 校验 `ACTIVE` 并以实时 `storeId`/`role` 构造 `liveCtx` 再现签，鉴权或文件失效直接收口 `FAILED` 释放 Hold；在 `createModelFileResolverAdapter` 强制传 `allowedScenes` 推理白名单；补真机回归测试。

3. **[P0-3] `read_attachment` 放行 `agent/tool_spill` 但 `canReadSourceFile` 未校验主体归属，低权限成员可跨会话/跨门店读取他人工具溢出文件**
   - **位置**：`packages/agent-runtime/src/adapters/read-attachment.tool.ts:131-135,146`、`packages/core-domains/src/file/file-query.port.ts:14-19`、`packages/core-domains/src/file/file.service.ts:713-714`
   - **触发条件**：同租户低权限 `store_operator` 调用 `read_attachment(fileId)` 传入老板私密会话生成的 `agent/tool_spill` 文件 ID。
   - **机制与影响**：`read-attachment.tool.ts:133` 白名单放行 `agent/tool_spill`，`file.service.ts:714` 将 `originStoreId` 恒设为 `null`，`file-query.port.ts:17` 对非 `chat_attachment`/`model_runtime` 直接 `return true`，造成跨角色/跨会话泄露他人工具输出。
   - **归因 / 证据 / 阻断**：二轮 P0-2 残余 / 主审与评审者 B 静态代码双确认 / **阻断**。
   - **最小修复与复验**：`file.service.ts:714` 对 `agent/tool_spill` 持久化 `originStoreId: ctx.storeId ?? null`；`file-query.port.ts:17` 将 `row.bizScene === 'tool_spill'` 纳入严格主体归属校验；补真机越权拒绝测试。

4. **[P0-4] GEO 品牌名片双向素材闭环允许 `BLOCKED` 违规素材绑定上线、先上线后登记致跨事务半状态，且素材复检变 `BLOCKED` 无名片反向保护**
   - **位置**：`packages/core-domains/src/geo/services/geo-anchor.service.ts:122-133,209-306`、`packages/core-domains/src/assets/distribution.ts:90-103,129-132`、`packages/core-domains/src/assets/manage.ts:116-120`
   - **触发条件**：① 商家在 GEO 名片草稿填入同租户 `ACTIVE` + `BLOCKED` 违规素材或他店素材的 `coverAssetId`/`wecomQrAssetId` 并发布；② 发布事务提交后 `registerOrReleaseReference` 抛 403/瞬时错；③ 已被上线名片引用的素材被编辑复检变为 `BLOCKED`。
   - **机制与影响**：① `distribution.ts:99` 仅判断 `r.status !== 'ACTIVE'`，未拦截 `r.light === 'BLOCKED'`，也未校验素材 `storeId` 与名片 `page.storeId` 兼容；② `publishAnchorPage` 先提交 `INDEXABLE` 并清公开缓存，后在事务外调用 `registerOrReleaseReference`，失败时产生名片已上线、旧引用已释放、新引用未登记的半状态；③ `manage.ts:117` 仅摘品牌锚点，未联动处理活跃 `GEO_ANCHOR_*` 引用或失效公开名片缓存。
   - **归因 / 证据 / 阻断**：932 本轮新增 GEO 闭环 / 主审与评审者 B 静态代码双确认 / **阻断**。
   - **最小修复与复验**：`distribution.ts:99` 在 `active: true` 时强制拦截 `r.light === 'BLOCKED'`；`publishAnchorPage` 在写 DB 事务提交前完成素材存在性、门店兼容与非 `BLOCKED` 校验并将引用同步合入单事务（或预检 + 补偿）；素材复检变 `BLOCKED` 时联动处理/失效命中 `GEO_ANCHOR_*` 的名片；补真机反例测试。

---

#### P1（重要）

5. **[P1-1，建议阻断] `turn-poller.ts` 在 `liveUser === null` 时 Fail-Open 回退过期快照且未校验实时角色仍具 `workspace.chat`**
   - **位置**：`apps/agent-worker/src/turn-poller.ts:213-227,262-264`
   - **机制与影响**：用户被删除（`liveUser === null`）时 `:216-217` 回退使用 `turn.storeId`/`turn.actorRole` 且 `:262` 不拦截；用户被降权失去 `workspace.chat` 时无附件 Turn 仍继续执行。
   - **最小修复**：`:262` 改为 `if (!liveUser || liveUser.status !== 'ACTIVE' || !hasPermission(liveRole, 'workspace.chat')) throw AppError.forbidden(...)`。

6. **[P1-2，建议同修] GEO 选图弹窗未按当前名片 `storeId` 过滤、`UNCHECKED` 误标绿色、`BLOCKED` 卡片未禁用**
   - **位置**：`apps/web-merchant/src/pages/growth/GeoAnchor.tsx:58-89`（`:66,78-85`）
   - **机制与影响**：多店老板编辑门店 A 名片时会拉出门店 B 专属图片；`UNCHECKED` 落入 `tone="success"` 误显绿色；`BLOCKED` 按钮未 `disabled`。
   - **最小修复**：传 `storeId` 过滤（`!item.storeId || item.storeId === storeId`）；`UNCHECKED` 用 `tone="muted"`；`BLOCKED` 项置 `disabled` 或排除。

7. **[P1-3，建议同修] `GrowthGeoPage` / `GeoAnchor` 未接入 `useMerchantReadOnly()`，冻结态仍暴露 GEO 素材库上传与写入口**
   - **位置**：`apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:23-24,62`、`apps/web-merchant/src/pages/growth/GeoAnchor.tsx:90-133,167-170`
   - **最小修复**：在 `GrowthGeoPage.tsx:24` 叠加 `!useMerchantReadOnly()` 控制 `edit`/`publish`。

8. **[P1-4，重要] 素材详情弹窗仍缺合规违规片段高亮与替换建议（二轮 P1-4 残余）**
   - **位置**：`packages/ui/src/media-library.tsx:91-99`、`packages/shared/src/assets.ts:81-90`
   - **机制与影响**：仅展示两段固定静态文案，未按 PRD FR-06 / UI-01 展示具体命中词高亮、法规依据与替换建议。
   - **最小修复**：详情契约透出 980 命中注解数组并在 `LibraryPreview` 中渲染高亮与建议替换词（或由产品明确降级豁免）。

9. **[P1-5，建议阻断] 测试回归失败与覆盖缺口（二轮 P1-6 残余 + 新增导航回归失败）**
   - **位置**：`apps/web-merchant/src/layout/merchant-nav.test.ts:15,40`、`apps/api/src/modules/assets/asset-test-setup.ts:8-9`、`packages/db/src/repositories/assets/quota.integration.test.ts:24-25`、`packages/ui/src/ai/a2ui-renderer.test.tsx`
   - **机制与影响**：① 932 上线 `/assets` 导致 `merchant-nav.test.ts` 2 项断言失败；② `asset-test-setup.ts` 与 `quota.integration.test.ts` 仍漏载 `0055`/`0056`；③ 仍缺 `confirmUpload` 过期 409 / 超报字节 / 降级超额拦截 / 402 降级 `STORED_ONLY`、GEO 前端闭环（未拦截 P0-1）及 `AssetPickerCard`/`AssetUnderstandCard` 单测。
   - **最小修复**：同步更新 `merchant-nav.test.ts`；在 `asset-test-setup.ts` 加载 `0055`/`0056`；补齐上述反例与组件/GEO 前端单测。

10. **[P1-6，非阻断建议同修] `input-materializer.ts` 缺纵深白名单与批量查、`geo-anchor.service.ts` 循环串行写引用**
    - **位置**：`packages/agent-runtime/src/adapters/input-materializer.ts:352,430,443,551,609,680,819,828`、`packages/core-domains/src/geo/services/geo-anchor.service.ts:279-304,324-350`
    - **最小修复**：为 `input-materializer.ts` 8 处调用透传 `CHAT_ATTACHMENT_SCENES` 且 `:352` 改用 `getConfirmedFilesBatch`；`geo-anchor.service.ts` 合并为单次批量引用同步并明确名片降级/下线时引用策略（可与 P0-4 合并改造）。

---

#### P2（建议改进，非阻断）

- `packages/core-domains/src/assets/worker.ts:108-115,187-210`：并发满静默返回或 429 退回 `QUEUED` 时无条件置 `releasedSlot = true`，会引发 O(N) 冗余唤醒与 429 即时重撞；建议改为 `releasedSlot = await processJob(deps, job)` 仅实际释放已占槽位时返回 `true`。
- `packages/core-domains/src/assets/compensation.ts:45-53`：退款成功后、终态提交前崩溃重入时 `asset_attempts.refund_id` 落盘为 `null`，建议按幂等键回查账本补齐 `refundId`。
- `packages/core-domains/src/assets/media-probe.ts:15-16,128`：`sliceWavChunks` 硬编码跳过 44 字节 WAV 头，建议 `ffmpeg` 加 `-fflags +bitexact` 或扫描 `data` chunk 定位 PCM 偏移。
- `apps/api/src/modules/assets/merchant-assets.routes.ts:20-23` & `packages/core-domains/src/assets/manage.ts:125-138`：`POST /assets/batch/references` 只读预检仍持写守卫与行锁，建议降级为无锁读查询。
- `packages/ui/src/ai/a2ui-business-cards.tsx:615,623`：parse fallback 改用受控 `LiquidSurfaceFrame`/`Text`；`apps/web-merchant/src/pages/growth/GeoAnchor.tsx:170,183` 补主按钮 `variant="primary"` 并消除核对变更视图的裸 `JSON.stringify`；`archive-attachments.ts:21-23` 区分错误码；`AssetsPage.tsx:109-114` 筛选同步 URL 与 `AssetUpload.tsx:101-104` 不可变进度更新。
- `apps/api/src/app.ts:1591-1594` 统一 `getSnapshot` 对象传参；`packages/core-domains/src/geo/services/geo-syndicate-933.methods.ts:108-131` 直接透传 `allowedScenes`。

---

### 5. 双 UI 门禁审查摘要（含 `web-design-guidelines` 离线 `file:line`）

- **`lingshu-ui-ux`**：零紫色 ✅、零原生控件 ✅、零 `Drawer` ✅、三层 Token 与 `@layer components` ✅、画廊登记 ✅；待修项：P1-2（`UNCHECKED` 错色）、P1-4（详情合规高亮）、P2（`GeoAnchor.tsx:170` 主按钮缺 `primary`、`:183` 裸 `JSON.stringify`）。
- **`web-design-guidelines`（离线 `command.md` 逐行审计）**：
  - **已修复**：`media-library.tsx:32-34,47,53,65,104-105,120`、`asset-picker-card.tsx:26,35` ✅。
  - **仍存在 `file:line`**：
    - `packages/ui/src/ai/media-generation-card.tsx:366-372,389`：`<video>`/`<audio>` 缺 `aria-label`。
    - `packages/ui/src/ai/asset-picker-card.tsx:10`、`AssetsPage.tsx:168-170`、`AssetUpload.tsx:125`、`AssetAnchors.tsx:43,100`、`AssetBatchBar.tsx:38,43`、`AssetEstimate.tsx:53`、`AssetUnderstand.tsx:45`、`GeoAnchor.tsx:157,162,164`：数字缺 `tabular-nums`。
    - `AssetsPage.tsx:172`、`AssetEstimate.tsx:64`：页面跳转用 `<Button onClick={navigate}>` 而非语义链接。
    - `AssetsPage.tsx:186`、`AssetUpload.tsx:138`、`AssetEstimate.tsx:57`、`GeoAnchor.tsx:165`：装饰符号 `✦`/`×`/`↗` 缺 `aria-hidden="true"`。
    - `AssetUpload.tsx:145,148`：`<label>` 包裹 Radix `SelectInput` 无法原生聚焦触发器；`AssetActions.tsx:97` 门店选择器缺可见 `<label>`；`AssetActions.tsx:86` 下载用 `window.location.assign` 而非 `<a download>`；`AssetActions.tsx:47` `<img>` 缺 `width`/`height`。
    - `AssetAnchors.tsx:110-111`：长标题缺 `truncate`/`min-w-0`；`AssetActions.tsx:49`、`AssetBatchBar.tsx:47`、`GeoAnchor.tsx:177`：列表使用数组索引作 React `key`。

---

### 6. 待验证事项（合并前置条件）

1. 修复本轮 **P0-1 ~ P0-4** 与建议阻断 **P1-1、P1-5**（建议同步收口 P1-2 ~ P1-4、P1-6）。
2. 在具备 `ffmpeg`/`ffprobe` 的环境下，显式注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`，复跑 `media-probe.integration.test.ts`、`library.pg-redis.integration.test.ts`、`review-fixes.pg-redis.integration.test.ts`、`merchant-nav.test.ts` 及本轮新增反例测试（GEO 前端 `presign` 带 `understand: false`、延迟生图停用/调店/源释放不卡 `SENDING`、`tool_spill` 跨人拒绝、GEO 阻断 `BLOCKED` 素材绑定与复检联动），全部通过且断言 PG/Redis/队列零残留。
3. 修复后重新发起 L4 代码复评，确认无新增阻塞项。

---

## 第二轮复评（2026-12-22，存档）

### 1. 总体结论

**修改后重新审查**（不建议合并）。

- **风险分级与评审分工（L4，3 位独立只读评审者 + 主审交叉复核）**：
  - 独立评审者 A（计费、状态机、异常恢复与合规回写）：`code-review` subagent（`2b5ee5a5`）
  - 独立评审者 B（多租户隔离、文件安全边界、配额防穿仓与跨域端口）：`code-review` subagent（`1b1e6e02`）
  - 独立评审者 C（前端 UI、A2UI 四层契约、双 UI 门禁、测试可信度与交付洁净度）：`code-review` subagent（`e6f726b2`）
  - 主审交叉核验：逐项复查全部 P0/P1 真实代码行、审阅 `0053~0056` 迁移 SQL、执行 `pnpm check:constraints` 与本地真机 PG + Redis 定向测试。
- **首轮 9 项发现复核**：**全部 9 项均已关闭**（证据见下文第 3 节）。
- **本轮新增阻断项**：共 **5 项 P0 + 1 项阻断 P1** 未消除（另有 5 项非阻断/重要 P1 与若干 P2），须全部关闭并完成真机复验后再次复评。

---

### 2. 范围、基线与验证证据

- **比较基线**：Git `HEAD` `998605a8a40e1061769c583fcd97805dbdb67e0d`，暂存区为空；`apps/` 与 `packages/` 工作区变动及未跟踪条目共 117 项，`git status -s -- apps packages | sort` SHA256 为 `fdb293e7abc6ce800432995c2b35ee6e96a12f641b82da792ea564aeda9e35af`。
- **有效需求与设计**：[BRIEF.md](../BRIEF.md)、[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[TEST_REPORT.md](../test/TEST_REPORT.md)。
- **已执行检查**：
  1. `GOVERNANCE_BASE_SHA=$(git rev-parse HEAD) pnpm check:constraints`：退出码 `0`（SQL 57 / TS 1631 / UI 658，30/30 规则测试通过，UI 规范校验通过）；18 条启发式提示已逐条核对（见第 6 节）。
  2. `packages/db/migrations/0053~0056*.sql` 主审全文核查：零物理外键、全表与字段中文 `COMMENT`、全部新表 `ENABLE + FORCE ROW LEVEL SECURITY`、`tenant_id` 前缀索引与 GIN/HNSW 索引均合规。
  3. 本地真机 PG + Redis 定向测试（`TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL` 同上、`TEST_REDIS_URL=redis://localhost:6379/0`）：
     - `@lingshu/shared`：29 个测试文件全通过；
     - `@lingshu/billing`：12 个测试文件（62 用例）全通过；
     - `@lingshu/db`（含 `quota.integration.test.ts`）：全通过；
     - `@lingshu/web-merchant`（`src/App.test.tsx`）：16/16 通过；
     - `@lingshu/core-domains`（`media-probe.integration.test.ts`）：失败 2/2，原因 `Error: spawn ffmpeg ENOENT`（当前环境未安装 `ffmpeg`/`ffprobe`）；
     - `@lingshu/api`（`library.pg-redis.integration.test.ts`）：失败 1/1，原因 `503 FILE_UPLOAD_VERIFY_FAILED: 媒体解码服务不可用`（同上，缺少 `ffmpeg`/`ffprobe`）；
     - `@lingshu/web-admin`（`src/App.test.tsx`）：8/9 通过，1 项失败（`AC-02` 期望导航链接 18 项实得 19 项，属历史导航变更漂移，非 932 新增导航项）。
- **检查限制**：本机当前 shell PATH 缺少 `ffmpeg`/`ffprobe`，未能在当前工作区复跑依赖真实解码的上传确认与抽帧断言；真实模型供应商与真实云端 COS 未覆盖。

---

### 3. 首轮 9 项发现复核状态（全部关闭）

| 首轮发现 | 状态 | 复核代码证据 |
|---|---|---|
| 计费 P0：`execution.ts:99`、`recovery.ts:38` 受理后进程退出丢回执、两条 SENT 占满并发 | **已关闭** | `modality-pipeline.ts:520-522` 与 `runtime-pipeline.ts:573-575` 在返回前即调用 `recordAssetReceipt` 落盘 `asset_attempts.breakdown` 与调用日志摘要；`execution.ts:89-96` 核对原回执与 Redis 缓存；`receipts.ts:12-34` 支持凭原日志补录；`recovery.ts:15-43` 对确定拒绝执行释放。 |
| 计费 P1：`worker.ts:70` `HOLDING` 重入撤权仍可能冻结 | **已关闭** | `worker.ts:59-84,96-114` 在无既有原单时统一走 `authorizeHold`，事务内锁租户/主体/资产并复核权限与门店 `ACTIVE`，403 回退 `QUEUED` 并 `declineAssetAttempt`。 |
| 计费 P1：`settlement.ts:44` 扣费后快照损坏卡住 | **已关闭** | `execution.ts:136-147` `recoverPrepared` 支持从分步回执重建；主副均损坏且 `SETTLING` 时 `settlement.ts:47-51` 转入 `compensation.ts:24-50` 幂等补差退分并收口 `FAILED`。 |
| 文件隔离 P0：`file.service.ts:561` 同租户跨店签聊天文件 | **已关闭** | `storage.ts:45` 增 `originStoreId`，`file-query.port.ts:8-12` 校验 `tenantId + uploadedBy + originStoreId` 且各调用方已透传 `actor`/`ctx`。（注：该函数的黑名单默认放行引发下方新 P0-2。） |
| 文件隔离 P0：`file.service.ts:346` 重复使用上传凭证覆盖聊天源 | **已关闭** | `file.service.ts:356` 对 `chat_attachment` 传 `exclusive: true`，生产 COS 签入 `x-cos-forbid-overwrite: true` 与 `content-length`，Mock 适配器拒绝覆盖且用后销毁 token，`import.service.ts:44-56` 校验 `etag`/长度。 |
| 文件隔离 P1：`file.repository.ts:153` 先释放来源再去除引用丢失回收意图 | **已关闭** | `storage.ts:46` 增 `sourceReleasedAt`；`file.repository.ts:155-173` 与 `assets/manage.ts:30-44` 统一 `FOR UPDATE` 锁文件行、持久化 `sourceReleasedAt` 并在无 pin 时回收。 |
| 界面 P1：`AssetUpload.tsx:70` 余额充足默认未选 | **已关闭** | `AssetUpload.tsx:70-81` 用 `firstBatch` ref 锁定首批 `key`，首批报价可负担时自动勾选，追加/替换或手动关闭后强制重新确认。 |
| 界面 P1：`AssetsPage.tsx:157` 刷新后锚点作用域重置 | **已关闭** | `AssetsPage.tsx:116` 将 `anchorStore` 提升并由 `criteria.storeId` 统一驱动，`AssetAnchors.tsx` 不再独立持有 `store` state。 |
| 界面 P1：`AssetsPage.tsx:65` 冻结租户仍显示写入口 | **已关闭** | `AssetsPage.tsx`、`AssetAnchors.tsx`、`AssetActions.tsx` 统一接入 `useMerchantReadOnly()`，冻结态禁全部写入口并保留浏览与下载。 |

---

### 4. 本轮关键发现（按 P0 / P1 / P2 排序）

#### P0（阻断合并）

1. **[P0-1] 合法长视频/音频（>60s 或 WAV >25MB）在 ASR 步必被同步转写硬限拒绝，导致任务永久卡死、父 Hold 永久锁死并占满并发槽位**
   - **位置**：`packages/model-runtime/src/adapters/asset-understanding.ts:37-40`、`packages/model-runtime/src/capabilities/speech.ts:28-29,106-120`、`packages/core-domains/src/assets/recovery.ts:6-13`、`packages/shared/src/assets.ts:74-79`
   - **触发条件**：对任意时长 > 60 秒的合法有声视频（规格上限 180s/300s）或音频（规格上限 900s，16kHz mono WAV 达 ~28.8MB > 25MB）发起 AI 理解。
   - **机制与影响**：`execution.ts:98-99` 先持久化 `ASR: SENT`，再调用同步 `runtime.speech.transcribe`；`speech.ts:107-113` 直接抛 `VALIDATION_FAILED`（422），既不在 `confirmedRejection` 白名单，也未进入 `modality-pipeline` 写调用日志；`executeSteps` `finally` 将父 Hold 标为 `pendingFee`，`canExpireHold` 永不自动过期该父单。结果永久卡死 `EXECUTING`，永久锁分，2 个 >60s 音视频即可瘫痪全租户理解并发。
   - **归因 / 证据 / 阻断**：932 新增 / 已静态代码确认 / **阻断**。
   - **最小修复与复验**：在 `extractAssetInputs` / `asset-understanding.ts` 对 >60s 音频按 ≤60s 切片分段转写（或接入异步长音频通道并对齐 `AGGREGATE_TO_PARENT` 回执与报价口径）；补跑 65s 视频与 120s 音频全链路真机集成测试。

2. **[P0-2] `canReadSourceFile` 黑名单放行导致同租户低权限成员可凭裸 `fileId` 越权读取 KYB/合规资质/知识库/他人溢出文件**
   - **位置**：`packages/core-domains/src/file/file-query.port.ts:8-12`、`packages/core-domains/src/file/file.service.ts:570-573`、`apps/api/src/modules/agent/agent.service.ts:398-400`、`apps/api/src/modules/agent/agent-turn-control.service.ts:98-100`、`apps/agent-worker/src/system-packs/open-media.pack.ts:213`、`packages/agent-runtime/src/adapters/read-attachment.tool.ts:131,142`、`apps/api/src/app.ts:712-719`
   - **触发条件**：仅具 `workspace.chat`/`content.generate` 的 `store_operator` 将同租户 `kyb/business_license`、`compliance/qualification_doc`、`kb/document`、`agent/tool_spill` 或 `agent/session_archive` 的 `fileId` 传入 `/files/:id/download-url`、聊天发消息、`read_attachment` 或 `open_media` 参考图。
   - **机制与影响**：`file-query.port.ts:10` 对非 `assets`/`chat_attachment`/`model_runtime` 直接 `return true`；上述入口未限定场景白名单；且 `compliance/qualification_doc`、`kb/*`、`agent/session_archive`、`agent/tool_spill` 未配 `readPermission`，造成同租户跨角色敏感文件泄露与模型越权注入。
   - **归因 / 证据 / 阻断**：932 新增 / 已静态代码确认 / **阻断**。
   - **最小修复与复验**：各 `FileQueryPort` 调用入口强制传 `bizDomain`/`bizScene` 白名单；`file.service.ts:getDownloadUrl` 拒绝 `uploadMode === 'SERVER_ONLY'` 并为 `compliance/qualification_doc`、`kb/*` 补齐 `readPermission`；补真机越权拒绝集成测试。

3. **[P0-3] 延迟生图参考图与排队 Turn 附件在用户调店/停用/源释放后可绕过复验**
   - **位置**：`packages/model-runtime/src/capabilities/media.ts:67-76,103`、`apps/agent-worker/src/turn-poller.ts:210-218`、`packages/core-domains/src/file/file-query.port.ts:8-12`
   - **触发条件**：① `submitImageJob` 在提交期即将带 300s COS 签名的 `referenceImageUrls` 持久化至 `model_async_jobs.worker_payload_json`，排队期间源释放或主体撤权后 Worker 消费不重验（且排队超 300s 会误过期）；② 排队 Turn 在消费前发起人被停用或调店，`turn-poller.ts:210-218` 仍沿用入队快照 `turn.storeId`/`turn.actorRole`，`canReadSourceFile` 未查 `users` 表复验实时状态。
   - **机制与影响**：撤权/调店/源释放后仍可取流并触发模型调用，违反 `TECH_DESIGN.md` §2（“队列只存引用，消费重读主体”）。
   - **归因 / 证据 / 阻断**：932 新增授权边界未覆盖延迟队列路径 / 已静态代码确认 / **阻断**。
   - **最小修复与复验**：`media.ts` 仅持久化 `cosFileId` 引用，Worker 派发前重查主体实时状态现签短时 URL；`turn-poller.ts`（或 `file-query.port.ts`）查 `users` 核对 `status === 'ACTIVE'` 与当前 `storeId`/`role`；补排队撤权/调店/源释放真机回归测试。

4. **[P0-4] 残留临时视觉调试测试文件，硬编码 `/tmp` 路径且含未定义类型**
   - **位置**：`apps/api/src/modules/assets/visual-temp.test.ts:1-141`（`:53,61,96,101,104,106,112`）
   - **触发条件**：运行 API Vitest 扫描或 TypeScript 编译检查。
   - **机制与影响**：调用硬编码 `/tmp/ls932vis/*.mjs` 且引用未导入类型 `DfaRuleEntry`、`ComplianceWordId`，导致非本机环境测试与类型检查必败。
   - **归因 / 证据 / 阻断**：932 调试残留 / 已确认 / **阻断**。
   - **最小修复与复验**：删除 `apps/api/src/modules/assets/visual-temp.test.ts`，复跑 API 测试确认无引用。

5. **[P0-5] 残留未鉴权前端临时验证入口，跨包直引源码并硬编码测试租户**
   - **位置**：`apps/web-merchant/library-validation.html:1-15`、`apps/web-merchant/library-validation.tsx:1-18`
   - **触发条件**：商家端构建/静态部署或代码交付。
   - **机制与影响**：相对路径直引 `../../packages/ui/src/ai/*` 破坏包边界，并硬编码 `tn_demo_01` 绕过会话鉴权。
   - **归因 / 证据 / 阻断**：932 调试残留 / 已确认 / **阻断**。
   - **最小修复与复验**：删除两文件并复跑 `web-merchant` 构建与测试。

---

#### P1（重要）

6. **[P1-1，阻断] 批量理解超单租户并发（>2）的排队任务被 Worker 静默完成，唤醒依赖每小时一次的孤儿清扫**
   - **位置**：`packages/core-domains/src/assets/worker.ts:72,97-98,124-125,194`、`packages/core-domains/src/assets/submit.ts:65-72`、`apps/job-worker/src/worker-app.ts:454-460`、`packages/shared/src/jobs.ts:217`
   - **触发条件**：单租户一次批量勾选 3~20 个素材发起理解，或 429 退回 `QUEUED`。
   - **机制与影响**：第 3~20 条命中并发满直接 `return` 被 BullMQ 判成功，无槽位释放即时唤醒，唯一调用 `dueAssetAttemptsPlatform` 的 `STORAGE_ORPHAN_SWEEP` 每小时仅跑 1 次（`15 * * * *`），批量 20 条需长达 9 小时。
   - **最小修复与复验**：将 `dueAssetAttemptsPlatform` 拆出至分钟级高频调度，并在 `worker.ts` 释放并发位后主动触发同租户下一个 `QUEUED` attempt 投递；补单租户 5 素材连续自动接续真机测试。

7. **[P1-2，非阻断建议同修] `settleAggregatedCommit` 硬拒绝实耗超预估，执行中途子模型涨价将导致 `SETTLING` 永久卡死**
   - **位置**：`packages/core-domains/src/catalog-pricing/metering.service.ts:279-290`、`packages/core-domains/src/assets/settlement.ts:59`
   - **机制与影响**：父单未锁定子模型费率，`FLAT_UNIT` 子模型无余量，执行中涨价 1 点即触 `actualPoints > hold.estimatedPoints` 抛 422 校验错且不走补偿，永久卡死 `SETTLING`。
   - **最小修复**：遵循 995 `commitHold` 多退少补语义移除 `actualPoints > hold.estimatedPoints` 硬截断（保留整数、非负及 `breakdown` 加总零误差校验），或在建父 Hold 时锁定子模型费率。

8. **[P1-3，非阻断建议同修] `presign` 幂等重放遇存储签名异常会误撤销进行中的 `PENDING` 上传**
   - **位置**：`packages/core-domains/src/assets/ingest.service.ts:33-38,153-166`
   - **机制与影响**：同 `idempotencyKey` 重放命中既有 `PENDING` 行后若 `presignUpload` 瞬时抛错，`catch` 无条件调用 `cancelUpload` 破坏正在直传的文件且导致幂等键永久冲突。
   - **最小修复**：仅在首次新建（`created === true`）且签名失败时撤销。

9. **[P1-4，重要] `AssetPickerCard` 硬编码「合规通过」、详情弹窗缺违规高亮/替换建议、画廊漏登记两张 A2UI 卡**
   - **位置**：`packages/ui/src/ai/asset-picker-card.tsx:35`、`packages/ui/src/media-library.tsx:91`、`apps/web-admin/src/gallery/registry.ts`、`apps/web-admin/src/gallery/sections/LibrarySpecimen.tsx`
   - **机制与影响**：① `WARNING` 素材被误标「合规通过」；② 详情弹窗未按 PRD FR-06 展示违规片段高亮与替换建议；③ 违反 `a2ui-patterns.md` 第 4 层画廊登记要求。
   - **最小修复**：透传 `light` 区分 `PASS`/`WARNING`；详情补合规命中详情渲染；在 `registry.ts` 与 `LibrarySpecimen.tsx` 补齐 `AssetPickerCard`、`AssetUnderstandCard` 样张。

10. **[P1-5，重要] `packages/ui/src/tokens.css:1649-1788` 新增 `.library-*` 违反三层 Token 规范且为 unlayered CSS**
    - **位置**：`packages/ui/src/tokens.css:1649-1788`
    - **机制与影响**：含 35+ 处裸十六进制色值且未包裹在 `@layer components` / `@utility` 中，在 Tailwind v4 中会覆盖调用侧工具类。
    - **最小修复**：映射回语义变量 `--color-*`/`--ref-*`/`--radius-*`/`--shadow-*` 并收入 `@layer components` 或 `@utility`。

11. **[P1-6，重要] 后端集成测试覆盖缺口**
    - **位置**：`apps/api/src/modules/assets/library.pg-redis.integration.test.ts:43,115-138`、`apps/api/src/modules/assets/asset-test-setup.ts:8-9`
    - **缺口**：① `createAssetManagement` 未传 `snapshotCache`，未真机覆盖「编辑含极限词 -> 0 积分 980 复检 `BLOCKED` -> 自动摘除主视觉锚点」；② `asset-test-setup.ts` 漏跑 `0055`/`0056` 迁移；③ 缺 `confirmUpload` 过期 409、超报字节、降级超额拦截及 402 余额不足降级 `STORED_ONLY` 回归断言。

---

#### P2（建议改进，非阻断）

- `packages/shared/src/assets.ts:213`：`AssetOutputSchema`（`EMBEDDING`）增加非全零 `.refine`，防崩溃重入从 `attempt.breakdown` 绕过非零校验。
- `packages/db/src/repositories/assets/sweep.ts:9-12`：`dueAssetCandidatesPlatform` 补 `lte(candidates.writeUntil, now)`，防未到写截止的候选占满 `LIMIT 100`。
- `packages/core-domains/src/assets/compensation.ts:45-49`：退款成功后将 `refundId` 落盘至 `asset_attempts.refund_id` 便于对账。
- `apps/api/src/modules/assets/merchant-assets.routes.ts:20-23` & `packages/core-domains/src/assets/manage.ts:125-138`：`POST /assets/batch/references` 只读预检去除全局写锁。
- `packages/ui/src/ai/asset-picker-card.tsx:52-55` & `a2ui-business-cards.tsx:615,623`：`AssetUnderstandCard` 补 `onError` 原位报错，parse fallback 改用受控 `LiquidSurfaceFrame`/`Text`。
- `apps/web-merchant/src/pages/AssetsPage.tsx:178-182` & `AssetUpload.tsx:101-104`：锚点切门店同步 `scope` 且筛选态同步 URL；上传进度改不可变更新。

---

### 5. 双 UI 门禁审查摘要（含 `web-design-guidelines` 离线 `file:line`）

- **`lingshu-ui-ux`**：零紫色 ✅、零原生控件 ✅、零 Drawer ✅、文案去研发化 ✅；不合规项见 P1-4、P1-5。
- **`web-design-guidelines`（离线 `command.md` 逐行审计）**：
  - `packages/ui/src/media-library.tsx:34,47,112` / `packages/ui/src/ai/asset-picker-card.tsx:25-26` / `apps/web-merchant/src/pages/AssetActions.tsx:47`：`<img>` 缺显式 `width`/`height`。
  - `packages/ui/src/media-library.tsx:53,65-68` / `asset-picker-card.tsx:34` / `AssetsPage.tsx:168-170` / `AssetUpload.tsx:125` / `AssetAnchors.tsx:43,100` / `AssetUnderstand.tsx:45` / `useAssetConsent.tsx:50`：数字缺 `tabular-nums`。
  - `packages/ui/src/media-library.tsx:96-97`：`<summary>` 缺显式 `focus-visible` 样式。
  - `packages/ui/src/ai/media-generation-card.tsx:366-372,389`：`<video>`/`<audio>` 缺 `aria-label`。
  - `apps/web-merchant/src/pages/AssetsPage.tsx:172` & `AssetEstimate.tsx:64`：页面跳转用 `<Button onClick={navigate}>` 而非语义链接。
  - `apps/web-merchant/src/pages/AssetsPage.tsx:186`、`AssetUpload.tsx:137-138`、`AssetEstimate.tsx:57`：装饰符号 `✦`/`×` 缺 `aria-hidden="true"`。
  - `apps/web-merchant/src/pages/AssetUpload.tsx:145,148`：`<label>` 包裹 Radix `SelectInput` 无法原生聚焦触发器；`AssetActions.tsx:97` 门店选择器缺可见 `<label>`；`AssetActions.tsx:86` 下载用 `window.location.assign` 而非 `<a download>`。
  - `apps/web-merchant/src/pages/AssetAnchors.tsx:110-111`：长标题缺 `truncate`/`min-w-0`；`AssetBatchBar.tsx:47` 用数组索引作 React `key`。

---

### 6. `pnpm check:constraints` 启发式提示核对

- `[Q1] delivery.ts:11`：幂等键绑定唯一 `attemptId` 与独立 `deliveryId`，合规（调度频率问题归入 P1-1）。
- `[P1] sweep.ts:10, 15`：第 15 行安全；第 10 行缺 `writeUntil <= now`（归入 P2）。
- `[P2] execution.ts:163` / `maintenance.ts:55-59` / `submit.ts:68` / `modality-pipeline.ts:521` / `runtime-pipeline.ts:574` / `tencent-cos.adapter.ts:391` / `AssetUpload.tsx:102` / `archive-attachments.ts:15`：均为有界规模、有前后依赖或标准流式背压，非阻断。
- `[P2] open-media.pack.ts:213`、`executor-facade.ts:172,174`：真阳性，建议改为 `getConfirmedFilesBatch`（并配合 P0-2 加场景白名单）。
- `[R1] archive-attachments.ts:21`：外层已汇总提示，但 `catch` 丢弃错误码，冻结 403/500 会误报为容量或文件限制，建议区分提示。

---

### 7. 待验证事项（合并前置条件）

1. 修复 P0-1 ~ P0-5 与 P1-1（建议同步收口 P1-2 ~ P1-6）。
2. 在具备 `ffmpeg`/`ffprobe` 的环境下，显式注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`，复跑 `media-probe.integration.test.ts`、`library.pg-redis.integration.test.ts` 及新增反例测试（>60s 音视频 ASR、跨场景 `fileId` 越权、排队 Turn/生图参考图撤权、单租户 5 素材批量自动接续、980 极限词复检摘锚点），全部通过且断言 PG/Redis/队列零残留。
3. 修复后重新发起 L4 代码复评，确认无新增阻塞项。

---

## 首轮代码审查存档（2026-12-22 15:50，已全部关闭）

结论为修改后重新审查。L4 三位独立审查者分别检查计费、隔离与 UI。基线 `998605a8a40e1061769c583fcd97805dbdb67e0d`，暂存区为空，apps 与 packages 变动及新增文件共 127 个，清单 SHA256 为 `93bb34ef12b02f30737e5404add6728c6fe5b79def5b93c89ef31783ae4fdd0d`。

### 计费
- ~~P0 `packages/core-domains/src/assets/execution.ts:99`，`recovery.ts:38`。受理后进程退出会丢失回执，两条 SENT 可占满并发。~~（第二轮已关闭）
- ~~P1 `packages/core-domains/src/assets/worker.ts:70`。HOLDING 中撤权再重入仍可能冻结。~~（第二轮已关闭）
- ~~P1 `packages/core-domains/src/assets/settlement.ts:44`。扣费后快照损坏可能卡住。~~（第二轮已关闭）

### 文件隔离
- ~~P0 `packages/core-domains/src/file/file.service.ts:561`。同租户跨店可签聊天文件。~~（第二轮已关闭）
- ~~P0 `packages/core-domains/src/file/file.service.ts:346`。重复使用上传凭证可能覆盖聊天源。~~（第二轮已关闭）
- ~~P1 `packages/db/src/repositories/file.repository.ts:153`。先释放来源再去除引用时丢失回收意图。~~（第二轮已关闭）

### 界面
- ~~P1 `apps/web-merchant/src/pages/AssetUpload.tsx:70`。余额充足默认未选，首批报价后应默认选中，追加后重新确认。~~（第二轮已关闭）
- ~~P1 `apps/web-merchant/src/pages/AssetsPage.tsx:157`。刷新后锚点作用域重置，提升状态并复测二次编辑。~~（第二轮已关闭）
- ~~P1 `apps/web-merchant/src/pages/AssetsPage.tsx:65`。冻结租户仍显示写入口，统一只读判断并验证仍可浏览。~~（第二轮已关闭）
