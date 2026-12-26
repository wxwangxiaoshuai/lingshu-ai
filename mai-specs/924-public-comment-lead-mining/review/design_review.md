# Feature 924 技术方案评审报告（复评）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)
> 有效需求来源：[PRD.md](../spec/PRD.md)（[BRIEF.md](../BRIEF.md) / [交互原型](../spec/prototype/index.html)）
> 代码基线：`main @ e6baba5` | 初评日期：2026-12-26 | 复评日期：2026-12-26 | 评审结论：**通过**

---

## 1. 总体结论与依据

**结论：通过（初评全部 3 项 P0 阻断、3 项 P1 重要缺口与 1 项 P2 建议均已完整修复并对照真实代码基线复核闭环，无新增阻断项，可进入编码实施）**

### 复评总体评价

修订后的方案与代码设计附录已彻底消除初评识别的时序竞态、跨模块契约缺口、权限 SSOT 漂移、946 异步终态未闭环、`prefill_reply` 同步等待通道缺失及 BR-04 预检顺序倒置问题，同时做了一项有效的架构减法（主链路移除 `desktop_present_comment_radar` 二次 LLM 往返，由 `job-worker` 结算后参照 925 D-03 模式服务端确定性写入 `a2ui/surface`），显著降低端到端 P90 延迟。

### 本次评审覆盖与未覆盖范围

- **已核验**：初评 F-01 ~ F-07 全部修订落点（`TECH_DESIGN.md` 与 `CODE_DESIGN.md`）、`desktop-wss-handlers.ts` 终态与 Turn 唤醒流、`packages/core-domains/src/lead/ports.ts` & `lead-ingest.service.ts`、`packages/shared/src/permissions.ts`、`packages/shared/src/tenant.ts`（`RedisKeys`）、`packages/shared/src/proactive-routine-labels.ts`、`proactive-routine.executor.ts`、`desktop-slot-selector.ts` & `desktop.ts`（确认 `wechat_channels` 已在 `DESKTOP_PLATFORMS` 中）、UI/A2UI 门禁（`12-ui-gate.md` 与 `a2ui-actions.ts`）。
- **未核验（留待实施/联调）**：四大平台真实网页评论 JSON 接口路径与 DOM 选择器稳定性、外网真机风控频率及端到端 P90 时延（NFR-01）。

---

## 2. 历史发现复核台账（F-01 ~ F-07）

| 编号 | 原级别 | 主题 | 复核状态 | 复核依据（修订落点） |
|---|---|---|---|---|
| F-01 | P0 | 手动巡检异步结算与 Agent Turn 唤醒存在确定性时序竞态 | **已解决** | `TECH_DESIGN.md §1.2 / §1.3 / §2.1.2 流 A / §2.1.3` 与 `CODE_DESIGN.md §4`：明确 `desktop-wss-handlers.ts` 对 `comments.scan` 延迟 Turn 唤醒，仅落终态、触发风控冷却并投递 `comment-scan-settled`；由 `job-worker` 完成结算与异常兜底后参照 925 D-03 写入折叠步骤轨 + `a2ui/surface(comment_lead_radar)` 再 `signalTurn` + 唤醒 Turn，且移除冗余的 `desktop_present_comment_radar` Tool。 |
| F-02 | P0 | 944 入池契约缺口与批量自动交接雪崩风险 | **已解决** | `TECH_DESIGN.md §2.3.3 / §5 T2` 与 `CODE_DESIGN.md §4.1`：在 T2 扩展 `IngestLeadInput.initialStatus?: 'NEW' \| 'CONTACTING'` 与 `LeadIngestPort.appendTouchpointToLead(tx, tenantId, input)`；明确所有评论入池显式传 `autoHandoff: false`；缺失 `externalAccountId` 时以 `contactNote: "${platformLabel}评论者：${authorNickname}"` 兜底。 |
| F-03 | P0 | 路由权限码与角色名与真实 SSOT 不一致 | **已解决** | `TECH_DESIGN.md §2.1.3`：全部权限码与角色名已严格对齐 `packages/shared/src/permissions.ts`（`lead.view`、`lead.follow`、`workspace.chat`、`desktop.operate`、`agent.config.manage`、`tenant_owner`、`store_manager`、`store_operator`）；`PUT .../reply-mode` 切 `DESKTOP_PREFILL` 限 `tenant_owner`/`store_manager`，`POST .../prefill-reply` 与 `desktop_comments_scan` 校验 `workspace.chat` + `lead.follow`（不误挡运营专员，符合 US-03/BR-08）。 |
| F-04 | P1 | 946 `PUBLIC_COMMENT_PATROL` 多账号配置与异步 `runId` 终态未闭环 | **已解决** | `TECH_DESIGN.md §2.1.1 / §2.1.2 流 B / §2.1.3 / §2.3.4` 与 `CODE_DESIGN.md §1`：`comment_scan_batches` 新增 `routine_run_id` 及索引 `idx_comment_scan_batches_tenant_routine_run`；`comment_mining_preferences` 新增 `patrol_slot_ids_json` 及配置接口 `PUT .../preferences/patrol-slots`（校验 `PRO ≤ 2` / `ENTERPRISE ≤ 10`）；`proactive-routine.executor.ts` 返回 `ASYNC_DISPATCHED`，由 `comment-scan-settled` 与超时回收任务调用 `finalizeCommentPatrolRun` 齐备汇总 `finishRun` 并推送 1 条合并播报（0 意向静默）。 |
| F-05 | P1 | `comments.prefill_reply` 同步短超时（15s）等待机制缺少协议设计 | **已解决** | `TECH_DESIGN.md §2.1.2 流 C / §2.1.3 / §5 T1` 与 `CODE_DESIGN.md §4.1`：在 `packages/shared/src/tenant.ts` 登记 `RedisKeys.desktopExecDoneChannel(tenantId, executionId)`；HTTP 路由先探在线槽位（离线 0ms 直接回退），在线时先订阅频道再下发 WSS，15s 超时 `Promise.race` 零轮询返回，`finally` 释放订阅；WSS 终态发布回执且不 `signalTurn`。 |
| F-06 | P1 | `precheckAndDispatchScan` 顺序违背 BR-04，且 `DesktopSlotSelector` 策略未明确 | **已解决** | `TECH_DESIGN.md §1.1 / §2.1.2 流 A / §2.3.4` 与 `CODE_DESIGN.md §4`：已重排为 `域名/视频号边界 → 门店冻结 → 零设备冷启动判定(仅 MANUAL) → 套餐频次预检(排除 FAILED) → 积分余额只读预检(>=50) → DesktopSlotSelector(purpose='comment_scan') 选槽`；T2 明确 `comment_scan` 覆盖 `douyin/xiaohongshu/zhihu/wechat_channels` 四平台选槽。 |
| F-07 | P2 | `TRIAL` 升级解锁、失败计次与共享标签补全 | **已解决** | `TECH_DESIGN.md §2.1.1 / §2.1.3 / §2.3.3 / §2.3.5 / §5 T1` 与 `CODE_DESIGN.md §4 / §6`：锁定态按实时套餐 `currentPlanCode === 'TRIAL' && item.isLockedByPlan` 动态计算且锁定态服务端置空话术/脱敏昵称；`countQuotaUsage` 明确排除 `FAILED` 并增 10 分钟超时 `RUNNING` 批次回收；T1 已补列 `proactive-routine-labels.ts`；UI 门禁明确 `LeadCenterPage.tsx` 胶囊禁原生 `<button>` 及外链 `<a>` 焦点环与 `aria-label`。 |

---

## 3. 复评补充提醒（P2 · 实施期注意，不阻断通过）

- **F-08（P2 · 实施建议）**：`CODE_DESIGN.md §4.1` 中 `dispatchAndWaitPrefillReply` 为单次 15s 等待创建临时 pubsub 连接，实施 T4 时请确保优先复用进程级 `EventEmitter` + 共享 Redis pubsub 订阅连接（或严格控制并发并在 `finally` 中 `unsubscribe` + `disconnect`），防止高频点击预填时瞬时 Redis 连接数膨胀。

---

## 4. 范围与变更分级确认

- **本次实施范围（T1 ~ T5）**：全部对齐 `TECH_DESIGN.md §5`，无新增范围外扩建。
- **已采纳的架构减法**：移除主链路 `desktop_present_comment_radar` Tool，由 `job-worker` 结算后直接服务端写入 `a2ui/surface`（减少 1 次 LLM 往返）。
- **保持现状**：3 张独立轻表 + 零存量表改列、30 条/批 AI 结构化调用 + 确定性防吞评前置 + 980 双检、风控部分保底 + 物理零发送按钮红线、居中 Modal（零 Drawer）与四类 A2UI 动作收敛。

---

## 5. 业务测试缺口回传

- **缺口**：Feature 924 尚未建立 `test/TEST_PLAN.md`。
- **关键未覆盖业务链路**：
  1. 桌面端 `comments.scan` 延迟唤醒 + `job-worker` 结算写入 `a2ui/surface` 折叠步骤轨 → 雷达卡平滑切换端到端时序（AC-01/09）；
  2. 946 `PUBLIC_COMMENT_PATROL` 多账号（含部分离线进 24h 待领队列）齐备汇总 1 条合并播报、0 意向静默及连续 3 次余额不足自动暂停（AC-07）；
  3. `TRIAL` 同行尝鲜 6 条 A 级露 3 锁 3 → 付费升级后回看动态解锁并入池（AC-08）；
  4. `comments.prefill_reply` 15s 超时/离线 0ms 回退 `LIGHT_COPY`（AC-04）与 927 侧边栏 7 天昵称软归因合并（AC-05）。
- **建议动作**：方案已评审通过，建议在启动编码实现（`my-implement-code`）前或并行由编排者调用 `my-create-test-plan` 补齐 924 业务验收用例。
