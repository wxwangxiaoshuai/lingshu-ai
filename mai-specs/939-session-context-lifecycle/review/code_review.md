# 939 代码评审报告（L4 终审通过 · 已结项）

## 1. 总体结论

**结论：通过（已结项，无 P0/P1 阻断项）。**

全部首轮与复评遗留项均已完成修复并经三位独立评审者终审通过：
1. **`App.test.tsx` 与公开路由豁免**：`browser-context.ts` 对 `/api/v1/public/`（剥离 query/hash 后前缀锚定）豁免商家上下文校验，新增 `resetBrowserContextForTest()` 并在 `afterEach` 重置状态与 `ls_exit` Cookie；`App.test.tsx` **15/15 通过**。
2. **退出重试与超时提示**：`revokePending()` 区分 `AbortError`（静默）、`TimeoutError`/网络/5xx（`toast.warning` 可重试提示）与 401/成功（完成退出）；`browser-context.ts` 不再将 `TimeoutError` 误转为 `AbortError`；`api-client.ts` 保留 `AbortError`。
3. **重复副本清理与 CORS 契约**：已删除 `apps/api/src/modules/team/team-member.store.ts`，唯一测试夹具引用切至 `@lingshu/core-domains/org`，并同步收紧 `scripts/constraints/governance-baseline.json`；`apps/api/src/app.ts` 的 CORS 配置显式暴露 `x-merchant-context`。
4. **SSE 退出收敛与 UI 双门禁**：`sse-stream.ts` 补齐 `|| !current()` 避免退出/切身份后多余退避；`context-boundary.tsx` 补齐 `aria-live="polite"`、`<Heading level={1}>`、`<Link to="/settings/stores">` 并按角色区分零店引导文案。
5. **939 静态门禁（AC-07 `M1`）与真机全量回归**：`scripts/constraints/governance.mjs` 新增 `M1` 规则及正反例单测，`pnpm check:constraints` 全量通过（SQL: 49, TS: 1427, UI: 588；单测 27/27，零陈旧基线）。真实 PG + Redis 上 `org-unlimited.pg-redis.integration.test.ts`（1/1）、`merchant-workbench-approvals.pg-redis.integration.test.ts`（6/6）与 `browser.mts`（TC-01~TC-06 与 CORS `exposedHeaders` 校验）全部通过，甲/乙测试租户与 Redis 键 0 残留。详见 [`test/TEST_PLAN.md`](../test/TEST_PLAN.md)。

## 2. L4 三位独立评审者终审结论

| 评审者 | 视角 | 结论 | 关键核查点 | 非阻断 P2 提示 |
|---|---|---|---|---|
| 独立评审者 1 | 前端 SSE 与会话边界 | **通过** | `sse-stream.ts:162,165` 阻止退出后误退避；`browser-context.ts` 公开路由与 `TimeoutError` 无回退；`context-boundary.tsx` UI 控件与缓存隔离完备 | `sleepWithAbort` 未监听 `lifetime.signal`（唤醒后外层 `while` 立即退出，无请求发出） |
| 独立评审者 2 | 后端重复副本与 CORS 契约 | **通过** | `apps/api/src/modules/team/team-member.store.ts` 已删除；测试夹具已对齐 `@lingshu/core-domains/org`；`app.ts:1122-1126` 显式配置 `exposedHeaders: [MERCHANT_CONTEXT_HEADER]`；基线已收紧 | `team-member.in-memory.store.ts:13-14` 冗余相对路径可顺手简化 |
| 独立评审者 3 | TC-06 回归与 AC 闭环 | **通过** | `browser.mts` 换号零取消请求监控、乙越权审批/撤销甲申请与邀请返 403/404、CORS 头校验、`TEST_PLAN.md` 证据与清理记录均完备 | `browser.mts` 请求监听可由 `page.on` 扩至 `context.on` 同步覆盖副标签 |
