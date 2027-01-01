# 业务测试计划：Agent 核心大文件模块化拆分与下游计费前置性治理

> Feature：895 | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | 架构设计：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 状态：已就绪

[返回需求简报](../BRIEF.md)

## 1. 测试范围与复用策略

- **复用既有测试套件**：
  - `packages/core-domains`：`legal` / `geo` / `viral` 域单测与真机集成测试
  - `packages/agent-runtime`：`tool-plane` 与执行引擎单测
  - `apps/agent-worker`：`specialist-pack-bindings.test.ts` 与系统能力包单测
  - `apps/api`：Agent 会话快照、HITL 审批、追爆、GEO、法务真机 PG + Redis 集成测试
  - `packages/ui`：`orchestrator-write-cards.test.tsx` 等 A2UI 组件测试
  - 全仓静态门禁：`pnpm check:constraints`（30/30 + UI 规范）
- **本次需补齐的验证缺口（全部转化为自动化单测与真机集成测试）**：

## 2. 验收用例清单

| 用例 ID | 关联 AC | 场景与输入 | 预期结果（可判定） | 验证层级 |
| --- | --- | --- | --- | --- |
| TC-01 | AC-01 | 余额不足 / `FROZEN` 租户调用 `legalAuthority.searchLaws` 与 `contractDiff.createDiff`（传 `v1FileIds`） | 返回 402/403，且 `invoker.invoke` 与 `fileStorage.downloadFileBuffer` 调用次数均为 0 | 单元测试 |
| TC-02 | AC-02 | 正式版租户调用 `geoProbe.coldStartDiagnose` / `triggerProbe(CLOUD_LIGHT)`：正常完成、部分词失败、全部搜索失败/抛错 | 外部搜索前落地真实 Hold；正常按实际成功词数 `settleCommit`；0 词成功或异常 100% `releaseHold(forceCancel: true)`；`TRIAL` 首诊跳过 Hold | 单元测试 + 真机集成 |
| TC-03 | AC-02 | 存在退款暂停桶（总余额够但可用净额不足）调用 `geoSyndicate.generateDraft` | 传入完整 `ctx`，拦截返回 402 | 单元测试 |
| TC-04 | AC-03 | 账户 `FROZEN` / 暂停桶不足时调用 `createViralCreditGateAdapter`；`feedAndDeconstruct` 与 `generateDrafts` 外部 AI 抛错；`prepareRenderJob` 落库失败及并发幂等重放；`retryDeconstructTask` 连续两次重试与余额不足 | 1) `FROZEN` 抛 403；2) AI 失败释放 Hold（0 扣分）；3) `prepareRenderJob` 落库失败且无已绑定记录时释放 Hold，并发命中既有记录时不误删获胜者 Hold；4) `retryDeconstructTask` 余额不足拦截，连续两次重试各自独立计费 | 单元测试 + 真机集成 |
| TC-05 | AC-04 | 校验 `viral_submit_or_publish` `ToolSpec` 及 `store_operator` 角色权限判定 | `delegatable === true` 且 `requiredPermission === 'content.publish'`，运营专员可进入委派审批流 | 单元测试 |
| TC-06 | AC-05 | `HitlApprovalCard` 点击批准/驳回收到 `{ conflictSynced: true }` | 不展示红色错误条，展示中性同步提示「该审批已被其他成员处理，正在同步最新状态…」，所有按钮禁用（含 `plain` 模式），外部 `resolved` 到来后自动收敛 | UI 组件测试 + `web-design-guidelines` 离线审计 |
| TC-07 | AC-06 | 4 个核心大文件拆分后全仓构建、静态门禁与真机 PG 16 + Redis 7 回归 | 4 主文件 ≤ 380 行、受影响包 `typecheck` & `build` 0 报错、`pnpm check:constraints` 全绿、真机测试通过且测试数据零残留 | 构建 + 门禁 + 真机集成 |
