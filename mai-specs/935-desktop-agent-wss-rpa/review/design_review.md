# 935 技术方案设计评审报告（L4 独立三方审查）

> Feature：935 (`935-desktop-agent-wss-rpa`) | 有效需求来源：[PRD 产品规格](../spec/PRD.md)（2026-12-20 审定版）
> 待审文档：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（v3） | [CODE_DESIGN.md](../design/CODE_DESIGN.md)（v3） | [TECH_DESIGN.html](../design/TECH_DESIGN.html)
> 代码基线：`main @ a1bc437` | 风险分级：**L4**（设备签名凭证鉴权、跨实例 WSS 网关、多租户隔离、Brain–Hands 核心执行协议）
> 最新复评日期：2026-12-20（第 3 轮） | 当前总体结论：**通过（3 位 L4 独立评审者一致裁决通过；0 项 P0、0 项 P1、4 项实施期 P2 顺带收口提示；可进入 T1–T8 实施阶段，建议同步安排 `my-create-test-plan` 补齐端到端业务验收矩阵）**

[返回需求简报](../BRIEF.md)

---

## 1. 第 3 轮（v3）总体结论与评审分工

### 1.1 总体结论
- **结论**：**通过**（P0 = 0、P1 = 0、P2 = 4，另有 1 项 HTML 文案残留 R3-P2-2 已在复评收尾顺手修毕）。
- **核心依据**：
  - 第 2 轮实证的 **4 项 P0**（`R2-P0-1` `open_desktop` 4 处签名/卡构建错配、`R2-P0-2` `desktop_web_probe` `isReadOnly: true` 与 `ToolExecuteContext.isHeadless` 透传、`R2-P0-3` `claimSlotForDispatch` PG `SAVEPOINT` 防 `25P02` 及 `ManualReconcile → RETRY` 重试序号幂等键、`R2-P0-4` `downgradeHandsEntryToReconcileInTx` 仅收 `ledgerEntryId` 固定先 Turn 后 Ledger 锁序防 `40P01` 并放行 `PAUSED` Turn）、**5 项 P1**（`DEVICE_PRESIGN` 防商家越权伪造存证、RPC 回执透传 `SOCKET_NOT_FOUND`、`desktopOfflineQueued` 标记防 962 积压误核实、`sendCancel` 拦 `RECONCILE_REQUIRED` + 取消 `QUEUED_OFFLINE` 唤醒 Turn、包导出与错误码透传）及 **3 项 P2**（`desktop-stage.tsx` 路径与 `HitlApprovalResolvedStateSchema.optional()`、60s `pair_ticket` / `updateWaitDeadlineIfWaiting` / 心跳原子 Lua、`@fastify/websocket ^11.x` 与可注入 `ScreenshotCompressor`）均已在 `TECH_DESIGN.md`（v3）、`CODE_DESIGN.md`（v3）与 `TECH_DESIGN.html` 中 100% 闭环。
  - 3 位独立 `architecture-review` 评审者对照真实源码逐项反证复核，**全票裁决通过**，未发现任何新引入的 P0/P1 阻断。

### 1.2 第 3 轮 L4 独立评审者分工与裁决记录

| 评审职责 | 实际执行者 | 审查重点 | 本维度结论 | 关键裁决 |
|---|---|---|---|---|
| **独立评审者 #1** | `architecture-review`（`a3395fcc`） | 业务契约、权限配额、980 合规前置、993 存证隔离与双 UI 门禁 | **通过** | 0 P0 / 0 P1 / 0 P2；确认 `R2-P0-1/2`、`R2-P1-1`、`R2-P2-1` 全闭环，核验 `FORBIDDEN_PRIVILEGE_KEYS` 不误伤服务端只读卡片字段、双 UI 门禁完整落位 |
| **独立评审者 #2** | `architecture-review`（`126d2fa0`） | 多租户隔离、鉴权安全、分布式并发、962 协同与故障恢复 | **通过** | 0 P0 / 0 P1 / 2 P2；确认 `R2-P0-3/4`、`R2-P1-2/3/4`、`R2-P2-2` 全闭环；核验 `step-loop-tools.ts` 与 `turn-recovery-signals.ts` 完整透传 `evidenceRefs`；给出 2 项实施期边界加固提示 |
| **独立评审者 #3** | `architecture-review`（`a4b24790`） | 架构复用、真实代码/包契约、Electron/Playwright 可行性、HTML 一致性与测试 | **通过** | 0 P0 / 0 P1 / 3 P2；确认 `R2-P1-5`、`R2-P2-3` 全闭环；给出 2 项实施期依赖/任务顺序提示及 1 项 HTML 文案残留（已即时修毕） |
| **主审复核** | 主编排者 | 汇总三方独立裁决、验证 HTML 修复、收敛实施期注意事项 | **通过** | 准予进入实施；以下 4 项 P2 在 T1–T5 编码期按清单顺带落实即可 |

---

## 2. 第 3 轮（v3）实施期 P2 注意事项（不阻断放行，T1–T5 编码期顺带收口）

| 编号 | 归属任务 | 摘要与真实源码证据 | 编码期最小执行动作 |
|---|---|---|---|
| **R3-P2-1** | **T1 / T3 / T4** | `apps/job-worker/package.json` 与 `packages/core-domains/package.json` 未直引 `ioredis`；`packages/db/src/client.ts:46` 真实类型为 `LingShuDb`（非 `DbPool`）；`packages/shared/src/errors.ts:245` 要求 `AppErrorOptions.code` 为合法 `ErrorCode` | 1）T3/T4 中 `desktop-status.adapter.ts` 与 `desktop-sweeper.handler.ts` 使用结构化窄接口或 `RedisHandle['client']`，DB 类型对齐 `LingShuDb`；<br>2）T1 在 `errors.ts` 一并补齐 `DESKTOP_PAUSED` / `DESKTOP_SLOT_BUSY` / `DESKTOP_REJECTED` / `DESKTOP_QUOTA_EXCEEDED`。 |
| **R3-P2-2** | **T2 / T3** | `packages/db/src/repositories/agent-turn-control.repo.ts:230-248` 中 `markWaitingForReconcile` 当前未清空 `pausedAt`，而 `agent-signal.repo.ts:171` 见 `pausedAt !== null` 会跳过唤醒 | 实施 `PAUSED` Turn 降级时，同步在 `agent-turn-control.repo.ts` 的 `markWaitingForReconcile` 中补上 `pausedAt: null`。 |
| **R3-P2-3** | **T2 / T3** | 多次 `ManualReconcile → RETRY` 场景与 24h 离线过期窗口边界加固 | 1）`claimSlotForDispatch` 在 `input.ledgerEntryId` 非空时按 `(tenantId, ledgerEntryId)` 查最新记录（防漏判已完成或活跃的 `:rN` 行）；<br>2）`dispatchNextQueuedForDevice` 检索 `QUEUED_OFFLINE` 时显式附加 `queued_expires_at > now`。 |
| **R3-P2-4** | **T4 / T5** | `TECH_DESIGN.md` T4 提及在 `apps/agent-worker/src/worker-app.ts` 装配 `createOpenDesktopCardBuilders`，但该函数在 T5 随 `open-desktop.pack.ts` 新增 | 实施时将 `createOpenDesktopCardBuilders` 的 `worker-app.ts` 装配归入 T5，T4 仅替换 `desktopStatusPort` 与装配 `createRedisDesktopHandsGateway`。 |

> 注：评审者 #3 检出的 `TECH_DESIGN.html` 2 处 v2 文案残留（`Redis (路由/PubSub/锁)` 与 `v2 修订版`）已在第 3 轮收尾同步修正。

---

## 3. 业务测试计划缺口提示

- 本方案涉及跨实例 WSS 路由与闪断切实例、24h 离线待领队列与 962 两阶段超时协同、Electron 指纹浏览器人工接管续跑与 993 存证闭环 3 条高风险异步链路，建议在进入实现或联调前由编排者安排 `my-create-test-plan` 补齐 `AC-01 ~ AC-06` 端到端业务验收矩阵。

---

## 4. 历史轮次问题追踪归档

### 4.1 第 2 轮（v2 → v3，已全部闭环）
- **第 2 轮独立评审者**：`6bfb55c0`（#1，需要修改）、`7791eb08`（#2，需要修改）、`c94cc6d8`（#3，有条件通过）。
- **已彻底关闭（12/12）**：
  - **P0（4/4）**：`R2-P0-1`（`open_desktop` 4 处签名与自定义确认卡契约）、`R2-P0-2`（`ToolExecuteContext.isHeadless` 透传与 `desktop_web_probe` `isReadOnly: true`）、`R2-P0-3`（`claimSlotForDispatch` `SAVEPOINT` 防 `25P02` + `RETRY` 重试序号幂等键）、`R2-P0-4`（`downgradeHandsEntryToReconcileInTx` 先 Turn 后 Ledger 锁序防 `40P01` + 放行 `PAUSED` Turn）。
  - **P1（5/5）**：`R2-P1-1`（`DEVICE_PRESIGN` 隔离）、`R2-P1-2`（RPC 透传 `errorCode`）、`R2-P1-3`（`desktopOfflineQueued` 防 962 积压误核实）、`R2-P1-4`（`sendCancel` 拦 `RECONCILE_REQUIRED` + 取消 `QUEUED_OFFLINE` 唤醒 Turn）、`R2-P1-5`（`ioredis` / `ErrorCode` / `agent-ops` 导出 / `ack.errorCode` 透传）。
  - **P2（3/3）**：`R2-P2-1`（`desktop-stage.tsx` / `HitlApprovalResolvedStateSchema` / SSE 兜底）、`R2-P2-2`（`pair_ticket` 60s / `updateWaitDeadlineIfWaiting` / 心跳原子 Lua）、`R2-P2-3`（`@fastify/websocket ^11.x` / 可注入 `ScreenshotCompressor`）。

### 4.2 第 1 轮（v1 → v2，已全部闭环）
- **第 1 轮独立评审者**：`3a1a3696` / `d6eb458d` / `18eb7f1d`（9 P0 / 8 P1 / 3 P2 及 3 项负责人决策）。
- **负责人已确认（3/3）**：① 批准新增 `@fastify/websocket`、`electron`、`playwright-core`；② 知乎合规走 `GENERAL` + `scene`；③ 放宽 `MERCHANT_DEEP_LINK_REGISTRY.settings_desktop` 登录只读可见。
- 全部 P0/P1/P2 已于 v2/v3 闭环。
