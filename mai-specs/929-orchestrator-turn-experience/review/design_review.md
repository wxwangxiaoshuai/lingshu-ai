# 929: AI 总管家对话体验与审批续跑修复 技术方案评审报告

> Feature：929 | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 有效需求来源：[PRD.md](../spec/PRD.md)（[BRIEF.md](../BRIEF.md)） | 代码基线：`main@d306437` | 复评日期：2026-12-24（首轮：2026-12-23；二轮：2026-12-24；三轮：2026-12-24） | 风险：L4

## 1. 总体结论（第三轮复评）

**结论：有条件通过。** 第二轮两项 P0 阻断（R2-01、R2-02）与主体 P1 均已闭环，**已无 P0 阻断项**；满足下方 4 项明确的小范围 P1 条件（R3-01～R3-04，均可在实施对应任务 T1/T2/T3/T4 时同步落实并通过单测/验收验证）后即可进入实施，无需再次打回重写方案。

第三轮修订收口扎实：
1. **R2-01（原 P0）已闭合**：全部 12 张审批卡 `.strict()` Schema（`Wecom*Confirm`、`GeoAnchorSync`/`GeoPublishApproval`、`temp_hire_confirm`、`KbChunkEditConfirm`、`ViralDraftCard` `hitl_*` 兼容）、`formatConvergedResolvedState` 异构映射、`CardStateEventKind`（补 5 枚举）、`HitlCustomCardResult.cardKind`（补 6 枚举）及 `applyCardStateEvent` `cardKind === 'hitl_approval'` 兜底均已对齐真实源码。
2. **R2-02（原 P0）主路径已闭合**：邀请回执复制升级为白名单 `DIRECT_API`（`team.copy_invite_link`），严格遵守 `a2ui-patterns.md` §5.1「`LOCAL_UI` 零网络请求」铁律；客户端不持有明文链接；复用现有 `GET /api/v1/merchant/team/invites`（`team.manage` 实时鉴权且全量返回无 50 条截断）与 `GET /sessions/:id` 仅判 200 可读性，彻底消除历史翻页误杀且不新增 HTTP 路径。
3. **R2-04～R2-08、R2-09 均已主体闭合**：`sys_wecom_prepare_handback` 补 `checkpointRefExtra.targetStoreId` 与 `beforeHitlGuard`；`assertStoreExecutable` 复用 `turn-poller.ts:261-305` fencing 早退落 `STORE_FROZEN` / `runId: null`；`acquireKbIngestSlot` 与 `versionLock` 共用 4 小时上限；`updateChunk` 查 `kb_chunk_assets` 按模态分流且同步遇 429 快速返回；`a2ui.surface` 3 条分支统一 `{ message, turnId }` 信封并按实时读者重算 `canDecide`；PRD §7、AC-14/15 硬否证断言、`afterAll` 清理清单与任务依赖（T1→T4b→T4）均已补齐。
4. **基线门禁**：`pnpm check:constraints` 在 `main@d306437` 全绿（SQL: 60, TS: 1729, UI: 684；30/30 门禁单测通过；UI 规范校验通过）。

**本次重点**：复核 R2-01～R2-09 在真实源码 `main@d306437` 下的闭环质量，排查 `DIRECT_API` 前端反馈契约、12 卡注册层/跨会话回放遗漏、无 `storeId` 入参工具的跨店渐进授权时序，以及任务文件清单准确性。  
**未覆盖**：未跑真机 PG/Redis 与双窗口实测；未做原型像素验收与 `web-design-guidelines` 逐行审计（留待实现与代码评审）；本轮评审未修改 PRD、技术方案、源码或 `BRIEF.md`。

### L4 独立评审（第三轮）

| 职责 | 执行者 | 建议结论 | 主审裁决 |
|---|---|---|---|
| 权限、凭证安全、多租户/门店隔离与审批恢复 | 独立 architecture-review #1 | 有条件通过 | 全部采纳。主审核实：`team.copy_invite_link` 需校验 `status === 'ACTIVE'` + 错误 `throw` + 1.5s 复制反馈 + `allowedActionKinds` 补 `'DIRECT_API'`（R3-01 P1）；`sys_wecom_prepare_handback` 无 `storeId` 入参，在 `customCardBuilder` 前查 `findProgressiveTrust` 仍可跨店绕过（R3-03 P1） |
| 架构复用、12 卡 Schema、审核模态与前端 SSE/UI 契约 | 独立 architecture-review #2 | 有条件通过 | 全部采纳。与 #1 独立交叉命中 R3-01；补齐 12 卡注册层 `canDecide` 透传、`KbChunkEditConfirmCard` 消费及 `referencedApprovalIds` 仍硬编码 5 卡的缺口（R3-02 P1）与 4 卡收敛态色调/文案（R3-05 P2） |
| 测试可信度、AC 可判定性与源码事实交叉核验 | 独立 architecture-review #3 | 有条件通过 | 全部采纳。与 #1/#2 三方交叉命中 R3-01；指出 T1/T2/T3 任务文件清单中 3 处不存在路径与 1 处 re-export 误指（R3-04 P1）及两项 P2 文案/表名细化 |

三位独立评审均建议**有条件通过**，无 P0 阻断项，所有条件均已对照 `main@d306437` 源码核实。

---

## 2. 第三轮通过条件（P1，须在实施对应任务时同步落实并验收）

### R3-01 P1 `team.copy_invite_link`（`DIRECT_API`）缺少 `ACTIVE` 校验、1.5s「已复制」态与错误 `throw` 契约，且 `system_op_confirm` 漏登记 `'DIRECT_API'`

- **证据**（三位独立评审交叉命中）：
  1. [`packages/core-domains/src/org/invite.service.ts:66-87`](../../../packages/core-domains/src/org/invite.service.ts#L66-L87)：`toInviteDto` 对已 `REVOKED` / `EXPIRED` 的邀请仍返回非空 `invitePath`，仅判 `!target?.invitePath` 会放行已撤销邀请。
  2. [`packages/ui/src/ai/liquid-action-button.tsx:287-315`](../../../packages/ui/src/ai/liquid-action-button.tsx#L287-L315)：`copied` 1.5s 状态（`✓ 已复制`）仅在 `LOCAL_UI` `op: 'copy'` 时触发，且仅在 `dispatch(action)` 抛异常时触发 `onError`；`CODE_DESIGN.md` §5 失败时 `return { ok: false }` 会被静默吞错。
  3. [`packages/ui/src/ai/a2ui-business-cards.tsx:504, 517-520`](../../../packages/ui/src/ai/a2ui-business-cards.tsx#L504)：`system_op_confirm` 注册的 `allowedActionKinds` 为 `['HITL_DECISION', 'LOCAL_UI', 'INSPECT_NAV']`，缺少 `'DIRECT_API'`。
- **触发**：老板复制有效邀请、复制已撤销邀请，或失权/撤共享后旧窗口点击复制。
- **反例**：有效复制成功后按钮不切换 `✓ 已复制`（违背 PRD COPY-05）；已撤销邀请仍能被复制；失权点击无错误提示。
- **落实条件（T3）**：
  1. `directApiHandlers['team.copy_invite_link']` 校验 `target.status === 'ACTIVE'`；所有失败分支统一 `toast.error(msg)` 并 `throw new Error(msg)`。
  2. `SystemOpConfirmCard` RECEIPT 模式（或 `LiquidActionButton`）在 `team.copy_invite_link` `onSuccess` 时切换 1.5s `✓ 已复制` 态，并在 `onError` 展示原位提示。
  3. 在 `packages/ui/src/ai/a2ui-business-cards.tsx` 为 `system_op_confirm` 的 `allowedActionKinds` 补齐 `'DIRECT_API'`。
- **验证方式**：T3 单测 + AC-04 真机双窗口验证（含已撤销邀请与失权点击）。

### R3-02 P1 12 卡收敛在 UI 注册层与跨会话审批 ID 收集处仍有 3 处遗漏

- **证据**：
  1. [`packages/ui/src/ai/a2ui-business-cards.tsx:254, 277, 485-491`](../../../packages/ui/src/ai/a2ui-business-cards.tsx#L254)：`hitl_approval` 与 `temp_hire_confirm` 直接透传上下文 `canDecide`，未优先取 `p.canDecide`；[`packages/ui/src/ai/kb-chunk-edit-confirm-card.tsx:27-38`](../../../packages/ui/src/ai/kb-chunk-edit-confirm-card.tsx#L27-L38) 未接收也未消费 `canDecide`、`cannotDecideReason`、`readonlyMode`。
  2. [`apps/api/src/modules/agent/agent-session-snapshot.service.ts:547-557`](../../../apps/api/src/modules/agent/agent-session-snapshot.service.ts#L547-L557)：`projectWindowMessages` 收集跨会话引用审批单 `referencedApprovalIds` 仍硬编码扫描原 5 张卡，未改用 `HITL_CONVERGEABLE_CARD_COMPONENTS`。
- **触发**：共享会话中无权用户查看 `kb_chunk_edit_confirm` / `hitl_approval` / `temp_hire_confirm`，或会话中跨会话引用 7 张新增审批卡后刷新回放。
- **反例**：服务端已下发 `canDecide: false`，`KbChunkEditConfirmCard` 仍渲染可点击确认按钮；跨会话引用的 `wecom_code_confirm` 审批单未进入 `referencedApprovalIds` 导致回放未收敛。
- **落实条件（T4）**：
  1. `a2ui-business-cards.tsx` 对 `hitl_approval`、`temp_hire_confirm`、`kb_chunk_edit_confirm` 统一 `typeof p.canDecide === 'boolean' ? p.canDecide : canDecide` 并透传 `cannotDecideReason`/`readonlyMode`；`KbChunkEditConfirmCard` 补齐消费逻辑。
  2. `agent-session-snapshot.service.ts:547-557` 改用 `HITL_CONVERGEABLE_CARD_COMPONENTS.has(c.component)` 收集 `referencedApprovalIds`。
- **验证方式**：T4 卡片与快照回放单测（覆盖无权 `canDecide: false` 与跨会话引用 7 卡回放）。

### R3-03 P1 `sys_wecom_prepare_handback` 入参无 `storeId`，在 `customCardBuilder` 前查渐进授权仍可跨店绕过

- **证据**：[`apps/agent-worker/src/system-packs/sys-wecom.pack.ts:171-177`](../../../apps/agent-worker/src/system-packs/sys-wecom.pack.ts#L171-L177)（`L2_INLINE_CONFIRM`，入参无 `storeId`）；[`packages/agent-runtime/src/adapters/db-hitl-gate.ts:227-238, 255-282`](../../../packages/agent-runtime/src/adapters/db-hitl-gate.ts#L227-L238)（`findProgressiveTrust` 早于 `customCardBuilder`）。
- **触发**：老板在总店会话（总店已开启 `sys_wecom_prepare_handback` 渐进授权）中点名二店企微会话交回 AI 托管。
- **反例**：`findProgressiveTrust` 执行时尚无 `checkpointRefExtra.targetStoreId`，回落 `ctx.storeId`（总店）命中自动授权直接放行，跳过审批卡直接在二店生效。
- **落实条件（T1）**：在 `db-hitl-gate.ts` 中，对无 `rawArgs.storeId` 但存在 `customCardBuilder` 的 `STORE_TARGETED_HITL_TOOLS`（或统一先运行 `customCardBuilder` 而不落库，仅在未命中 `ALLOW` 时落库审批单），用包含 `checkpointRefExtra.targetStoreId` 的完整 `resolvedStoreId` 判定 `isCrossStoreTarget` 并查询 `findProgressiveTrust`。
- **验证方式**：T1 新增「总店已开启渐进授权 + 跨店点名二店企微会话不绕过审批」单测/集成断言。

### R3-04 P1 `TECH_DESIGN.md` §5 任务文件清单存在 3 处不存在路径与 1 处 re-export 误指

- **证据**：
  - T2 所列 `packages/db/src/schema/team.ts` 不存在（真实表 `teamInvites` 在 `packages/db/src/schema/tenant.ts`，且需同步改 `packages/db/src/repositories/team-invite.repository.ts` 与 `packages/core-domains/src/org/domain/team.types.ts`）；
  - T2 所列 `apps/api/src/modules/team/invite.service.ts` 仅为 re-export，真实实现为 `packages/core-domains/src/org/invite.service.ts`；
  - T1 所列 `apps/agent-worker/src/tools/builtin-tools.ts` 与 T3 所列 `packages/agent-runtime/src/tools/read-attachment.tool.ts` 不存在。
- **落实条件（T1/T2/T3 启动前）**：实施 T1/T2/T3 时以仓库真实路径为准（T2 落 `packages/db/src/schema/tenant.ts`、`packages/db/src/repositories/team-invite.repository.ts`、`packages/core-domains/src/org/invite.service.ts`、`packages/core-domains/src/org/domain/team.types.ts`；T1/T3 定位 `kb_search` 注册点与 `read_attachment` 真实文件）。

### R3-05 P2 顺手优化项（不阻断，建议在对应任务顺手补齐）

1. **4 张新增审批卡收敛态视觉一致（T6）**：`geo-anchor-sync-card.tsx`、`geo-publish-approval-card.tsx`、`geo-multi-syndicate-card.tsx`、`a2ui-viral-cards.tsx` 补齐 `convergedTone`（驳回/过期/取消非绿勾）、新增枚举中文文案与 `cannotDecideReason` 展示。
2. **清理清单与文档细化**：编写测试计划/夹具时将 `geo_*`/`wecom_*` 通配符展开为实际触达精确表名，配合 `deleteCapabilityTestFixtures` 与 `cleanupViralTestTenantFixtures(..., { includeRelatedTenantData: true })` 逐表断言归零；顺手修正 `TECH_DESIGN.md` §3 风险表第 4 行文案残余与 `CODE_DESIGN.md` §4 `projectInviteSurface` 示意第 3 参。

---

## 3. 第二轮与首轮发现复核状态

| 编号 | 原问题 | 第三轮复核状态 | 复核依据 |
|---|---|---|---|
| **R2-01 P0** | 12 张审批卡 `.strict()` Schema、异构 `resolvedState` 与 `CardStateEventKind` 冲突 | **已解决**（附 R3-02 P1 实施补丁） | 12 卡 Schema、`formatConvergedResolvedState`、`CardStateEventKind`、`HitlCustomCardResult.cardKind` 与 `hitl_approval` 兜底均已与源码对齐 |
| **R2-02 P0** | `onInviteCopy` 违背 `LOCAL_UI` 零网络请求且 50 条窗口误杀历史页 | **已解决**（附 R3-01 P1 实施补丁） | 升级为 `DIRECT_API`（`team.copy_invite_link`），复用 `GET /team/invites` 全量列表与会话 200 校验，零新增 HTTP 路径、零明文缓存 |
| **R2-03 P1** | `findProgressiveTrust` 跨店可绕过审批 | **13/14 已解决**（附 R3-03 P1） | 13 个含 `storeId` 入参工具已拦截；`sys_wecom_prepare_handback` 纳入 R3-03 在 T1 补齐 |
| **R2-04 P1** | `sys_wecom_prepare_handback` 漏 `storeId` 与 `assertStoreExecutable` 早退缺口 | **已解决** | `checkpointRefExtra.targetStoreId` + `beforeHitlGuard` + `turn-poller.ts:261-305` fencing 早退落 `STORE_FROZEN` / `runId: null` |
| **R2-05 P1** | `acquireKbIngestSlot` 2 小时上限漏同步 | **已解决** | 与 `versionLock` 共用 `KB_INGEST_MAX_DURATION_MS = 14_400_000` 并入 T5 |
| **R2-06 P1** | `updateChunk` 带图口径矛盾 | **已解决** | 明确查 `kb_chunk_assets` 按模态分流，同步接口遇 429 快速返回不长等 |
| **R2-07 P1** | 实时 `a2ui.surface` 缺 `turnId` 信封与两挂起分支 | **已解决** | 3 条分支统一 `{ message, turnId }` 信封，前端兼容解包，且 `hitl-suspended` 实时重算 `canDecide` |
| **R2-08 P1** | AC-14/15 否证偏粗、`afterAll` 漏表、PRD §7 滞后与任务顺序 | **已解决**（附 R3-04 P1 路径勘误） | PRD §7、AC-14/15 硬否证、`afterAll` 清理清单与 T1→T4b→T4 依赖已补齐 |
| **R2-09 P2** | 确定性 `surfaceId`、实时 `canDecide`、`handback` 守卫、`let plan` / `AbortSignal.any` 等 | **已解决** | 全部合入 `TECH_DESIGN.md` 与 `CODE_DESIGN.md` |
| **F-01～F-10** | 首轮发现（2026-12-23） | **全部已闭环** | 经二轮与三轮交叉验证无回退 |

---

## 4. 需求到设计的对应（AC-01～AC-15）

| AC | 方案机制 | 第三轮判断 |
|---|---|---|
| AC-01 | D1 钉会话门店 + `STORE_FROZEN` 早退 + 跨店禁渐进授权 | **有条件通过**（T1 落实 R3-03） |
| AC-02 | D2 天数 × 24 传入 `expiresInHours` + 幂等键 | **通过** |
| AC-03 | D4 decide 回执 + 恢复补卡 + 30s `AbortSignal.any` 看门狗 + D9 幂等 | **通过** |
| AC-04 | D3/D8 全通道脱敏 + `DIRECT_API` `team.copy_invite_link` + Redis 唤醒回收 | **有条件通过**（T3 落实 R3-01） |
| AC-05 | `srf_plan_` → `sfc_plan_`，旧帧降级 | **通过** |
| AC-06～AC-09 | D11 单轮聚合（`a2ui.surface` 3 分支 `turnId` 信封）+ 5 态控制条 + 偏好草稿 | **通过** |
| AC-10 | D7 `kb_citations` + 居中 Modal | **通过** |
| AC-11 | D5 `candidateFilter` + 拆批 + 2000 字窗口 + 4h 双租约 + `updateChunk` 查图 | **通过** |
| AC-12～AC-13 | 第三批提示词与回归 | **通过**（实施阶段补 UI 审计） |
| AC-14 | D10 17 包内省 + 权限/预检/HITL + 14 工具门店归属 | **有条件通过**（T1 落实 R3-03） |
| AC-15 | D10 全量 A2UI 修复 + 12 卡 Schema/终态统一收口 + 脱敏 | **有条件通过**（T4 落实 R3-02） |

---

## 5. UI 与门禁核查

- **基线门禁**：`pnpm check:constraints` 在 `main@d306437` 全部通过（SQL: 60, TS: 1729, UI: 684；30/30 门禁单测通过；UI 规范校验通过）。
- **视觉、容器与五类动作**：`@lingshu/ui` 复用、零原生控件、零紫色、工作台零抽屉、五类动作红线全部合规（邀请复制已迁入白名单 `DIRECT_API`，`LOCAL_UI` 保持零网络请求；T3 须按 R3-01 为 `system_op_confirm` 补齐 `allowedActionKinds: [..., 'DIRECT_API']`）。
- **留待实现阶段**：原型视觉对照与 `web-design-guidelines` 离线逐行审计留到编码（T11）与代码评审阶段执行。

---

## 6. 业务测试缺口（供编排者）

尚无独立测试计划。鉴于方案已达**有条件通过**，建议编排者在进入编码前或并行安排 `my-create-test-plan`，重点覆盖：
1. **12 卡协议、无权态与跨会话回放矩阵（AC-15）**：12 张审批卡实时 SSE（含 `hitl_approval` 超时兜底）、刷新回放与跨会话引用回放后二次执行 `validateA2UIMessage(..., { allowServerBusinessCatalog: true })`，并验证 `canDecide: false` 禁用态。
2. **高风险权限、余额预检与 14 工具门店归属（AC-14）**：`store_operator` 越权与零余额调用断言 `hitl_approvals` 零新增；14 工具（含 `sys_wecom_prepare_handback`）精确落目标 `store_id`；总店渐进授权 + 跨店点名（含 `handback`）不绕过审批。
3. **长会话历史页复制、失效拦截与失权回收（AC-04）**：>50 条消息会话上翻点击 `team.copy_invite_link` 成功且切 1.5s「已复制」；已撤销邀请复制被拒；撤共享/降权后旧窗不刷新点击复制失败关闭且有错误提示。
4. **长耗时入库与带图切片更新（AC-11）**：`versionLock` 与 `acquireKbIngestSlot` 4 小时一致、`updateChunk` 无图/带图 2001 字真实审核日志与同步 429 快速返回。

真机集成继续注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`，禁止 mock `moderation.check` 或 in-memory 邀请夹具，并展开 `geo_*`/`wecom_*` 精确表名逐表校验 `afterAll` 归零。

---

## 7. 必须落实条件 / 顺手优化 / 保持现状

**进入实施须同步落实的 4 项条件（P1，无需再次返工方案）**
- **R3-01（T3）**：`team.copy_invite_link` 增加 `target.status === 'ACTIVE'` 校验、失败 `throw`+`toast.error`、成功 1.5s `✓ 已复制` 反馈，并在 `a2ui-business-cards.tsx` 为 `system_op_confirm` 补齐 `'DIRECT_API'`。
- **R3-02（T4）**：`a2ui-business-cards.tsx` 补齐 `hitl_approval`/`temp_hire_confirm`/`kb_chunk_edit_confirm` 的 `p.canDecide` 优先透传与 `KbChunkEditConfirmCard` 消费；`agent-session-snapshot.service.ts:547-557` 跨会话 `referencedApprovalIds` 改用 `HITL_CONVERGEABLE_CARD_COMPONENTS`。
- **R3-03（T1）**：`db-hitl-gate.ts` 对无 `rawArgs.storeId` 的 `sys_wecom_prepare_handback` 在 `findProgressiveTrust` 前解析 `checkpointRefExtra.targetStoreId`，防止跨店渐进授权绕过。
- **R3-04（T1/T2/T3）**：按仓库真实路径实施（T2 为 `packages/db/src/schema/tenant.ts`、`team-invite.repository.ts`、`packages/core-domains/src/org/invite.service.ts`、`team.types.ts`；核实 T1/T3 的 `kb_search` 与 `read_attachment` 真实路径）。

**顺手优化（P2）**
- R3-05：4 张新增业务审批卡收敛态 `convergedTone`/缺失枚举文案/`cannotDecideReason`（T6），以及测试夹具展开 `geo_*`/`wecom_*` 精确表名。

**保持现状**
- 不改角色权限包、计费口径、自动批准规则；不新建业务表、不新增商家 HTTP 路径；不改设置页 REST 完整邀请路径。

---

## 8. 下一步

方案已**有条件通过**第三轮 L4 独立评审（零 P0 阻断）。建议先由编排者安排生成 929 的业务测试计划（或直接按第一批 T1～T6 进入实施并在 T1/T3/T4 落实 R3-01～R3-04 四项条件）。

可直接发送的请求：

- 推荐先补测试计划：> `/my-create-test-plan 929`
- 或直接进入第一批实施（同步落实 R3-01～R3-04）：> 请按 `mai-specs/929-orchestrator-turn-experience/design/TECH_DESIGN.md`、`CODE_DESIGN.md` 及 `review/design_review.md` 第三轮通过条件（R3-01～R3-04）开始实施 929 第一批（T1～T6）。

---

## 9. 929 增量（FR-16～20）独立架构评审与修订复核（2026-12-26）

- **审查对象**：`TECH_DESIGN.md §6`、`CODE_DESIGN.md §12`，对照 `PRD.md#workbench-polish`（FR-16～20 / AC-16～20）、`workbench-liquid.html`、`lingshu-ui-ux`、`a2ui-patterns` 与真实源码。
- **首轮发现与即时修订闭环**：
  - **P0-1（已闭环）**：`PlanBoardCardPropsSchema` 保留 `collapsedByDefault`，`WebSourcesCardPropsSchema` 保留 `defaultExpanded`，`PlanBoardStepSchema.errorMessage` 保持 `max(300)`，严守向后兼容历史 WAL 快照。
  - **P0-2（已闭环）**：`WebSourceItemSchema.url` 保持 `max(2048).refine(isSafeExternalHttpUrl, '仅允许 http/https 外链')`，维持 BR-08 XSS 防线。
  - **P0-3（已闭环）**：跨轮归并改为作用在实际渲染层 `turn.timeline`（`CardSlot.frames[]`），保留多帧协议序列交由 `reduceA2UISurfaces` 归并，并提升 `resolveCards` 至会话级处理跨轮 `system_op_confirm` 替换；`applyA2uiSurfaceEvent` 仅新旧均为 `updateComponents` 时原位替换。
  - **P1-1（已闭环）**：`kb_search`（`builtin-tools.ts`）同样基于 `execCtx.turnState` 累积去重并分配全局递增 `refIndex`（`1..10`），`KbCitationItemSchema` 增可选 `refIndex`，避免同轮多次检索编号错位。
  - **P1-2（已闭环）**：`ComplianceHighlightedText` 先按原始 UTF-16 `start/end` 切片再对各段独立渲染/清洗（零偏移错位）；`AiMarkdown` 叶子文本递归解析泡泡，严格跳过代码块与行内代码。
  - **P1-3（已闭环）**：`LIQUID_INSPECT_MODAL_KINDS` 增补 `'plan_board_detail'`，`plan_board` 补齐 `allowedActionKinds` 含 `'INSPECT_NAV'` 并透传 `readonlyMode`。
  - **P1-4（已闭环）**：离屏「立即审阅」以 `ApprovalInspectModal` 作为通用快审兜底（裁决后 `refreshSessionDetail()`）+ 摘要条保留「定位」直达原卡查看专用 Diff。
  - **P1-5（已闭环）**：输入区蓝色文字互斥切换（`排队发送｜插入补充`）与顶部纯白一体状态槽全部下沉 `packages/ui/src/ai/`，满足 U4 零视觉类名门禁。
  - **P2-1～P2-3（已采纳）**：`PlanBoardCard` 用 `state={allDone && collapsed ? 'converged' : 'interactive'}` 零改动 `LiquidSurfaceFrame`；`PersonalMemoryNoticeBar` 保持 `compact` 单行态；离屏 `IntersectionObserver` 显现加 `120ms` 防抖且跳过 `loadingEarlier`，消失 `0ms` 即时清除。
- **复核结论**：**通过**（0 未闭环 P0 / 0 未闭环 P1），具备按 T12～T17 进入编码实施的完整条件。
