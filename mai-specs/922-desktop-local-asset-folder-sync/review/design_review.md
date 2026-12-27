# 922 技术方案评审报告（Design Review · R2 复评）

> Feature：922（桌面端本机授权目录素材同步与智能扩客直通）
> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) ｜ [CODE_DESIGN.md](../design/CODE_DESIGN.md)
> 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-27 修订版）
> 评审基线：`main @ 288c884` ｜ 首轮评审：2026-12-27 ｜ **R2 复评：2026-12-27**

---

## 1. 总体结论

**R2 复评结论：通过（建议进入编码实施）**

**核心依据**：
首轮评审提出的 **3 项 P0、4 项 P1 与 3 项 P2 共 10 项发现**，已全部在修订版 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md) 中完成闭环修正，并与当前仓库真实源码契约逐项对齐：
- **932 入库与事务边界**：`presignBatch` 严格采用“短事务 `reserveBatchInTx` + 事务外并发签名 + 单条失败独立 `cancelUpload` 回收”，回传 `presignIdempotencyKey` 对齐 932 `confirm`；理解触发先调 `prepareAssetQuote` 最前置只读预检，放行后传 `maxPoints: quote.points`，仅精准捕获 `INSUFFICIENT_CREDITS` 降级 `STORED_ONLY`。
- **跨进程派发与 A2UI 原地刷新**：`sys_assets` 升级为 `executionMode: 'async_hands'`（既有 `sys_assets_search` 显式标 `executionMode: 'SYNC', isReadOnly: true`，经核实 100% 符合 `packages/agent-runtime/src/core/system-capability-pack.ts:112-167` 校验）；通过 `DesktopAssetSyncDispatchPort` 走既有跨进程 `DesktopHandsGatewayPort`（Redis），零 `apps/*` 互引；补齐 `CardStateEventKind` (`desktop_asset_sync`)、`DesktopAssetSyncCardPatch`、`desktop-wss-handlers.ts` 终态分流及 `workbench-sse-reducer.ts` 合并逻辑。
- **Electron 35、性能与 946 契约**：补齐 `preload` 的 `webUtils.getPathForFile` 桥接与常规文件校验；两阶段预览满足 NFR-01（≤2s）；批量窗口写稳防抖消除老文件串行等待；明确 946 收件人解析、晨间合并 `jobId` 与 `ProactiveBriefCard` / `DraftChatPayloadSchema` 最小向后兼容扩展；核实 `@lingshu/ui` 已直接导出 `SegmentedControl`（`packages/ui/src/index.tsx:11`）。

**本次复评新增检查与未覆盖范围**：
- **R2 新增核验**：`packages/agent-runtime/src/core/system-capability-pack.ts:112-167`（`async_hands` Pack 内允许只读 `SYNC` 辅助工具）、`apps/agent-worker/src/adapters/desktop-pack-dispatcher.adapter.ts:89-135`（跨进程 `DesktopHandsGatewayPort` 范式）、`packages/shared/src/proactive-routine.ts:248-270`（`ProactiveBriefPropsSchema`）、`apps/web-merchant/src/pages/WorkbenchPage.tsx:398`（`draft_chat` 消费逻辑）、`packages/ui/src/index.tsx:11`（`SegmentedControl` 导出）。
- **留待实现/真机验证阶段核验**：`spec/prototype/index.html` 浏览器实机视觉对照、934/931/928 只读经营缺口探测 Port 现有接口签名、Electron 实机 macOS/Windows `fs.watch({ recursive: true })` 表现与断网 30s 自动续传。

---

## 2. 需求与设计映射核查（R2）

| 需求/约束 | 方案覆盖 | R2 核查状态 | 备注 |
|---|---|---|---|
| FR-01 / CHG-01 / UI-01（`780×560` + 全窗拖拽） | §2.3.1, CODE §1, T6 | **通过** | 已补齐 Electron 35 `webUtils.getPathForFile` 桥接与常规文件校验（P1-1 已闭环） |
| FR-02 / BR-01（零路径建箱 + `DEVICE_LOCAL` 安全） | §2.3.1, CODE §1, T6 | **通过** | 路径守卫、symlink 拦截与 `.strict()` WSS 载荷完整 |
| FR-03 / BR-03 / NFR-01（0 成本预览 ≤2s + 防积分刺客） | §2.1.2, §2.3.1, CODE §1, T6 | **通过** | 两阶段预览 + 批量窗口写稳防抖，大视频不阻塞预览（P1-4 已闭环） |
| FR-04 / BR-02 / BR-04（去重 + 配额防穿仓 + 932 入库） | §2.1.2, §2.3.2, CODE §2, T2/T3 | **通过** | 短事务预占 + 事务外签名、`presignIdempotencyKey` 对齐、`prepareAssetQuote` 精准降级（P0-1, P0-3 已闭环） |
| FR-05 / CHG-02（四档阶梯 + 降级无损） | §2.1.1, T1/T3 | **通过** | 与 `PLAN_CATALOG` 现有子域结构一致 |
| FR-06 / UI-02（网页 `/assets` 胶囊 + 居中 Modal） | §2.3.3, T7 | **通过** | 符合零 `Drawer`、零裸 ID 红线 |
| FR-07 / UI-03（总管家 `sys_assets` + A2UI 卡） | §2.1.2, §2.3.2–2.3.3, CODE §3/§5, T1/T3/T5 | **通过** | `async_hands` Pack 混合校验合规、跨进程 Port 解耦、SSE reducer 与 WSS 分流齐全（P0-2, P1-3, P2-2 已闭环） |
| FR-08 / BR-05（3m 聚合 + 机会诊断 + 946 播报） | §2.1.3, §2.3.4, CODE §4, T1/T4/T5 | **通过** | 收件人规则、晨间合并 `jobId` 与 `ProactiveBriefCard` 最小兼容扩展清晰（P1-2 已闭环） |
| FR-09 / BR-06（多门店隔离 + 子文件夹标签 + RBAC） | §2.1.1, §2.3.2, CODE §2, T2/T3 | **通过** | `findActiveFingerprints` 已按目录可见范围过滤（P2-1 已闭环） |
| NFR-04 / NFR-05 / AC-10（双 UI 规范与门禁） | §2.3.1, T5–T8 | **通过** | 已核实 `@lingshu/ui` 直接导出 `SegmentedControl`（P2-3 已闭环） |

---

## 3. 首轮评审发现复核清单（全部闭环）

| 编号 | 级别 | 首轮问题摘要 | R2 复核状态 | 复核依据 |
|---|---|---|---|---|
| **P0-1** | P0 | 932 `presign` / `confirm` 事务边界与幂等键契约冲突 | **已解决** | `TECH_DESIGN §2.1.2 / §2.1.3 / §2.3.2`、`CODE_DESIGN §2` 已改为短事务 `reserveBatchInTx` + 事务外 `signReservedBatch` 失败独立 `cancelUpload`；`ticket` 回传 `presignIdempotencyKey` 对齐 932 `confirm` 并明确 `options?: { source, initialTags }` |
| **P0-2** | P0 | `sys_assets_sync_desktop` 异步等待与工作台 SSE 原地刷新三处断层 | **已解决** | `TECH_DESIGN §2.1.3 / §2.3.2 / §2.3.3 / T1,T3,T5`、`CODE_DESIGN §3 / §5` 已补齐 `sys_assets` `async_hands` + 只读 `SYNC` 声明、`CardStateEventKind('desktop_asset_sync')`、`DesktopAssetSyncCardPatch`、`desktop-wss-handlers.ts` 分流与 `workbench-sse-reducer.ts` 合并 |
| **P0-3** | P0 | 932 AI 理解触发与余额不足降级 `STORED_ONLY` 契约缺失 | **已解决** | `TECH_DESIGN §2.1.2 / §2.3.2`、`CODE_DESIGN §2` 明确事务外先调 `prepareAssetQuote`，放行后以 `maxPoints: quote.points` 提交 `submitUnderstand`，仅精准捕获 `INSUFFICIENT_CREDITS` 降级 |
| **P1-1** | P1 | Electron 35 禁用 `File.path`，缺 `webUtils.getPathForFile` 桥接 | **已解决** | `TECH_DESIGN §2.3.1 / T6`、`CODE_DESIGN §1` 已设计 `preload/index.cts` `webUtils.getPathForFile` 桥接及主进程常规文件守卫 |
| **P1-2** | P1 | 946 播报缺收件人 `userId` 规则，且与 `ProactiveBriefCard` / `DraftChatPayloadSchema` 不匹配 | **已解决** | `TECH_DESIGN §2.1.3 / §2.3.4 / T1,T4,T5`、`CODE_DESIGN §4` 已明确 `tenant_owner` + 门店 `store_manager` 收件人、晨间合并 `jobId`、`draftChatLabel?` 与 `draftPrompt?` 最小向后兼容扩展 |
| **P1-3** | P1 | `sys_assets` 直调 `apps/api` 违反 `apps/*` 隔离与无状态多进程部署 | **已解决** | `TECH_DESIGN §1.2 / §2.3.3 / T5`、`CODE_DESIGN §3` 已改为 `DesktopAssetSyncDispatchPort` → 既有跨进程 `DesktopHandsGatewayPort`（Redis） |
| **P1-4** | P1 | 首次预览全量算 SHA-256 违背 NFR-01（≤2s），串行 1.5s 写稳防抖过慢 | **已解决** | `TECH_DESIGN §2.1.2 / §2.3.1`、`CODE_DESIGN §1` 已改为两阶段预览（`readdir+stat` 先弹窗、≤20MB 异步回填、大视频延后）及 `filterStableFilesBatch`（老文件免等 + 新文件统一 1.5s 窗口） |
| **P2-1** | P2 | 多门店全局去重误伤 `STORE_ONLY` 可见性 | **已解决** | `TECH_DESIGN §2.1.1 / §2.3.2`、`CODE_DESIGN §2` 已按 `folder.scope` / `folder.storeId` 范围化过滤 `findActiveFingerprints` |
| **P2-2** | P2 | 远程同步终态统计口径与乱序竞态 | **已解决** | `TECH_DESIGN §2.1.2 / §2.3.1 / §2.3.2`、`CODE_DESIGN §3` 明确桌面端先 `batches/:batchId/complete` 后发 WSS `hands.result`，云端读权威批次记录构建补丁 |
| **P2-3** | P2 | 核实 `@lingshu/ui` `SegmentedControl` 原语导出 | **已解决** | 已核实 `packages/ui/src/index.tsx:11` 直接导出 `SegmentedControl`，`TECH_DESIGN §2.3.1 / T6` 已明确直接复用 |

---

## 4. R2 新增发现与实施注意事项

- **无新增 P0 / P1 阻断项**。
- **实施期微提示（不阻断通过）**：
  1. `desktop-wss-handlers.ts` 在 `folder.sync` 终态读取权威批次时，建议优先使用 `hands.result` 载荷附带的 `batchId` 按主键查询（并校验 `batch.executionId === exec.id`），无需为 `desktop_asset_sync_batches.execution_id` 额外建二级索引，保持表结构最简。
  2. **业务测试规划提示（沿用首轮，回传编排者）**：跨端端到端验收剧本（Electron 拖拽 + 断网 30s 自动续传 + 网页 `/assets` ↔ 工作台 A2UI ↔ 946 播报联动）可在编码实施前或实施中由编排者按需安排 `my-create-test-plan` 补齐。
