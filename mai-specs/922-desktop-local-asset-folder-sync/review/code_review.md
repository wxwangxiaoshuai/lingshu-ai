# 922 合并前代码评审报告（Code Review · R2 复评）

> Feature：922（桌面端本机授权目录素材同步与智能扩客直通）
> 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-27 修订版）
> 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) ｜ [CODE_DESIGN.md](../design/CODE_DESIGN.md) ｜ [design_review.md](./design_review.md)（R2 通过）
> 评审基线：`main @ 2a0addd00b72f67722400595bf05035fb179daa9` + 当前工作区 922 修复改动（工作区中混有的 `admin-members`、`920`/`921`、`steward-review` 等无关未提交文件仍隔离在本次评审范围之外）
> 评审日期：2026-12-27（R1 → R2）

---

## 1. 总体结论

**评审结论：有条件通过 / 建议合并（Approved with Conditions）**

**核心依据**：
- R1 全部 **2 项 P0 阻断缺陷**、**5 项 P1 重要缺陷**、**P2-1 测试类型错误**、**P2-3 并发计数占位** 以及双 UI 审计的 **2 处 `tabular-nums`（`mono`）** 缺口均已完成最小有效修复并通过复核，当前 **0 个未关闭 P0 / P1**。
- `pnpm check:constraints`（L3 约束、T1/T2 租户隔离、U1–U8、UI 规范 30/30）、922 全部单元测试（含新增 `sync-engine.test.ts` 与 `sys-assets.pack.test.ts`）、922 两套真机 PG + Redis 集成测试（含新增 RBAC 403 与夜间 TTL 续期 + 次晨 08:30 消费断言），以及 `desktop-agent` / `agent-worker` / `job-worker` / `api`（含 `tsconfig.test.json` 922 范围）TypeScript 类型检查全部通过。

**合并/交付前置条件**：
1. Electron 实机交互验收（macOS/Windows 窗口托盘、真实文件拖入、`fs.watch`、断网续传及跨端联调）仍为自动化测试未覆盖项，需按发布节奏安排实机冒烟验证；
2. 本地 `git commit` 结项时须仅暂存 922 变更文件，严禁混入工作区其他未提交改动。

---

## 2. R1 发现复核与关闭清单

| 编号 | 级别 | R1 问题描述 | R2 修复位置与复核依据 | 状态 |
|---|---|---|---|---|
| **P0-1** | P0 | `store_operator` 可增删改授权目录；`deleteFolderForDevice` 漏掉绑定人复核 | `apps/api/src/modules/desktop/desktop-asset-sync.helpers.ts:121-152` 增加 `mode: 'sync' \| 'manage_folder'` 并拦截 `store_operator`；`desktop-asset-sync.service.ts:91,142,158-163` 在增/改/删全路径强制调用。`desktop-asset-sync.pg-redis.integration.test.ts` 新增 `store_operator` 建/删目录 403 与停用成员删目录 403 真机断言通过 | **已关闭** |
| **P0-2** | P0 | 夜间静默窗口顺延次晨 08:30 时 Redis `aggKey` 15m TTL 过期导致播报丢失 | `apps/job-worker/src/handlers/desktop-asset-opportunity.handler.ts:59-83,144-156` 在入队前 `redis.expire(aggKey, Math.ceil(msUntilNext0830/1000) + 3600)` 并按 `target0830Yyyymmdd` 生成晨间合并键。`desktop-asset-opportunity.pg-redis.integration.test.ts` 验证 `ttl > delayMs/1000`、合并键跨日一致（`20261228`）且次晨 08:30 `isMorningFlush: true` 成功 `EMITTED` | **已关闭** |
| **P1-1** | P1 | 店长拖拽自动建箱硬编码 `BRAND_SHARED` 必 403；`DesktopFirstSyncModal` 表单状态未重置 | `desktop-asset-sync.service.ts:62` 在 bootstrap 返回 `deviceStoreId`；`apps/desktop-agent/src/main/index.ts` 与 `asset-sync-ipc.ts:220-232` 按 `getDeviceStoreId` 动态设置 `STORE_ONLY`/`storeId`；`DesktopFirstSyncModal.tsx:30-45` 通过 `useEffect` 在打开/切换目录/门店列表更新时重置表单态；`tsc --noEmit` 通过 | **已关闭** |
| **P1-2** | P1 | `DesktopSyncEngine` 静默丢弃 `pendingRetry` 与 `DEFER_NEXT_CHUNK` | `apps/desktop-agent/src/sync/sync-engine.ts:111-145,204-213` 增加最多 3 轮写稳复核，并将 `DEFER_NEXT_CHUNK` 放回队列续传（最多 3 轮防死循环，超限计 `failed`）。新增 `apps/desktop-agent/src/sync/sync-engine.test.ts`（2/2 通过）实测覆盖 | **已关闭** |
| **P1-3** | P1 | 对话流 `desktop_asset_sync_card` 失败重试缺 `folderId` 必 400 | `apps/agent-worker/src/adapters/desktop-asset-sync-dispatcher.adapter.ts:138` 返回解析后的 `folderId`；`apps/agent-worker/src/system-packs/sys-assets.pack.ts:44,209` 写入卡片 props。新增 `apps/agent-worker/src/system-packs/sys-assets.pack.test.ts`（1/1 通过）实测验证 | **已关闭** |
| **P1-4** | P1 | 桌面端移除目录缺二次确认弹窗，且未校验 HTTP 失败即删本地白名单 | `apps/desktop-agent/src/renderer/App.tsx` 增加 `removeFolderTarget` 与 `<AlertDialog>`（明示不删本机与云端文件）；`apps/desktop-agent/src/main/asset-sync-ipc.ts:154-166` 校验 `res.ok` 后再删除本地白名单 | **已关闭** |
| **P1-5** | P1 | 生产 `job-worker` 未装配 `resolveGapContext`，商业机会退化为默认值 | `apps/job-worker/src/worker-app.ts:1477-1508` 注入只读 `resolveGapContext`，查询 932 `anchorRows`（`BRAND_SHARED` + `storeId`）计算真实空缺锚点，并查询 928 `wecomConnectionRepository.findActiveByTenant` 获取企微绑定态 | **已关闭** |
| **P2-1** | P2 | `desktop-asset-sync.pg-redis.integration.test.ts` 2 处 TS2353 | 补齐 `Omit<typeof users.$inferInsert, 'tenantId'>` 类型标注；`apps/api` `tsc -p tsconfig.test.json --noEmit` 922 相关报错归零 | **已关闭** |
| **P2-3** | P2 | `understoodCount` 双并发竞争可多提交 1 份理解 | `apps/desktop-agent/src/sync/sync-engine.ts:227-253` 改为 `confirm` 前同步占位、失败或非 `QUEUED` 回退 | **已关闭** |
| **UI-mono** | P2 | `DesktopSyncQueuePane.tsx:34` 与 `DesktopSyncCapsuleModal.tsx:194` 缺 `mono` | 已为 `{usedPct}%` 与 `{b.stats.quotaBlocked}` 补齐 `<Text mono>`（`tabular-nums`） | **已关闭** |

---

## 3. R2 执行验证证据

| 检查项 | 命令 / 范围 | 结果 | 备注 |
|---|---|---|---|
| 工程约束与 UI 门禁 | `pnpm check:constraints` | **通过（exit 0）** | L3 约束、T1/T2 租户隔离、U1–U8、UI 规范 30/30 全绿 |
| 922 API 真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run src/modules/desktop/desktop-asset-sync.pg-redis.integration.test.ts` | **通过（1/1）** | 覆盖路径防泄、套餐上限、短事务预占+事务外签名、去重、降级收敛、**P0-1 RBAC 403**，测试结束 `finally` 零残留 |
| 922 Job-Worker 真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/job-worker exec vitest run src/handlers/desktop-asset-opportunity.pg-redis.integration.test.ts` | **通过（1/1）** | 覆盖旧 generation 退出、**P0-2 夜间 TTL 续期 + 次晨 08:30 消费投递**、日间播报与日限 2 条频控，Redis/PG 清理零残留 |
| 922 桌面端单测 | `pnpm --filter @lingshu/desktop-agent exec vitest run src/sync/path-guard.test.ts src/sync/sync-engine.test.ts` | **通过（5/5）** | 含新增 `sync-engine.test.ts`（`pendingRetry` + `DEFER_NEXT_CHUNK`） |
| 922 Agent-Worker 单测 | `pnpm --filter @lingshu/agent-worker exec vitest run src/system-packs/sys-assets.pack.test.ts` | **通过（1/1）** | 验证自然语言触发未传 `folderId` 时卡片正确携带解析后的 `folderId` |
| 922 商家端组件单测 | `pnpm --filter @lingshu/web-merchant exec vitest run src/pages/DesktopSyncCapsuleModal.test.tsx` | **通过（2/2）** | 含 `mono` 修复后回归 |
| TypeScript 类型检查 | `desktop-agent` / `agent-worker` / `job-worker` / `api` (`tsconfig.json`) + `api` (`tsconfig.test.json` 922 过滤) | **全部通过（exit 0）** | 922 生产与测试代码 0 类型错误 |

---

## 4. 验收条件（AC-01 ~ AC-10）R2 状态

| AC | R2 状态 | 说明 |
|---|---|---|
| AC-01（`780×560` + 全窗拖拽 + 零回归） | **代码就绪（待实机）** | 店长拖拽自动建箱已走 `deviceStoreId`（P1-1 关闭） |
| AC-02（零路径建箱 + `DEVICE_LOCAL` 安全） | **已覆盖（待实机）** | `path-guard` + `assertLocationHintSafe` 全通过 |
| AC-03（0 成本预览 ≤2s + 防积分刺客） | **已覆盖（含 P2-4 建议）** | 阶段 1 预览与弹窗状态重置就绪；阶段 2 `preview-dedup` 异步去重数回填留作非阻断优化（P2-4） |
| AC-04（去重 + 写稳防抖 + 932 硬配额） | **已覆盖** | `pendingRetry` 3 轮写稳 + `DEFER_NEXT_CHUNK` 自动续传已补齐并单测验证（P1-2 关闭） |
| AC-05（四档商业化阶梯 + 降级无损） | **已覆盖** | 真机集成测试验证 TRIAL 拦截与 PRO→TRIAL 降级无损 |
| AC-06（`/assets` 顶栏胶囊 + 居中 Modal） | **已覆盖** | `DesktopSyncCapsuleModal` 单测通过，零 Drawer、零裸 ID |
| AC-07（总管家 `sys_assets` + A2UI 卡） | **已覆盖** | 失败重试 `folderId` 透传已修复并单测验证（P1-3 关闭） |
| AC-08（3m 聚合 + 机会诊断 + 946 播报） | **已覆盖** | 夜间 TTL 续期 + 次晨合并（P0-2）与生产 `resolveGapContext`（P1-5）均已补齐 |
| AC-09（多门店隔离 + 子目录标签 + RBAC） | **已覆盖** | `store_operator` 403 与停用成员删除拦截已补齐并过真机测试（P0-1 关闭） |
| AC-10（双 UI 规范 + 静态门禁 + a11y） | **已覆盖** | 移除目录 `AlertDialog` 二次确认（P1-4）与 `mono` 补齐，`pnpm check:constraints` 全绿 |

---

## 5. 保留的非阻断建议（P2）与待验证项

1. **非阻断后续优化（不阻断本次合并）**：
   - **P2-2**：`precheckBatchForDevice` 批内重复 `sha256` 去重及网络超时同 `idempotencyKey` 重试时的临界配额防重复累加；
   - **P2-4**：`DesktopFirstSyncModal` 异步接入阶段 2 `preview-dedup` 回填云端预计去重数与剩余空间占比；
   - **P2-5**：`apps/desktop-agent/src/renderer/App.tsx` 体量超过 300 行，后续可拆分未配对登录视图。
2. **业务实机验收缺口**：
   - Electron 实机（macOS / Windows）托盘窗口、真实文件拖入、`fs.watch`、断网 30s 自动续传及网页 `/assets` ↔ 工作台总管家 ↔ 946 播报跨端联调尚未执行，建议合并前或提测阶段完成一次端到端实机冒烟。
3. **提交范围提醒**：
   - 本地 `git commit` 结项时须精确暂存 922 文件清单，避免带入工作区中的 `admin-members`、`920`/`921`、`steward-review` 等无关修改。
