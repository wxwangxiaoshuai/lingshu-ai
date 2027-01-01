# Feature 896 架构与技术方案评审记录（DESIGN_REVIEW）

> 评审日期：2027-01-01 · 评审人：独立架构评审 Agent（`architecture-review`） · 最终结论：**通过（3 P0 / 2 P1 / 2 P2 全部闭环）**

## 评审发现与闭环台账

| ID | 级别 | 发现摘要 | 闭环处理 | 状态 |
|---|---|---|---|---|
| **P0-1** | P0 | D1 默认写拦截会误拦 `FROZEN_READONLY` 租户轮询 `POST /orders/:orderId/sync-status` 导致续费解冻链路中断，且影响 `POST /subscriptions/quotes/*` 只读报价预览 | 已在 `TECH_DESIGN.md` 明确：① `POST /orders/:orderId/sync-status` 显式配置 `allowFrozenReadonly: true`；② `POST /subscriptions/quotes/*` 显式配置 `isWriteAction: false`；③ 编码前逐一核验全仓商家 POST 路由白名单 | 已闭环 |
| **P0-2** | P0 | `image-bridge.ts` 仅前置 `dns.lookup()` 再调全局 `fetch()` 无法防 DNS-Rebinding TOCTOU（undici 会二次解析） | 已修订 `TECH_DESIGN.md` §2.2.1(4)：复用/下沉 `packages/capability-hub/src/security/ssrf-fetch.ts` 的 `createSafeLookup` + `http/https.request` 建连期 IP 绑定与流式字节截断至 `@lingshu/shared`，禁止前置 `lookup` + 裸 `fetch` | 已闭环 |
| **P0-3** | P0 | D3 直接将 Port `tx` 改为 `TenantTx`/`PlatformTx` 与保留 38 处 S2 内存测试夹具硬冲突 | 已修订 D3 与 §2.2.5(2)：采用泛型 Port `<TTx = TenantTx, TAdminTx = PlatformTx>`（PG 实现零强转实例化 `<TenantTx, PlatformTx>`）+ `credit-spend-guard` 能力钩子下沉至 `CreditStorePort`，零强转清零 16 处 T3 豁免同时 100% 兼容 S2 夹具 | 已闭环 |
| **P1-1** | P1 | 桌面终态路径遗漏第 4 入口 `dispatchNextQueuedForDevice`（`desktop-wss-handlers.ts:795-865`），且 4 域载荷与 `signalTurn` 归属未统一 | 已纳入第 4 入口，在 `@lingshu/shared/desktop.ts` 统一 4 域终态载荷分类，补齐 `DesktopUnbindCleanupItem.storeId`，并统一 `comments.scan`/`poi.reviews.scan` 走专属结算队列延迟唤醒避免双唤醒 | 已闭环 |
| **P1-2** | P1 | T5 路由鉴权静态门禁需兼容局部变量守卫（`const bindAuth = ...`）、同文件混用公开路由及设备端路由 | 已在 §2.2.5(1) 明确仅约束 `merchant-*.routes.ts` / `admin-*.routes.ts` + 公开路径白名单，并支持同文件守卫变量追踪 | 已闭环 |
| **P2-1** | P2 | `kyb_verifications.license_file_id` 为 `NOT NULL`，`WHERE license_file_id IS NOT NULL` 冗余；`kb.ts` 同步索引需补 `index`/`sql` 导入 | 已在 `0076` 迁移设计改为普通联合索引 `(tenant_id, license_file_id)` | 已闭环 |
| **P2-2** | P2 | `ContractReviewService` 真实状态枚举为 `AWAITING_COUNTERPARTY_CONFIRM` 而非 `WAITING_CONFIRM` | 已修正 `TECH_DESIGN.md` §2.2.3(2) 状态名 | 已闭环 |
