# 947 技术方案与代码设计评审报告

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[TECH_DESIGN.html](../design/TECH_DESIGN.html) | 需求依据：[PRD.md](../spec/PRD.md)（2026-12-17 二轮修订版）、[BRIEF.md](../BRIEF.md) | 首轮评审：2026-12-17 | 二轮复评：2026-12-17 | 代码基线：`main` @ `f244d09`

---

## 0. 二轮复评结论（2026-12-17）

**复评结论：通过（首轮 5 项 P0、4 项 P1、2 项 P2 及 UI 门禁补充项已全部闭环，零新增 P0/P1 阻断）**

### 逐项复核记录

| 编号 | 原优先级 | 复核状态 | 复核依据（修订后位置与真实契约核对） |
|---|---|---|---|
| **F-01** | P0 | **已解决** | `TECH_DESIGN.md` §2.1.1（0042 迁移 SQL）已先 `DROP INDEX IF EXISTS uq_tenant_agent_memories_key` 再重建，纳入 `COALESCE(owner_user_id, '')`；`CODE_DESIGN.md` §1.2 与 `TECH_DESIGN.html` 同步更新，彻底消除同租户跨用户同 `topicKey` 写入 `23505` 冲突。 |
| **F-02** | P0 | **已解决** | `TECH_DESIGN.md` §2.3.2、§2.3.6、§3 与 `CODE_DESIGN.md` §2.2、§3.3 已将 `sys_memory_propose_business_profile` / `sys_memory_propose_team_rule` 的工具级 `requiredPermission` 改为 `agent.config.manage`；`checkpointRef` 记录 `memoryScope`/`targetStoreId`，`evaluateCanDecideApproval` 与 `agent-hitl.service.ts#decideApproval` 按**裁决人 `ctx`** 强校验原始及 `APPROVED_WITH_EDITS` 作用域。 |
| **F-03** | P0 | **已解决** | `TECH_DESIGN.md` D1、§2.3.1、§3、T2 与 `CODE_DESIGN.md` §3.3 明确 `packages/core-domains/src/agent-ops/` 严禁依赖 `@lingshu/agent-runtime` 与 `@lingshu/capability-hub`，通过窄端口 `AgentOpsConnectorQueryPort` / `AgentOpsGovernancePort` 由宿主注入，消除 Monorepo 循环依赖。 |
| **F-04** | P0 | **已解决** | `TECH_DESIGN.md` D4、§2.3.1、T2/T5 与 `CODE_DESIGN.md` §3.2 已全部对齐真实契约：状态校验改为 `status === 'CONFIRMED'`；免扩 `StorageProviderPort`，复用 `getObjectBuffer` + `Readable.from(buf)` + 既有 `FileService.ingestServerStream`；`apps/agent-worker/src/worker-app.ts` 补齐 `registerComplianceFileScenePolicies`。 |
| **F-05** | P0 | **已解决** | 采用 `SUSPEND_AUTH` 自动恢复方案：`TECH_DESIGN.md` D6、§2.3.4、T3/T5 与 `CODE_DESIGN.md` §2.3 扩展 `ToolSpec.resolveDynamicConnectorId` 接入 `tool-plane.ts` 步骤 ⑤ `Auth Pre-Check`，由 `runtimeBridge.toolAuthGate.ensureCredentialReady` 落库 `capability_auth_requests` 并返回 `SUSPEND_AUTH` + `connector_auth` 卡片；授权回调经既有 `SignalKeys.auth` 唤醒原 Turn 自动继续后续任务，且 `beforeHitlGuard` 在步骤 ④ 前置拦截非官方 OAuth 与无权请求。 |
| **F-06** | P1 | **已解决** | `TECH_DESIGN.md` §2.2、§2.3.1、T5 已对照 `apps/api/src/config/env.ts` 补齐真实环境变量名 `SMS_PROVIDER`、`SMS_DEV_FIXED_CODE` 及 7 项 `ALIYUN_SMS_*`（含 fail-fast 校验）至 `apps/agent-worker/src/config/env.ts`，并在 `worker-app.ts` 装配共享 Redis Key 规则的 `SessionStorePort` 与 `SmsProviderPort`。 |
| **F-07** | P1 | **已解决** | `TECH_DESIGN.md` §2.1.2、§2.1.3、§2.3.3、§2.3.7 与 `CODE_DESIGN.md` §3.1 将 `SystemOpConfirmCard` 分为 `CONFIRM`（仅表达审批终态）与 `RECEIPT`（工具 `execute()` 完成后经 `ToolA2uiResultMarker` 持久化输出，承载邀请链接 `LOCAL_UI` 复制或 `smsSent=false` COPY-05 暖橙提示与 `/settings/team` 入口），零改 `hitl_approvals` 表且零新增组件名，天然支持实时推送与刷新回放。 |
| **F-08** | P1 | **已解决** | `TECH_DESIGN.md` §1.1、§1.2、D1、§2.3.1、T2 与 `CODE_DESIGN.md` §3.2 已将 `compliance-merchant.service.ts` 归属调整至 `packages/core-domains/src/compliance/`，保持 `packages/compliance` 纯引擎零 DB 依赖分层。 |
| **F-09** | P1 | **已解决** | `TECH_DESIGN.md` §2.1.2、§2.1.3、§2.3.2、T1/T3 与 `CODE_DESIGN.md` §2.1、§2.2、§5 已修正为真实事件名 `card/state_updated`（`CardStateEventPayload.cardKind` 追加 `'system_op_confirm' \| 'business_profile_update'`），并经 `checkpointRef.cardKind` 透传消除硬编码映射。 |
| **F-10** | P2 | **已解决** | `TECH_DESIGN.md` §2.1.1 已删除冗余的 `ux_tenant_agent_memories_profile_key`，仅保留重建后的 `uq_tenant_agent_memories_key` 与 `idx_tenant_agent_memories_tenant_user`。 |
| **F-11** | P2 | **已解决** | `TECH_DESIGN.md` §2.3.3（16 工具：L1 4 + L2 8 + L3 4）、§2.3.4（7 工具：L1 3 + L2 2 + OAuth 1 + L3 1）、§2.3.6（5 工具：L1 只读 1 + L2 2 + L1 个人偏好读写 2）计数与明细全部一致。 |
| **UI 门禁补充** | 门禁要求 | **已解决** | `TECH_DESIGN.md` §2.1.3、§2.3.7、T3/T6 与 `CODE_DESIGN.md` §5 已明确 `a2ui-business-cards.tsx` 透传 `canDecide`/`cannotDecideReason`/`readonlyMode`，`agent-session-snapshot.service.ts` 回放态纳入两类新卡并调用 `evaluateCanDecideApproval`。 |

**实施阶段注意事项（非阻断）**：
- `agent-session-snapshot.service.ts` 在水合 `system_op_confirm` 时，对 `mode === 'RECEIPT'`（无 `approvalId`）保持原样直出，不触发审批态覆盖（既有 `if (!approvalRow) return comp;` 路径已兼容，实现时显式加 `if (comp.props.mode === 'RECEIPT') return comp;` 更清晰）。
- 业务测试缺口（§5 所列 2 条高危反例）已同步纳入 `TECH_DESIGN.md` 末尾缺口说明，可由编排者安排 `my-create-test-plan` 补齐或直接按 T1~T6 进入开发实施。

---

## 1. 首轮评审记录（2026-12-17，历史留档）

**首轮结论：需要修改（存在 5 项 P0 阻断问题、4 项 P1 重要问题、2 项 P2 建议；已于二轮复评全部关闭）**

**核心依据**：
- 方案整体架构方向正确：复用 948 `SystemCapabilityPack` 底座、复用 `tenant_agent_memories` 表做最小增量、零抽屉固定视口三 Tab 弹窗与 A2UI 五类动作收口均符合 MVP 原则与项目 `lingshu-ui-ux` 门禁。
- 但对照真实代码与迁移脚本逐项核验后，发现 **5 处会直接导致构建失败、运行时报错或产生安全越权的 P0 缺陷**：
  1. 存量唯一索引 `uq_tenant_agent_memories_key` 未包含 `owner_user_id`，同租户不同用户写入相同 `topicKey` 个人偏好必触发 PG `23505` 冲突；
  2. `sys_memory` 经营画像/团队规范审批单权限配置过宽，且恢复期 `execute()` 使用发起人 `ctx`，导致店长/专员可在审批裁决或 `APPROVED_WITH_EDITS` 时越权篡改老板 `TENANT` 级画像；
  3. D1 将 `agent-dossier` / `agent-memory` 直接下沉至 `packages/core-domains` 会形成 `core-domains ↔ agent-runtime`、`core-domains ↔ capability-hub` 循环依赖，Monorepo 无法构建；
  4. D4 合规白名单附件转存存在 3 处真实契约不符（`storage_files` 状态为 `CONFIRMED` 而非 `READY`、`StorageProviderPort` 无 `copyObject`、`agent-worker` 未注册 `compliance/qualification_doc` 策略）；
  5. `sys_connector_request_oauth` 直接经 `ToolA2uiResultMarker` 返回 `connector_auth` 卡片未落库 `capability_auth_requests` 且未对接 `SUSPEND_AUTH`，无法完成点击授权与自动恢复。

**本次重点与未覆盖范围**：
- 本次重点核验：DB 迁移与唯一约束、跨包依赖图、HITL 鉴权与异步恢复链路、文件存储端口、OAuth 挂起机制、Worker 环境装配与 UI 门禁。
- 未覆盖范围：静态原型 `spec/prototype/index.html` 的浏览器实测渲染、`apps/api` 全部现有单测运行。

---

## 2. 评审发现清单

| 编号 | 优先级 | 模块/章节 | 问题描述与核验证据 | 触发条件与影响 | 可执行修正动作 |
|---|---|---|---|---|---|
| **F-01** | **P0** | DB 迁移 `0042`（`TECH_DESIGN` §2.1.1、D5） | **存量唯一索引 `uq_tenant_agent_memories_key` 未包含 `owner_user_id`**。<br>证据：`packages/db/migrations/0018_agent_hitl_presets_skills_memories.sql:297-306` 定义该唯一索引为 `(tenant_id, scope, COALESCE(store_id, ''), category, COALESCE(agent_code, ''), memory_key) WHERE deleted_at IS NULL`；`0042` 迁移未更新该索引，而 D5 要求不同用户的 `scope='USER'` 记忆使用归一化 `topicKey`（如 `report_format`）。 | 同租户内老板 A 与店长 B（AC-05）均写入同主题个人偏好时，`store_id` 与 `agent_code` 均为 `NULL`，第二人写入必然触发 PG `23505` 唯一键冲突失败。 | 在 `0042` 迁移中 `DROP INDEX IF EXISTS uq_tenant_agent_memories_key` 并重建，将 `COALESCE(owner_user_id, '')` 纳入索引键。 |
| **F-02** | **P0** | `sys_memory` 审批鉴权（`TECH_DESIGN` §2.3.6、§3 风险表） | **经营画像/团队规范审批单存在跨角色越权裁决与 `APPROVED_WITH_EDITS` 作用域篡改漏洞**。<br>证据：① `sys_memory` 工具声明 `requiredPermissions: ['workspace.chat']`（全角色拥有）；② `apps/api/src/modules/agent/agent-hitl.service.ts:109-118` 与 `packages/agent-runtime/src/adapters/approval-policy.ts:27-39` 仅校验 `approval.requiredPermission` 与 `approval.storeId`；③ `apps/agent-worker/src/turn-poller.ts:202-210` 恢复执行 `execute()` 时使用的 `ctx` 是发起人（`turn.triggeredBy` / `actorRole`），而非裁决人。 | 共享会话或 `/approvals` 中，专员或店长可对老板发起的 `TENANT` 级经营画像审批单执行批准或 `APPROVED_WITH_EDITS` 篡改；恢复期 `execute()` 以老板身份运行，风险表声称的“执行前二次 `assertMemoryWriteScope`”无法拦截裁决人越权。 | 1) 将 `sys_memory_propose_business_profile` 与 `sys_memory_propose_team_rule` 的工具级 `requiredPermission` 改为 `agent.config.manage`（专员在剪枝与审批两层天然不可见/不可裁决）；<br>2) 在 `checkpointRef` 记录目标 `memoryScope` / `targetStoreId`，在 `evaluateCanDecideApproval` 与 `agent-hitl.service.ts#decideApproval` 中按**裁决人 `ctx`** 强校验 `originalArgs` 与 `editedArgs` 的写入作用域（`TENANT` 仅 `tenant_owner`，`STORE` 仅老板或本店店长）。 |
| **F-03** | **P0** | 共享领域服务下沉（`TECH_DESIGN` D1、§2.3.1、T2） | **将 `agent-dossier` / `agent-memory` 下沉至 `packages/core-domains` 会形成 Monorepo 循环依赖**。<br>证据：`packages/agent-runtime/package.json:22` 与 `packages/capability-hub/package.json:21` 均依赖 `@lingshu/core-domains`；而 `apps/api/src/modules/agent/agent-dossier.service.ts:2,38` 依赖 `@lingshu/capability-hub` 及同目录 `agent-preset.service.ts`，`agent-memory.service.ts:1,20` 依赖 `@lingshu/agent-runtime` 及同目录 `agent-projection.helpers.ts`。 | 按现方案直接搬迁将产生 `core-domains ↔ agent-runtime`、`core-domains ↔ capability-hub` 循环依赖，pnpm / Turborepo 构建直接失败。 | `packages/core-domains/src/agent-ops/` 严禁依赖 `@lingshu/agent-runtime` 与 `@lingshu/capability-hub`：将 `AgentToolGovernanceRegistry` 收敛为窄回调 `isHardRedlineAction?: (actionType: string) => boolean`，将 `ConnectorService` 收敛为窄 `ConnectorQueryPort` 由宿主（`apps/api` / `apps/agent-worker`）注入。 |
| **F-04** | **P0** | 合规白名单资质转存（`TECH_DESIGN` D4、§2.3.5、`CODE_DESIGN` §3.2） | **`promoteChatAttachmentToScene` 存在 3 处与真实文件子系统契约冲突**。<br>证据：① `CODE_DESIGN` §3.2（L245, L248）写 `status === 'READY'`，实际 `packages/core-domains/src/file/file.service.ts:102,113` 状态枚举为 **`'PENDING' \| 'CONFIRMED'`**；② `CODE_DESIGN` §3.2（L247）假设 `storageRegistry` 有同桶对象复制方法，但 `packages/core-domains/src/infra/storage/storage-provider.port.ts:56-66` **无 `copyObject`**（已有 `getObjectBuffer` 与 `FileService.ingestServerStream`）；③ `apps/agent-worker/src/worker-app.ts:214-215` 仅注册了 `registerAgentFileScenePolicies`，**未注册 `compliance / qualification_doc` 场景策略**。 | 按当前设计实现将无法编译，或在 `agent-worker` 执行白名单转存时因状态值错误或策略缺失直接抛异常（阻断 AC-03）。 | 1) 状态校验统一改为 `status === 'CONFIRMED'`；<br>2) 免扩 `StorageProviderPort`，在 `promoteChatAttachmentToScene` 内组合 `getObjectBuffer` + 现有 `FileService.ingestServerStream`（资质图片体积受限，直接复用现有幂等与大小校验）；<br>3) 在 `apps/agent-worker/src/worker-app.ts` 补齐合规文件场景策略注册。 |
| **F-05** | **P0** | 官方 OAuth 原位授权（`TECH_DESIGN` §2.3.4） | **`sys_connector_request_oauth` 通过 `ToolA2uiResultMarker` 直接返回 `connector_auth` 卡片未对接持久化请求表与 `SUSPEND_AUTH` 机制**。<br>证据：`packages/capability-hub/src/services/runtime-bridge.service.ts:93-131, 605-652` 与 `apps/api/src/modules/agent/agent-session-snapshot.service.ts:112-117` 显示，`connector_auth` 依赖 `capability_auth_requests` 表中的真实 `authRequestId`（前端 `connector.oauth_start` 需查表，回放需按表水合状态）；且只有 `SUSPEND_AUTH` + `SignalKeys.auth` 才能在授权后自动恢复 Turn。 | 若仅由 L1 工具拼出 `connector_auth` 卡片返回，用户点击“去授权”会报找不到 `authRequestId`，且无法满足 PRD FR-02“授权后自动恢复后续任务”及刷新回放终态同步。 | 明确二选一并写入方案：① 需自动恢复后续任务时，经 `runtimeBridge.toolAuthGate` 落库 `capability_auth_requests` 并返回 `SUSPEND_AUTH`；② 若仅做独立授权引导卡（授权后不自动恢复原 Turn），则先落库 `capability_auth_requests`（`turnId: null`）再输出卡片，并与需求方对齐 FR-02 自动恢复语义。 |
| **F-06** | **P1** | 配置变更与 Worker 装配（`TECH_DESIGN` §2.2、§2.3.1、T2/T5） | **`apps/agent-worker` 缺少 SMS 环境变量与 `SmsProviderPort` / `SessionStorePort` 装配**。<br>证据：`apps/agent-worker/src/config/env.ts:6-32` 无任何 SMS 配置，`worker-app.ts` 未装配短信与会话存储端口，与 §2.2“无新增环境变量”冲突。 | `sys_store_team` 在 `agent-worker` 生产环境执行建成员/重置密码时短信必失败，冻结门店/停用成员/改角色/重置密码若未共用 `apps/api` 的 Redis Session 前缀将无法踢出在线会话。 | 在 §2.2 明确将 `SMS_MODE` 及生产短信配置同步加入 `apps/agent-worker/src/config/env.ts`，在 `worker-app.ts` 装配共享 `SessionStorePort`（同一 Redis Key 规则）与 `SmsProviderPort`。 |
| **F-07** | **P1** | `SystemOpConfirmCard` 收敛态异步时序（`TECH_DESIGN` §2.1.3、§2.3.7） | **`decideApproval` 发出收敛事件早于 `agent-worker` 实际执行工具，收敛态无法直接拿到 `copyableLink` 与 `smsSent=false` 降级提示**。<br>证据：`apps/api/src/modules/agent/agent-hitl.service.ts:534-555` 在用户点击确认时立即写入 `card/state_updated`（此时 `execute()` 尚未运行）；`agent-session-snapshot.service.ts:155-162` 回放仅查 `hitl_approvals`。 | 邀请链接一键复制按钮与 `smsSent=false` COPY-05 暖橙提示在卡片实时收敛与页面刷新后均会丢失。 | 推荐最简解：确认卡收敛态仅表达「已确认执行」，由 `execute()` 完成后通过 `ToolA2uiResultMarker` 输出轻量执行回执卡（承载邀请链接 `LOCAL_UI` 复制按钮或 COPY-05 暖橙降级提示与 `/settings/team` 入口），天然支持实时推送与刷新回放，零改 `hitl_approvals` 表。 |
| **F-08** | **P1** | 合规服务包归属（`TECH_DESIGN` D1、§2.3.1、T2） | **将 `compliance-merchant.service.ts` 放入 `packages/compliance` 会破坏该包零 DB 依赖的纯引擎分层**。<br>证据：`packages/compliance/package.json:19-22` 目前仅依赖 `@lingshu/shared` 与 `ioredis`；而 `compliance-merchant.service.ts:18-26` 依赖 `@lingshu/db` 与 `@lingshu/core-domains/file`。 | 使底层合规引擎包反向依赖上层 `core-domains` 与 DB，增加包耦合与构建链路复杂度。 | 改将 `compliance-merchant.service.ts` 下沉至 `packages/core-domains/src/compliance/`（`core-domains` 单向依赖 `@lingshu/compliance`），并直接复用同包内的 `FileService`。 |
| **F-09** | **P1** | 卡片实时状态事件契约（`TECH_DESIGN` §2.1.3、T3） | **事件名与真实代码不一致，且 `agent-hitl.service.ts` 存在硬编码 `cardKind` 映射**。<br>证据：`TECH_DESIGN.md` §2.1.3（L206）写 `card/status_changed`，实际为 `packages/shared/src/agent-durable.ts:371-384` 的 `card/state_updated`；`agent-hitl.service.ts:537-542` 与 `agent-session-snapshot.service.ts:119-121, 407-409` 硬编码了旧组件名。 | 按文档名实现会找不到对应类型；继续靠 `actionType` if-else 映射新卡易遗漏导致多端不收敛。 | 修正文档为 `card/state_updated`；在 `db-hitl-gate.ts` 落库审批单时将 `cardKind`（`system_op_confirm` / `business_profile_update`）写入 `checkpointRef.cardKind`，`agent-hitl.service.ts` 直接读取透传。 |
| **F-10** | **P2** | 减法优化：DB 索引（`TECH_DESIGN` §2.1.1） | **重建 `uq_tenant_agent_memories_key` 后，`ux_tenant_agent_memories_profile_key` 属于冗余索引**。<br>证据：6 维经营画像固定 `category='PROFILE'`、`agent_code=NULL`、`owner_user_id=NULL`、`memory_key='profile.*'`，已完全被包含 `COALESCE(owner_user_id, '')` 的主唯一索引覆盖。 | 额外维护硬编码 6 个键名的部分唯一索引增加写放大，且未来扩维需再发 DDL。 | 删除 `ux_tenant_agent_memories_profile_key`，仅保留重建后的 `uq_tenant_agent_memories_key` 与 `idx_tenant_agent_memories_tenant_user`。 |
| **F-11** | **P2** | 文档内部一致性（`TECH_DESIGN` §2.3.3、§2.3.4、§2.3.6） | **工具总数与分项明细存在笔误**：§2.3.3 写“13 个”（L1 4 + L2 8 + L3 4 = 16，L2 标题误写 5）；§2.3.4 写“8 个”（L1 3 + L2 2 + OAuth 1 + L3 1 = 7，L2 标题误写 3）；§2.3.6 写“4 个”（实际列了 5 个工具）。 | 实施阶段易引发对工具清单遗漏与否的误判。 | 修订三处工具计数，核对与 PRD FR-01 ~ FR-04 是否逐一对齐。 |

---

## 3. UI 门禁专项核查（`lingshu-ui-ux`）

- **已满足**：零紫色、三层语义 Token、业务层零原生 HTML 表单控件、工作台零 `Drawer`（居中固定视口 `Modal size="lg" viewport="stable" scroll="pane"`）、A2UI 五类动作契约收口（`memory.undo_personal` 走 `DIRECT_API`、`memory_manager` 走 `INSPECT_NAV`）、新增 3 个 `@lingshu/ui` 组件登记画廊 `registry.ts`、所有主展示使用人类可读业务名称。
- **补充要求**：在 `packages/ui/src/ai/a2ui-business-cards.tsx` 注册 `system_op_confirm` 与 `business_profile_update` 时，必须同步透传 `canDecide`、`cannotDecideReason` 与 `readonlyMode`（对齐 `hitl_approval` 与 `temp_hire_confirm` 模式），并在 `agent-session-snapshot.service.ts` 回放态为这两类卡同步计算 `evaluateCanDecideApproval`，确保无权角色或只读视图不渲染可点击确认按钮。

---

## 4. 事项分级收敛（必做 / 可删减 / 保持现状）

- **本次必须补齐（修完后复评）**：F-01 ~ F-05（全部 P0）以及 F-06 ~ F-09（4 项 P1，直接影响生产发短信/踢下线、收敛态回执、包分层与卡片实时同步）。
- **可以删除或简化**：
  - 删除 `0042` 迁移中的 `ux_tenant_agent_memories_profile_key`（F-10），复用重建后的 `uq_tenant_agent_memories_key`；
  - 放弃扩展 `StorageProviderPort.copyObject`，改用 `getObjectBuffer` + 既有 `FileService.ingestServerStream`（F-04）；
  - 放弃在 `SystemOpConfirmCard.resolvedState` 硬塞异步执行后的 `copyableLink` / `degradedNotice`，改由工具执行完输出轻量回执卡或回复提示（F-07）。
- **保持现状**：复用 `tenant_agent_memories` 不建新表（D2）、`HitlCustomCardBuilder` 前置调用同步 `/approvals` 摘要（D3）、4 个新包 `preload: false` 防止首轮 Prompt 膨胀、三段式确定性 1500 Token 拼接（NFR-01）。

---

## 5. 业务测试缺口回传

在 `TECH_DESIGN.md` 已列出的 3 条端到端业务验收缺口基础上，建议调用 `my-create-test-plan` 时补充以下 2 条高危反例验收场景（均由本次评审发现驱动）：
1. **记忆审批防越权与防篡改反例**：多店店长或专员在 `/approvals` 或共享会话尝试批准或通过 `APPROVED_WITH_EDITS` 篡改老板发起的 `TENANT` 级经营画像审批单，验证被 403 拦截且 DB 零变更（对应 F-02）；
2. **同租户跨用户同 `topicKey` 个人偏好并发写入**：老板 A 与店长 B 先后写入 `topicKey='report_format'` 个人偏好，验证均成功落库、互不冲突且 Layer 3 注入零串味（对应 F-01、AC-05）。
