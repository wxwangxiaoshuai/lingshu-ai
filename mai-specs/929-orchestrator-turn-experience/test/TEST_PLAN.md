# 业务测试计划：AI 总管家对话体验与审批续跑修复

> Feature：929 | Profile：`standard` | 模板：`mai-specs/_templates/TEST_PLAN.tmpl.md` | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（FR-01～FR-15 / AC-01～AC-15 / BR-01～BR-12 / UI-01） | 风险等级：**L4** | 代码基线：`main@d306437` | 计划状态：规划完成（待实施后验收）

[返回需求简报](../BRIEF.md)

> **本次工作说明**：Feature 929 当前处于 `Phase: draft`（第三轮 L4 方案评审有条件通过、源码尚未实施）。本次按 L4 风险评审契约，从商家用户与系统调用方视角规划覆盖 AC-01～AC-15 的验收场景、正常/边界/失败/恢复用例、已有测试复用边界及开发补测/环境缺口；**仅做规划，未启动测试、浏览器或本地服务，未修改任何代码或推进 Phase**。

## 范围与依据

- **需求与设计依据**：
  - 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-24 修订，含 FR-01～FR-15、AC-01～AC-15、UI-01、BR-01～BR-12、NFR-01～NFR-04）
  - 技术与代码设计：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)
  - 方案评审通过条件：[design_review.md](../review/design_review.md)（第三轮有条件通过：R3-01～R3-04 P1、R3-05 P2）
  - 缺陷基线与原型：[WALKTHROUGH.md](../context/WALKTHROUGH.md)、[静态交互原型](../spec/prototype/index.html)
- **分批交付与待验业务范围**：
  - **第一批（P0 核心闭环）**：多店当前门店钉死与冻结店早退（FR-01）、邀请期限一致与创建幂等（FR-02）、审批批准/驳回/断流/跨窗续跑与回执补卡（FR-03）、共享脱敏与失权后本地复制回收（FR-04）、计划卡合法化与旧帧降级（FR-05）、知识库与切片改正文按模态分流审核（FR-11）、全系统 17 能力包可见/权限/余额最前置预检/14 门店级工具审批归属（FR-14）、全量 A2UI 协议修复/12 张审批卡终态与跨会话回放同步/确认卡单图标/明文手机号脱敏（FR-15）。
  - **第二批（工作台整体体验）**：单轮唯一管家身份与可收起进展（FR-06）、一轮一处权威费用汇总与停止待核算/零余额预检（FR-07）、5 态控制条 × 发送模式二选一与草稿/滚动/跨店保护（FR-08）、深度思考与联网三态偏好按用户+企业持久化及草稿隔离（FR-09）、企业知识引用五态与原文 Modal 及联网分区（FR-10）。
  - **第三批（意图澄清与回归收口）**：目标齐全直出邀请审批卡与加入申请准确路由（FR-12）、既有能力全量回归与窄屏/键盘/UI 规范门禁审计（FR-13、NFR-03、NFR-04）。
- **L4 不可破坏条件**：租户与门店隔离不漂移、同一业务意图最多一条邀请与一次结算、审批续跑实时校验裁决人权限、邀请凭证不进模型正文/共享历史/回答复制/日志且失权即失效、审核与审批 Fail-Close 且主备不跨模态、费用展示与账本/冻结一致不双计。
- **不在本次范围**：变更角色权限包/计费口径/自动批准规则、处置历史存量邀请本身、管理端重配厂商密钥、跨设备偏好同步、真实短信投递、生产 COS 与桌面执行端真机联动。

## 已有测试覆盖

> 说明：以下引用 `main@d306437` 仓库中受影响模块的既有测试入口。929 源码尚未实施，**既有测试通过不代表 929 验收通过**；所有列出缺口均需在对应实施任务（T1～T11）中由开发补测并提供真实运行证据。

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及当前局限 | 仍需开发补测 / 业务补验的部分 |
|---|---|---|---|
| 多店执行上下文、17 能力包治理与 14 门店级工具（AC-01、AC-14） | `apps/agent-worker/src/system-packs/orchestrator-system-packs.pg.integration.test.ts`<br>`apps/agent-worker/src/system-packs/orchestrator-write-packs.pg-redis.integration.test.ts`<br>`apps/agent-worker/src/system-packs/geo-approvals.test.ts`<br>`apps/agent-worker/src/system-packs/open-media.pack.test.ts`<br>`packages/agent-runtime/src/plugins/orchestrator-introspection.test.ts`<br>`packages/agent-runtime/src/adapters/memory-slot-and-approval-policy.test.ts` | 覆盖基础能力包执行、常规权限/HITL 路径与既有内省拼接；**未覆盖**会话门店钉死（不回落 `users.store_id`）、冻结店 fencing 早退、17 包真实拼接超 1200 字截断、`media_generate_video`/`geo_batch_syndicate_dispatch`/`sys_viral` 审批闭环、14 工具（含 `sys_wecom_prepare_handback`）目标门店归属及跨店禁渐进授权（R3-03） | **开发补测（T1/T4b）**：四处 `store_id` 闭环集成测试、冻结店 `STORE_FROZEN` 早退、17 包拼接长度不截断单测、运营越权与零余额 `hitl_approvals` 零新增、总店渐进授权跨店不绕过单测。<br>**业务补验**：TC-01、TC-02、TC-11、TC-12 |
| 邀请期限、幂等与凭证脱敏（AC-02、AC-04） | `apps/api/test/tenant-store-team.http.test.ts`<br>`apps/api/src/modules/agent/agent-projection.helpers.test.ts`<br>`apps/api/test/agent-workbench-team-separation.pg-redis.integration.test.ts` | 设置页邀请测试走内存夹具且直传 `expiresInHours`，**不经总管家工具**；无 `team_invites.idempotency_key` 并发重放覆盖；无读者出口全通道（GET 详情/历史/SSE 事实轨/预览轨/tool 行/compaction/spill/日志）token 剥离与撤共享后旧窗点击复制回收验证 | **开发补测（T2/T3）**：总管家路径 1/7/30/31 天真实 PG 集成测试、`approvalId`/`executionId` 幂等防重、全通道脱敏与预览轨 256 字符跨帧边界单测、`team.copy_invite_link` 的 `ACTIVE` 校验与失败 `throw`（R3-01）。<br>**业务补验**：TC-03、TC-06、TC-07 |
| 审批续跑、断流追平与回执补卡（AC-03） | `apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts`<br>`apps/api/test/agent-session-dual-track-sse.pg-redis.integration.test.ts`<br>`apps/api/test/agent-wait-signal-and-control.pg-redis.integration.test.ts`<br>`packages/agent-runtime/src/core/turn-recovery.test.ts`<br>`apps/web-merchant/src/api/sse-stream.test.ts` | 覆盖基础 HITL 信号与内存 SSE 帧解析；**未覆盖**恢复执行重读裁决人实时角色、HITL/OAuth 恢复补发 `emittedA2uiCards` 且 `surfaceId` 幂等去重、同键重放 decide 回传 `turnStatus`、前端消费 `turnStatus` 与 30s 半开看门狗（健康等待不轮询快照） | **开发补测（T3/T6）**：恢复降权拒写测试、HITL/OAuth 恢复补卡去重、同键重放 decide、SSE 30s `AbortSignal.any` 看门狗单测。<br>**业务补验**：TC-04、TC-05 |
| 计划卡与 12 张审批卡 A2UI 协议/终态同步（AC-05、AC-15） | `packages/agent-runtime/src/adapters/plan-board-tools.test.ts`<br>`packages/shared/src/a2ui-actions.test.ts`<br>`packages/shared/src/a2ui-hitl-handoff.test.ts`<br>`apps/api/test/agent-cross-session-approval-replay.pg.integration.test.ts`<br>`apps/web-merchant/src/pages/workbench/workbench-sse-reducer.test.ts`<br>`packages/ui/src/ai/a2ui-renderer.test.tsx`<br>`packages/ui/src/ai/orchestrator-write-cards.test.tsx`<br>`packages/ui/src/ai/wecom-cards.test.tsx`<br>`packages/ui/src/ai/geo-cards.test.tsx` | **注意**：现 `plan-board-tools.test.ts` 直接断言错误前缀 `srf_plan_*`（假绿）；现 reducer 与快照回放仅覆盖 5 张审批卡；未验证 12 卡经回放/SSE 更新后**二次通过** `validateA2UIMessage`；未覆盖无权 `canDecide: false` 在 `KbChunkEditConfirmCard`/注册层生效（R3-02）与跨会话 7 卡 `referencedApprovalIds` 收集；未覆盖无昵称成员手机号正则脱敏 | **开发补测（T4/T6）**：修正计划卡单测为 `sfc_plan_*` 且过校验器；12 卡（含 7 新增卡、异构 `resolvedState`、`hitl_approval` 超时兜底、跨会话引用）全量二次协议校验单测；4 个业务包卡片协议单测；确认卡单图标/色调与无明文手机号正则断言。<br>**业务补验**：TC-08、TC-13 |
| 知识库与切片改正文按模态审核分流（AC-11） | `packages/model-runtime/src/core/modality-pipeline.test.ts`<br>`packages/model-runtime/src/protocols/cloud-moderation.test.ts`<br>`packages/kb/src/kb-foundation.pg-redis.integration.test.ts`<br>`packages/kb/src/services/kb-metering-hold.pg-redis.integration.test.ts`<br>`apps/api/src/modules/kb/kb-http-auth-and-freeze.pg-redis.integration.test.ts` | 现 KB 集成测试将 `moderation.check` mock 为固定 pass/block，**不能证明按模态分流**；未覆盖 `candidateFilter` 占租约前过滤与 `inputModerationOnly`、2000/2001 字窗口切分、`updateChunk` 查 `kb_chunk_assets` 按模态分流与同步 429 快速失败、4 小时双租约对齐及异步媒资分图幂等键 | **开发补测（T5）**：`candidateFilter` 同模态主备与空候选 `MODERATION_NO_CANDIDATE` 单测；2000/2001 字拆窗、纯图 `IMAGE_DESC` 不走图文联合、`updateChunk` 带图/无图审核与同步 429 快速返回；真机 PG+Redis 真实调用链 `model_invocation_logs.model_key` 验证。<br>**业务补验**：TC-09、TC-10 |
| 工作台单轮聚合、费用、5 态控制条、偏好与知识引用（AC-06～AC-10） | `apps/web-merchant/src/pages/workbench/workbench.test.tsx`<br>`apps/web-merchant/src/pages/workbench/workbench-capabilities.test.tsx`<br>`apps/web-merchant/src/pages/workbench/workbench-submit-snapshot.test.ts`<br>`apps/api/src/modules/agent/agent-turn-resend.pg-redis.integration.test.ts`<br>`packages/ui/src/ai/ai-chat.test.tsx`<br>`packages/ui/src/ai/workbench-session-controls.test.tsx` | 覆盖既有发送、重试与基础组件；**未覆盖**按 `turnId` 聚合与 `a2ui.surface` 3 分支信封解包、去思考字数、全量中文工具标签、5 态控制条/发送模式二选一、费用唯一汇总与停止待核算/402 非零预估、偏好按 `tenantId+userId` 持久化、草稿多维隔离与 `kb_citations` 五态卡 | **开发补测（T7/T8/T9）**：reducer/Feed 单轮聚合与信封解包单测、5 态控制条与发送模式交互单测、偏好/草稿存储键隔离单测、`kb_citations` 五态与 Modal 渲染单测。<br>**业务补验**：TC-14～TC-18 |
| 意图澄清、既有能力回归与 UI 门禁（AC-12、AC-13、NFR-03、NFR-04） | `pnpm check:constraints`（SQL/TS/UI 约束与规格检查）<br>`apps/web-merchant/src/pages/approvals/approvals.test.tsx`<br>`apps/web-merchant/src/pages/knowledge/components/MerchantKbLibrary.test.tsx`<br>`packages/ui/src/tokens.contrast.test.ts` | `pnpm check:constraints` 在 `main@d306437` 基线全绿；未执行 929 改动后的全量既有能力业务走查、390px/键盘无障碍走查与 `web-design-guidelines` 离线逐行审计 | **开发/评审补测（T10/T11）**：改动后重跑 `pnpm check:constraints` 与受影响模块真机集成；按 `web-design-guidelines` 离线 `references/command.md` 逐行审计至 P0/P1 清零。<br>**业务补验**：TC-19、TC-20 |

## 待验业务用例

### 一、第一批：门店隔离、邀请期限、审批续跑、凭证安全、计划卡、审核分流与 17 包/12 卡闭环

#### TC-01：多店「当前门店」钉死、跨店点名确认、切店不漂移与冻结店早退

- 关联需求：[PRD AC-01](../spec/PRD.md#ac-01当前门店与角色不被改写)、FR-01、BR-01、TECH_DESIGN D1
- 前提与数据：
  - 独立测试企业，含总店（活跃）、二店（活跃）、三店（待测冻结）以及另一测试企业的隔离门店（他租户）；老板账号默认所属总店且具备 `team.manage`。
  - 本地真机 API + Agent Worker + PG + Redis 运行中。
- 操作步骤：
  1. 老板在商家工作台切至二店，新建会话并发送「为当前门店生成运营邀请」。
  2. 观察审批卡展示的目标门店与角色；在不操作审批前将顶部门店切换回总店，再回到审批入口批准该审批。
  3. 回到二店会话，点名要求「给总店生成一条运营邀请」，观察是否出现明确展示「总店」的审批卡要求确认（不静默沿用二店，也不因总店开启过渐进授权而直接跳过审批）。
  4. 在二店会话中尝试点名三店（已冻结）或他租户门店发起邀请；另构造一个已绑定三店的会话，在三店冻结后于该会话发新消息。
- 预期结果：
  1. 步骤 1–2：审批卡目标门店为「二店」、角色为「运营」；批准后即使浏览器已切回总店，本轮的轮次、运行记录、审批单与新建邀请记录四处归属门店均为二店，不回落到账号默认总店。
  2. 步骤 3：跨店点名先经审批卡确认目标门店，不绕过审批。
  3. 步骤 4：冻结店或他租户门店均被明确拦截且不创建邀请；已绑定冻结店的会话发新消息时本轮明确失败并提示门店已冻结，不回落到其他门店。
- 验证方式与证据：AI 浏览器 / 真机端到端 + 核对 PG 中本轮 `agent_turns`、`agent_runs`、`hitl_approvals`、`team_invites` 四处 `store_id` 一致及冻结店失败码。
- 清理：按本文末尾清理契约删除本次测试企业全部业务数据与 Redis 键。

#### TC-02：无权角色邀请拦截与审批续跑前实时降权防写

- 关联需求：[PRD AC-01](../spec/PRD.md#ac-01当前门店与角色不被改写)、[AC-12](../spec/PRD.md#ac-12目标明确时不再先要文字确认)、FR-01、FR-12、BR-02
- 前提与数据：同一测试企业下的老板、店长、运营三个活跃账号；另准备一个可临时降权的老板账号（测试后恢复或使用独立测试账号）。
- 操作步骤：
  1. 分别使用店长账号和运营账号在工作台发送「为当前门店生成运营邀请」。
  2. 使用具备 `team.manage` 的账号发起邀请并停在待审批状态；在批准后、Worker 续跑执行工具前（或在测试夹具中于裁决落库后、恢复执行前）将该裁决人角色降为店长或停用账号，随后触发续跑。
  3. 另测店长批准其有权裁决的非邀请类 HITL 审批（如其权限范围内的门店操作），确认正常续跑。
- 预期结果：
  1. 店长与运营均立即收到无权说明（「当前角色不能生成邀请链接，请联系老板处理」），不进入多轮工具试探，不创建审批单与邀请记录。
  2. 裁决人降权或停用后，邀请审批续跑实时校验失败，不创建任何邀请记录。
  3. 店长有权裁决的非邀请审批续跑不受影响，正常完成（不被误卡在 `team.manage`）。
- 验证方式与证据：真机多账号浏览器/接口联动 + 核对 `hitl_approvals`、`team_invites` 行数与工具失败结果。
- 清理：按清理契约删除测试企业数据与登录会话键。

#### TC-03：邀请期限 1/7/30 天一致、缺省 7 天与超界拒绝

- 关联需求：[PRD AC-02](../spec/PRD.md#ac-02邀请期限与卡片一致)、FR-02、BR-03
- 前提与数据：老板账号处于二店会话，余额充足。
- 操作步骤：
  1. 发送「给二店生成运营邀请，有效期 1 天」，核对审批卡并批准。
  2. 发送「给二店生成运营邀请」（不指定天数），核对审批卡并批准。
  3. 发送「给二店生成运营邀请，有效期 30 天」，核对审批卡并批准。
  4. 发送「给二店生成运营邀请，有效期 31 天」（及 0 天/负数边界），观察反馈。
- 预期结果：
  1. 步骤 1–3：请求、审批卡、审批记录、实际创建的邀请记录及原位回执五处的门店、角色、有效期完全一致；数据库中 `expires_at - created_at` 分别落在 `1×24h`、`7×24h`、`30×24h` 的 `±5 分钟` 窗口内；回执展示与服务端一致的具体到期时刻，不用相对天数替代。
  2. 步骤 4：超界天数被明确拒绝并说明允许范围（1–30 天），不静默改写为 7 天或 30 天，不创建审批单与邀请。
- 验证方式与证据：真机走总管家审批链路（禁止以设置页 REST 或内存夹具替代）+ 核对 `team_invites.expires_at` 与页面回执截屏。
- 清理：按清理契约清理测试租户数据。

#### TC-04：审批批准后原位续跑、回执补卡与多窗口/长等待同步

- 关联需求：[PRD AC-03](../spec/PRD.md#ac-03批准后无需刷新即可看到结果)、[AC-15](../spec/PRD.md#ac-15全量-a2ui-卡片协议合规7-卡终态同步与脱敏修复)、FR-03、FR-15、NFR-01
- 前提与数据：老板在窗口甲和窗口乙同时打开同一二店会话。
- 操作步骤：
  1. 窗口甲发起运营邀请，待审批卡出现后立即在窗口甲点击批准，**不手动刷新页面**。
  2. 再发起一轮邀请审批，保持窗口甲打开并等待约 3 分钟（期间观察网络面板对会话详情/历史接口的请求次数），3 分钟后在窗口甲批准。
  3. 再发起两轮邀请审批：分别在窗口乙点击「批准」与「驳回」，观察窗口甲在不刷新情况下的变化。
  4. 另验证直建成员、重置密码或 OAuth 授权恢复路径在批准/授权完成后，同样在原轮产出回执卡且不刷新可见。
- 预期结果：
  1. 批准后窗口甲无需刷新即把审批卡收敛为已批准态，不再同时提示等待同一审批，随后在原轮紧贴展示「邀请链接已生成」回执卡（含门店、角色、到期时刻与复制入口）。
  2. 等待 3 分钟的正常待审批期间，窗口甲不因无业务帧而周期性轮询会话详情或历史接口（除进页首次加载外请求数为 0）；3 分钟后批准仍自动完成续跑并展示回执。
  3. 窗口乙批准后窗口甲同步收敛并展示回执；窗口乙驳回后窗口甲同步收敛为已驳回态且不创建邀请。
  4. 直建成员、重置密码与 OAuth 恢复路径同样正常落盘并展示回执卡，无双卡重复。
- 验证方式与证据：真机双窗口浏览器 + 网络面板请求记录截图 + 刷新前后对照。
- 清理：按清理契约清理测试租户数据。

#### TC-05：审批半开断流看门狗、只读「查看进度」、重复提交幂等与自动放行防重

- 关联需求：[PRD AC-03](../spec/PRD.md#ac-03批准后无需刷新即可看到结果)、FR-03、BR-05、NFR-01
- 前提与数据：老板在窗口甲打开待审批的邀请卡片；另准备可拦截/挂起 SSE 流的网络代理或浏览器路由拦截能力。
- 操作步骤：
  1. 在批准前仅使窗口甲的会话实时流保持挂起无响应（不阻断审批提交请求），随后在窗口甲点击批准（并测试快速双击批准按钮）。
  2. 观察窗口甲在无字节超过看门狗阈值（30 秒）后的状态变化，以及是否出现只读「查看进度」入口；点击「查看进度」观察追平结果。
  3. 在后端/接口层用同一幂等键重放审批提交请求，并另在开启自动放行（无审批单）的场景下模拟崩溃恢复重放邀请创建。
- 预期结果：
  1. 快速双击或同键重放审批提交不会产生第二条邀请，同键重放响应仍返回当前轮次状态；前端遇冲突/幂等命中只做只读刷新，不出现「重新批准」按钮。
  2. 实时流挂起超时后仅触发一次只读快照核对，若仍未收敛则展示只读「查看进度」；点击后只读追平最新回执，不重发写操作。
  3. 无论经审批单还是自动放行恢复重放，同一业务意图在 `team_invites` 中均严格只有 1 条记录，计费仅结算一次。
- 验证方式与证据：真机浏览器断流模拟 + 后端 PG/Redis 幂等重放集成验证，留存网络抓包与 `team_invites` 计数。
- 清理：恢复浏览器网络拦截，按清理契约清理测试租户数据。

#### TC-06：邀请回执按权限复制（含长会话历史页）、失效拦截与全通道脱敏

- 关联需求：[PRD AC-04](../spec/PRD.md#ac-04邀请回执按权限可见可复制)、FR-04、BR-04、BR-12、NFR-02、[design_review R3-01](../review/design_review.md)
- 前提与数据：
  - 老板在二店会话成功生成邀请（以及一条超过 50 条历史消息、邀请回执位于翻页历史中的长会话；以及一条已被撤销/过期的邀请回执）。
  - 会话已共享给运营账号（无 `team.manage`）；另预置一条包含旧版明文邀请路径的历史会话消息用于验证历史同批保护。
- 操作步骤：
  1. 老板在当前页与超过 50 条消息的历史翻页中点击有效邀请回执卡的「复制邀请链接」，检查按钮反馈与剪贴板内容。
  2. 老板点击已被撤销/过期的邀请回执卡的「复制邀请链接」。
  3. 老板点击本轮回答的「复制回答」，检查剪贴板内容。
  4. 运营账号打开该共享会话（含新回执与旧版历史含明文路径的消息），查看界面展示与所有网络响应（会话详情、历史分页、SSE 事实轨、SSE 预览轨 `text.delta`/`thinking.delta`、工具消息）。
  5. 抽查后端 API、Agent Worker 结构化日志及审计日志中关于本次邀请的记录。
- 预期结果：
  1. 步骤 1：老板在当前页与历史翻页中均可复制出带完整域名的可访问邀请链接，按钮在 1.5 秒内切换显示「已复制」。
  2. 步骤 2：已撤销或过期邀请拒绝复制，界面给出明确错误提示且不写入剪贴板。
  3. 步骤 3：「复制回答」只复制可见正文，不包含 `/invite/` 路径、完整 URL 或裸 token。
  4. 步骤 4：运营账号在界面只看到「邀请链接仅对有权限的操作人可见」且无复制按钮；所有读者（含老板与运营）的正文、思考、工具消息、卡片原始字段、回答复制及实时流均不包含明文 `token` 字段、`/invite/` 路径、完整链接或脱离路径单独出现的本会话 token。
  5. 步骤 5：结构化日志与审计日志仅记录 `inviteId`，无任何明文凭证。
- 验证方式与证据：双账号真机浏览器 + 网络响应体扫描 + 剪贴板与日志抽查。
- 清理：按清理契约清理测试租户数据。

#### TC-07：共享会话撤权、成员降权或换账号后旧窗口实时回收复制能力

- 关联需求：[PRD AC-04](../spec/PRD.md#ac-04邀请回执按权限可见可复制)、FR-04、BR-04、[design_review R3-01](../review/design_review.md)
- 前提与数据：老板甲将含有效邀请回执的会话共享给同企业另一位具备 `team.manage` 的老板乙（或测试账号）；窗口甲为老板甲，窗口乙为老板乙且已打开该会话看到复制入口。
- 操作步骤：
  1. 老板甲在窗口甲撤回该会话的共享（改为私有）。
  2. **不刷新窗口乙**，观察窗口乙的状态变化，并立即尝试在窗口乙点击「复制邀请链接」。
  3. 另测权限降级场景：将老板乙降权为运营后，在窗口乙未刷新情况下点击「复制邀请链接」及等待心跳周期结束。
  4. 核对老板甲自己的窗口仍保持可用并可正常复制。
- 预期结果：
  1. 撤回共享后，窗口乙通过跨实例实时唤醒关闭连接、清除本地复制入口；即使在断流瞬间点击复制，服务端鉴权仍拒绝并提示无权复制，剪贴板不写入链接。
  2. 降权后窗口乙点击复制立即失败关闭并弹出清晰错误提示，不静默吞错。
  3. 老板甲本人窗口不受误伤，仍可正常复制有效邀请链接。
- 验证方式与证据：真机双浏览器上下文并发操作 + 抓包确认 403/404 与界面原位提示截图。
- 清理：按清理契约清理测试租户数据与双方登录态。

#### TC-08：计划卡合法渲染、原位更新与旧版坏帧安全降级

- 关联需求：[PRD AC-05](../spec/PRD.md#ac-05计划卡可渲染可回放)、FR-05、BR-06
- 前提与数据：老板账号在工作台发起需多步执行并生成任务计划的复杂请求；另准备包含历史遗留 `srf_plan_*` 帧的会话夹具。
- 操作步骤：
  1. 在工作台触发任务计划创建、步骤更新直至完成，实时观察计划卡渲染，随后刷新页面回放。
  2. 展开与收起计划详情。
  3. 打开含历史遗留 `srf_plan_*` 坏帧的会话。
- 预期结果：
  1. 新计划卡实时创建、更新与刷新回放均正常渲染且在同一计划卡原位更新，步骤可展开也可收起，界面不出现协议错误或裸参数。
  2. 历史遗留坏帧降级展示可读任务摘要与有效操作，不向商家暴露内部协议报错原文。
- 验证方式与证据：真机浏览器实操 + 校验新计划卡通过共享 A2UI v1.0 协议校验器。
- 清理：按清理契约清理测试租户数据。

#### TC-09：知识库纯文字、纯图片、图文联合按模态分流审核与 2000/2001 字窗口

- 关联需求：[PRD AC-11](../spec/PRD.md#ac-11审核按模态分流)、FR-11、BR-11
- 前提与数据：
  - 本地真机 PG + Redis + Job Worker + 真实模型网关（**严禁 mock `moderation.check`**），且 `safety.moderation` 策略链已挂载文本输入审核 Pro、图片输入审核与图文联合审核三类模型。
  - 准备测试素材：① 纯文字标准问答（短文本与 2001 字边界文本，按 Unicode 字符数计算）；② 纯图片资料（含 1 张与 N=17 张批量边界）；③ 同一条同时含文字（含 2001 字）和 2 张附件图的标准问答。
- 操作步骤：
  1. 依次提交上述纯文字（短文、2000 字、2001 字）、纯图片（1 张、17 张）与带图标准问答入库，等待入库任务完成。
  2. 核对入库状态与本次测试租户在 `model_invocation_logs` 中的审核调用记录。
- 预期结果：
  1. 纯文字标准问答全部入库成功，日志中全部命中文本输入审核模型（无图片模型记录）；2001 字文本产生 `t0`、`t1` 两条文字窗口审核记录，不截断只审前缀。
  2. 纯图片资料原图全部命中图片输入审核模型（17 张产生 17 条图片审核记录）；即使系统派生了图片描述文本（另走文字审核），也不得落入图文联合审核模型。
  3. 带图标准问答按「文字窗口 × 附件图片」逐对走图文联合审核模型并入库成功。
  4. 本测试租户 `moderation.check` 真实日志行数为 0 时直接判失败。
- 验证方式与证据：真机入库端到端 + 查询 PG `model_invocation_logs`（按 `tenant_id`、`capability_family`、`model_key`、`idempotency_key` 核对）。
- 清理：按清理契约清理测试租户的知识库文档、切片、文件及审核日志。

#### TC-10：切片改正文（无图/带图）按模态审核、同步 429 快速失败与缺模 Fail-Close

- 关联需求：[PRD AC-11](../spec/PRD.md#ac-11审核按模态分流)、FR-11、BR-11
- 前提与数据：已有入库完成的无图切片与带图切片各 1 条；另在独立隔离窗口下验证缺模与同步限流场景。
- 操作步骤：
  1. 编辑无图切片正文为 2001 字合规文本并保存；编辑带图切片正文为含文字的合规文本并保存；另提交含违规词的正文尝试保存。
  2. 在带图/无图切片改正文接口遇到审核通道限流（429）时观察响应时间与提示。
  3. 临时从共享 `safety.moderation` 策略链中移除图文联合审核模型（或停用该资产）并刷新配置缓存，随后提交一条带图标准问答入库；验证完成后立即在 `finally` 恢复原策略链并失效配置缓存。
- 预期结果：
  1. 无图切片 2001 字保存后产生 2 条文字窗口审核记录；带图切片保存后按窗口 × 图片走图文联合审核（不绕过联合审核）；违规正文被 Fail-Close 拦截，展示可读提示（「内容未通过安全审核，请修改后重试」），不暴露模型服务码且不留下半更新。
  2. 同步切片改正文遇 429 立即快速返回可读繁忙提示，不长等 65 秒卡死网关，原正文不被部分修改。
  3. 缺少对应模态模型时，带图问答直接 Fail-Close 失败并给出清晰不可用原因，绝不跨模态降级到纯文字或纯图片模型。
- 验证方式与证据：真机接口/页面操作 + `model_invocation_logs` 核对 + 恢复后复查策略链配置正常。
- 清理：必须在 `finally` 恢复共享 `safety.moderation` 策略链与模型状态，失效 `ls:sys:model_runtime:config_ver`；删除测试租户数据。

#### TC-11：全系统 17 能力包完整可见与高风险写/扣费权限及余额最前置拦截

- 关联需求：[PRD AC-14](../spec/PRD.md#ac-14全系统-17-个能力包可见且高风险审批权限闭环)、FR-14、BR-02、BR-08
- 前提与数据：PRO/ENTERPRISE 套餐测试企业，含老板账号（余额充足）、零余额老板账号、运营账号（无 `content.publish` 与高风险写权限）；未绑定企微连接器。
- 操作步骤：
  1. 老板在工作台发起会话，核对总管家静态内省上下文中全部 17 个能力包的注入情况（尤其是尾部 GEO、爆款、企微、联网、媒资、桌面包）。
  2. 使用运营账号依次尝试触发视频生成、GEO 批量分发、爆款提交/发布等高风险工具。
  3. 使用零余额老板账号尝试触发 GEO 探测、爆款拆解/草稿生成、主动托管立即执行等扣费消耗型工具。
  4. 在未绑定企微的企业下，由老板尝试触发企微渠道活码、关键词或托管交回工具；另对已处于 AI 托管状态的企微会话尝试再次交回托管。
- 预期结果：
  1. 全部 17 个能力包完整可见，无静默截断。
  2. 运营越权调用在审批前即被拦截，审批表中新增行数为 0。
  3. 零余额账号调用消耗型工具时，逾额预校验最前置拦截并提示积分不足，不先弹出审批卡再报错，审批表新增行数为 0。
  4. 未绑定企微或已处于托管状态时，前置守卫直接拦截并给出原位原因说明，不创建无效审批单，且爆款工具不返回假预览数据。
- 验证方式与证据：真机 PG/Redis 集成测试 + 端到端对话验证，断言 `hitl_approvals` 零新增。
- 清理：按清理契约清理测试租户数据。

#### TC-12：14 个门店级工具审批归属、跨店禁渐进授权与老板全局/跨店视角

- 关联需求：[PRD AC-14](../spec/PRD.md#ac-14全系统-17-个能力包可见且高风险审批权限闭环)、FR-14、BR-01、[design_review R3-03](../review/design_review.md)
- 前提与数据：多店测试企业（总店、二店），总店与二店各自挂载独立知识库与企微会话；为总店预置含 `sys_wecom_prepare_handback` 及一项带 `storeId` 入参工具的渐进授权记录。
- 操作步骤：
  1. 分别触发 14 个门店级 HITL 工具（覆盖门店管理、团队邀请/直建/更新、建知识库、经营画像/团队规范、托管提案、线索创建、GEO 锚点页、企微渠道码与企微交回托管），检查每条审批单记录的 `store_id`。
  2. 老板在总店会话中跨店点名二店触发上述已开启总店渐进授权的工具（含无 `storeId` 入参的企微交回托管，指向二店企微会话）。
  3. 老板切至企业全局视角执行 GEO 发布/POI 审计，并在总店会话中显式指定检索二店知识库。
- 预期结果：
  1. 全部 14 个门店级工具生成的审批单 `store_id` 精确等于目标门店（含企微交回托管落到该企微会话所属门店）。
  2. 总店开启渐进授权后，跨店点名二店（含企微交回托管）均不得自动放行，必须弹出审批卡由老板确认。
  3. 老板全局视角下 GEO 发布正常执行、POI 审计无硬编码假门店回落；显式指定二店知识库检索可正常命中，不被当前总店上下文静默过滤。
- 验证方式与证据：真机 PG/Redis 集成测试 + 核对 `hitl_approvals.store_id` 与检索命中结果。
- 清理：按清理契约清理测试租户数据。

#### TC-13：全量 A2UI 协议合规、12 卡终态与跨会话回放同步、视觉单图标与手机号脱敏

- 关联需求：[PRD AC-15](../spec/PRD.md#ac-15全量-a2ui-卡片协议合规7-卡终态同步与脱敏修复)、FR-15、BR-05～BR-07、[design_review R3-02/R3-05](../review/design_review.md)
- 前提与数据：测试企业中含无昵称仅登记手机号的成员；准备覆盖全部 12 张业务审批卡（含 7 张新增收口卡：托管配置、GEO 锚点同步、GEO 发布、GEO 批量分发、爆款草稿、企微活码、企微运维）及 4 个待修协议业务包（爆款、企微、桌面、超 120 字标题知识库入库）的样本数据。
- 操作步骤：
  1. 依次触发爆款、企微、桌面及超 120 字标题的知识库入库卡片，观察渲染与控制台/网络错误。
  2. 对全部 12 张审批卡分别验证实时 SSE 推送（批准、驳回、超时过期、取消）及刷新回放、跨会话引用回放；同时以无权读者查看确认卡（含知识库切片编辑、通用审批与临时雇佣卡）。
  3. 检查已收敛审批卡的图标与色调、非内容审批的合规文案、审批详情弹窗操作回调、GEO 引用证据弹窗及企微活码复制域名。
  4. 检查无昵称成员在经营概览、审批列表/详情及会话快照中的展示名称；验证线索交接备注透传与敏感词黑名单审批卡字段完整展示。
- 预期结果：
  1. 全部卡片发射时及经回放/SSE 更新后均通过共享 A2UI v1.0 校验，界面零协议报错。
  2. 12 张审批卡（含跨会话引用与超时清扫事件）在实时与刷新后均准确收敛终态；无权读者看到禁用态与不可操作提示，无法点击确认按钮。
  3. 收敛态仅显示单个语义图标（消除双打勾 `✓ ✓`），驳回/过期/取消不显示绿色勾选；非内容审批不再出现「已完成发布前合规检查」；企微活码复制带完整可访问域名；审批详情与引用证据弹窗交互正常。
  4. 概览、审批与快照响应中对无昵称成员仅展示脱敏手机号（如 `138****1234`），用明文手机号正则扫描为 0 命中；线索交接备注与黑名单审批字段无丢失。
- 验证方式与证据：协议校验单测 + 前端卡片/reducer 单测 + 真机回放与响应正则扫描。
- 清理：按清理契约清理测试租户数据。

---

### 二、第二批：工作台单轮体验、费用、5 态控制条、偏好与知识引用

#### TC-14：单轮唯一管家身份、单行进展胶囊与双向可展开/收起过程

- 关联需求：[PRD AC-06](../spec/PRD.md#ac-06一轮一次身份与可收起过程)、FR-06、BR-07、UI-01
- 前提与数据：商家用户在工作台发起一轮包含知识检索、多步计划与审批恢复的复杂任务。
- 操作步骤：
  1. 实时观察从发送请求到审批续跑最终交付的全过程。
  2. 点击进展胶囊展开详细步骤轨，再点击收起。
  3. 加载更早历史消息、切换菜单返回、断线重连并整页刷新，核对单轮结构。
  4. 点击最终回答下方的「复制回答」，核对剪贴板内容。
- 预期结果：
  1. 整轮（含审批卡与先于正文到达的实时挂起卡）共用顶部唯一一次管家头像与身份栏。
  2. 执行中展示一句商户可读中文业务进展（无「执行业务工具处理」等泛化占位）；完成后展示真实终态圆点（成功/部分完成或中断/失败）与事实摘要；展开后可再次收起。
  3. 界面不显示「深度思考过程 N 字」字数统计，默认不暴露原始推理、工具标识、内部 ID 或协议错误。
  4. 实时、历史翻页、切页重入、重连与刷新后的单轮结构完全一致；「复制回答」仅复制最终可见正文。
- 验证方式与证据：AI 浏览器真机走查 + 实时与刷新前后对比截图。
- 清理：按清理契约清理测试租户数据。

#### TC-15：单轮唯一费用汇总、停止待核算与零余额最前置拦截

- 关联需求：[PRD AC-07](../spec/PRD.md#ac-07一轮一处费用且未知不显示为-0)、FR-07、BR-08、UI-01
- 前提与数据：正常余额老板账号（用于完成、暂停后继续、执行中手动停止）与零余额账号（用于余额不足预检）。
- 操作步骤：
  1. 完成一轮含工具调用的任务，记录实时底部费用，随后刷新页面再次核对，并与数据库该轮 `agent_runs.consumed_credits` 对照。
  2. 发起一轮任务并在执行中暂停、另发起一轮进入待审批，观察暂停态与待审批态是否提前出现最终消耗。
  3. 发起一轮长生成任务并在流式输出中途点击「停止」，待进入取消态后观察本轮费用说明并刷新复核，同时核对数据库冻结记录状态。
  4. 使用零余额账号带文本、附件与技能发送消息，观察拦截提示与输入区状态。
- 预期结果：
  1. 每轮底部仅有一处权威费用汇总，刷新前后数字完全一致且与 `agent_runs.consumed_credits` 账本汇总一致；结算中与已扣文案明确区分。
  2. 暂停态与待审批态不提前显示最终费用。
  3. 停止且用量未知的任务展示「已停止，费用待核算」及冻结说明，不误释放既有冻结也不把冻结当已扣。
  4. 零余额账号最前置拦截，展示「可用积分不足」与已知余额，不出现「还差 0 / 预计消耗 0」，且原始输入文本、已选附件与技能保留不丢失。
- 验证方式与证据：真机浏览器 + PG `agent_runs`、`credit_holds` 对账。
- 清理：按清理契约清理测试租户数据。

#### TC-16：5 态控制条与发送模式二选一、失败重试清稿、跨店提示与上滚防抢位

- 关联需求：[PRD AC-08](../spec/PRD.md#ac-08任务控制与草稿不错位)、FR-08、BR-09、UI-01
- 前提与数据：多店老板账号（总店与二店各有历史会话），可触发执行中、待审批、已暂停、失败重试与长回答流式输出场景。
- 操作步骤：
  1. 依次在空闲、执行中、等待审批、已暂停、取消中 5 种状态下核对上方任务控制条按钮与底部发送模式控件。
  2. 在执行中与已暂停状态下分别测试选择「下一条执行」（进入队列）与「补充当前任务」（作用于当前轮，暂停态标明继续后生效）。
  3. 断网发送触发失败，恢复网络点击重试；另测重试前用户已修改输入区草稿后点击重试。
  4. 切至二店后尝试打开总店的历史会话。
  5. 在长回答持续流式输出期间向上滚动阅读前文，观察滚动条位置。
- 预期结果：
  1. 空闲隐藏控制条与模式控件；执行中显示「暂停」「停止」；等待审批**隐藏「暂停」**并突出「查看待确认」（点击滚至并高亮审批卡）与弱化「取消本轮」；已暂停突出主按钮「继续执行」及待生效补充条数；取消中禁用重复操作。
  2. 发送前明确可选「下一条执行」或「补充当前任务」，行为与文案完全一致，无语义反转。
  3. 失败重试成功后，若输入区仍等于已发送快照则清空草稿，若用户已编辑新内容则保留新草稿。
  4. 跨店打开历史会话弹出提示「该对话属于其他门店，切换后可打开」，提供一键切店并保留返回路径，不静默跳空白新会话。
  5. 用户主动上滚阅读时，新流式内容到达不强制抢回底部。
- 验证方式与证据：AI 浏览器真机交互录制/截图（含桌面宽度与 390px 窄屏）。
- 清理：按清理契约清理测试租户数据。

#### TC-17：深度思考与联网三态偏好按用户+企业持久化及多维草稿隔离

- 关联需求：[PRD AC-09](../spec/PRD.md#ac-09偏好与草稿隔离)、FR-09、BR-10
- 前提与数据：两个不同账号（或同一用户在两个不同企业），且其中一处可模拟某项能力不可用状态。
- 操作步骤：
  1. 用户甲在企业 A 开启「深度思考」并切换「联网搜索」为开启（及自动/关闭三态），发送一条消息后依次切换至知识库再返回工作台、整页刷新、新建会话，观察界面状态并抓包核对发送请求体中的思考与联网参数。
  2. 在企业 A 总店会话输入未发送草稿，切换至二店或另一会话再切回，核对草稿隔离情况。
  3. 退出登录换账号乙，或切换至企业 B，观察深度思考、联网偏好与草稿是否串用上一主体。
  4. 当联网或深度思考能力不可用时，检查控件状态与原因提示。
- 预期结果：
  1. 同一用户在同一企业内，发送后、切菜单、刷新与新建会话均保持最后选择的深度思考与联网状态，且实际发出请求的取值与界面一致。
  2. 换账号或换企业后独立读取对应主体偏好，不串用上一主体设置。
  3. 未发送草稿按会话、用户、企业、门店四维隔离，与全局偏好及临时附件/技能互不干扰。
  4. 能力不可用时控件禁用并明确说明不可用原因。
- 验证方式与证据：真机浏览器 + 网络请求体截图验证。
- 清理：清理浏览器测试存储键及测试租户数据。

#### TC-18：企业知识引用五态区分、原文 Modal 权限核验与联网来源分区

- 关联需求：[PRD AC-10](../spec/PRD.md#ac-10引用可核对且不暴露内部编号)、FR-10、BR-07
- 前提与数据：依赖 TC-09 已真实入库的标准问答/文档（含标题与章节/页码）；另准备无匹配内容的问题、开启联网的提问，以及一篇随后删除或收回权限的文档。
- 操作步骤：
  1. 针对已入库文档提问并要求注明来源，观察回答下方的来源卡片；点击引用条目打开原文片段弹窗。
  2. 提出企业库无匹配的问题，以及联网开启时的外部资讯问题，观察来源区展示。
  3. 将原命中文档删除或对当前测试账号收回权限后，再次点击历史回答中的引用条目（或重新查看）。
  4. 模拟检索故障场景，观察状态区分。
- 预期结果：
  1. 界面清晰区分未检索、零命中（「未找到可引用的企业资料」）、命中未采用、确实引用与检索故障五种状态。
  2. 企业知识引用展示文档标题及可用页码/章节，点击以居中 Modal 展示有权限原文片段（不使用抽屉），全文与卡片均不出现内部文档编号或切片编号。
  3. 文档已删除或当前用户无权查看时，停止展示原文片段并给出明确原因解释。
  4. 联网来源与企业知识引用分区独立展示。
- 验证方式与证据：AI 浏览器真机验证 + 弹窗截图与响应体检查（无内部 ID）。
- 清理：按清理契约清理测试租户数据。

---

### 三、第三批：意图澄清、既有能力回归与 UI/无障碍专项

#### TC-19：目标齐全直出邀请审批卡、加入申请准确路由与防内部 ID 泄露

- 关联需求：[PRD AC-12](../spec/PRD.md#ac-12目标明确时不再先要文字确认)、FR-12、BR-02
- 前提与数据：多店测试企业，老板账号登录，库中存在 1 条待处理的团队加入申请（`PENDING`）。
- 操作步骤：
  1. 老板发送「给二店生成运营邀请，有效期 1 天」（另测中文同义词「运营专员」「运营决策」）。
  2. 老板发送「生成邀请」（缺少门店与角色），观察追问方式。
  3. 老板发送「查一下有没有待处理的团队加入申请」，观察结果并核对本轮工具调用记录。
- 预期结果：
  1. 目标门店、角色、期限齐全时直接弹出邀请审批卡，不先要求文字二次确认；中文同义词准确映射为运营角色。
  2. 缺项时仅针对缺失字段简短补问。
  3. 查询加入申请准确命中待处理申请；在数据库 `agent_events` 中核对本轮 `tool/call` 仅调用团队加入申请查询工具，未误调通用审批列表工具；所有回复正文不泄露内部 ID。
- 验证方式与证据：真机端到端对话 + 查询 PG `agent_events` 核对 `payload_json->>'toolName'`。
- 清理：按清理契约清理测试租户数据。

#### TC-20：既有能力回归、异常原位修复提示与窄屏/键盘/UI 门禁审计

- 关联需求：[PRD AC-13](../spec/PRD.md#ac-13既有能力回归)、FR-13、NFR-03、NFR-04
- 前提与数据：929 全部批次实现完成后，构建并启动本地商家端与后端真实服务。
- 操作步骤：
  1. 按 PRD AC-13 逐项回归既有能力：会话管理（新建、重命名、归档/恢复、搜索、删除）、技能选择与移除、连接器空态、附件上传与非法类型拦截、联网调用、合规标注与替换建议、审批中心列表与详情、管家设置（经营画像/个人偏好/团队规范）、主动托管（新建/暂停/记录查看）、管家播报与查看进度。
  2. 验证外部系统未连接、桌面端离线、合规拦截三类异常场景的原位原因说明与下一步指引。
  3. 在 390px 窄屏宽度与桌面宽度下走查主路径，测试键盘 Tab 导航、中文输入法组合态回车不误发、按钮可访问名称、展开/收起状态与异步状态播报。
  4. 核对项目约束门禁 `pnpm check:constraints` 及 `web-design-guidelines` 离线逐行审计结果（零紫色、`@lingshu/ui` 复用、零原生控件、工作台零抽屉）。
- 预期结果：
  1. 全部既有能力正常可用，异常场景均原位给出原因与可执行下一步，无回归破损。
  2. 390px 窄屏下主按钮与控制区均在视窗内无横向溢出，键盘与输入法可完成发问、审批与复制主路径。
  3. `pnpm check:constraints` 全绿，`web-design-guidelines` 离线逐行审计 P0/P1 清零。
- 验证方式与证据：AI 浏览器真机回归（桌面 + 390px 截图）+ 门禁与逐行审计报告。
- 清理：按清理契约清理测试租户数据。

## 测试数据隔离与清理契约

1. **真实中间件与禁止假绿**：所有涉及数据库、仓储、缓存、队列、鉴权与审核的集成和端到端测试，必须注入本地真机连接串运行（`TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_REDIS_URL=redis://localhost:6379/0`），沿用 `requireTestEnv` / `assertTestPing`，探测失败即停，**严禁 `skipIf` 静默跳过、严禁 mock `moderation.check` 充当 AC-11、严禁内存邀请夹具充当 AC-02**。
2. **租户级隔离**：每组真机测试必须创建独立唯一 `tenantId` 与测试账号，禁止复用或污染开发库既有业务租户，严禁整库清空（`TRUNCATE`）。
3. **PG 精确清理与归零断言**：`afterAll` / `finally` 按测试 `tenantId` 清理以下全部触达表并断言本租户行数为 0（同时确认无关哨兵记录仍在）：
   - 组织与团队：`team_invites`、`team_join_requests`、`users`、`stores`、`tenants`
   - 总管家与审批：`agent_sessions`、`agent_threads`、`agent_turns`、`agent_runs`、`agent_events`、`agent_thread_states`、`agent_ledger_entries`、`hitl_approvals`、`agent_skills`、`tenant_agent_memories`、`proactive_routines`、`proactive_routine_runs`、`proactive_broadcast_items`、`agent_handoffs`、`tenant_agent_bindings`
   - 知识库与存储：`knowledge_bases`、`kb_tenant_mounts`、`kb_documents`、`kb_parent_chunks`、`kb_child_chunks`、`kb_chunk_vectors`、`kb_chunk_assets`、`kb_document_replay_inputs`、`kb_reindex_jobs`、`kb_search_logs`、`storage_file_parse_caches`、`storage_files`
   - 模型、计费与审计：`model_invocation_logs`、`model_async_jobs`、`credit_accounts`、`credit_buckets`、`credit_holds`、`credit_ledger`、`credit_ledger_allocations`、`audit_logs`、`leads`
   - GEO 域（精确展开）：`geo_tenant_states`、`geo_monthly_quotas`、`geo_intent_keywords`、`geo_probe_runs`、`geo_probe_results`、`geo_anchor_pages`、`geo_anchor_slug_redirects`、`geo_syndicate_contents`、`geo_poi_audits`、`geo_source_authority_graph`
   - 企微域（精确展开）：`wecom_connections`、`wecom_kf_accounts`、`wecom_members`、`wecom_corp_tags`、`wecom_tag_mappings`、`wecom_channel_entries`、`wecom_contact_identities`、`wecom_sessions`、`wecom_messages`、`wecom_action_jobs`
   - 爆款与通用能力夹具：复用 [`packages/db/src/testing/viral-fixture-cleanup.ts`](../../../packages/db/src/testing/viral-fixture-cleanup.ts)（`includeRelatedTenantData: true`）与 [`packages/db/src/testing/capability-fixture-cleanup.ts`](../../../packages/db/src/testing/capability-fixture-cleanup.ts)。
4. **Redis 与共享配置恢复**：删除 `ls:{tenantId}:*` 及本次测试用户产生的登录会话键 `ls:sys:session:*`、`ls:sys:user_sessions:*`；TC-10 缺模用例结束后必须在 `finally` 恢复共享 `safety.moderation` 策略链并主动失效 `ls:sys:model_runtime:config_ver`。

## 待确认与补齐事项

### 1. 实施阶段须同步落实的评审条件（来自第三轮评审）
- **R3-01（T3）**：`team.copy_invite_link` 增加 `status === 'ACTIVE'` 校验、失败统一 `throw` + 原位错误提示、成功切换 1.5s「已复制」态，并为 `system_op_confirm` 补齐 `'DIRECT_API'` 动作白名单（对应 TC-06、TC-07）。
- **R3-02（T4）**：补齐 `hitl_approval` / `temp_hire_confirm` / `kb_chunk_edit_confirm` 的 `canDecide` 透传与消费，以及跨会话 `referencedApprovalIds` 改用 12 卡全集（对应 TC-13）。
- **R3-03（T1）**：`db-hitl-gate.ts` 对 `sys_wecom_prepare_handback` 在查询渐进授权前解析 `targetStoreId`，闭合跨店渐进授权绕过（对应 TC-12）。
- **R3-04（T1/T2/T3）**：实施时按仓库真实文件路径落盘（如 `teamInvites` 在 `packages/db/src/schema/tenant.ts`，邀请服务真源在 `packages/core-domains/src/org/invite.service.ts`）。
- **R3-05（T6，P2）**：4 张新增业务审批卡收敛态色调/文案与 `cannotDecideReason` 视觉对齐（对应 TC-13）。

### 2. 需在实施流程补齐的开发测试缺口
- **第一批（T1～T6）**：计划卡测试从假绿 `srf_plan_*` 改为 `sfc_plan_*` 并过校验器；17 能力包内省长度单测；12 张审批卡回放与 SSE 二次协议校验单测；`team_invites.idempotency_key` 唯一冲突回读测试；读者出口与预览轨 256 字符跨帧脱敏单测；`candidateFilter` 同模态过滤与 2001 字拆窗、`updateChunk` 带图/无图审核集成测试。
- **第二批（T7～T9）**：`a2ui.surface` 3 分支 `{ message, turnId }` 信封解包与单轮聚合单测；5 态控制条与发送模式交互单测；偏好与草稿存储键隔离单测；`kb_citations` 五态与权限拦截单测。
- **第三批（T10～T11）**：改动后全量 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。

### 3. 执行前置环境与不可直接自动化项
- **环境与模型前提**：本地 PostgreSQL 16、Redis、API、Agent Worker、Job Worker 与商家端服务正常运行；`safety.moderation` 策略链已挂载 `mod.qianwen.query_security_check_pro`、`mod.qianwen.img_query_security_check`、`mod.qianwen.text_img_security_check` 且上游鉴权可用。
- **不可在常规回归中直接全量自动化的项**（需注明验证替代方式）：
  - **带图 500 条 × 10000 字 × 10 图的 4 小时极限入库耗时（TC-09/T5）**：真机环境不宜每次跑满 30,000 次线上审核调用，通过「4 小时双租约常量一致性单测 + 限流 429 等待重试与心跳续期集成测试 + 真机小批量多图多窗入库」组合验证。
  - **24 小时停止冻结到期自动结算（TC-15）**：不等待真实 24 小时，仅核对当前冻结记录保留且不提前误释放/误记实扣，沿用既有计费补偿单测。
  - **真实短信、生产 COS、桌面执行端真机联动**：按 PRD §7 明确排除在 929 范围外，仅验证商家端原位离线/未连接提示（TC-20）。

---

## 929 增量验收用例与自动化证据（AC-16～AC-20）

| 用例 ID | 关联 AC | 验收路径与预期结果 | 自动化验证入口与结果 |
|---|---|---|---|
| **TC-21** | AC-16 | 同一 `surfaceId`（如 `plan_board`）跨轮更新、加载早期消息前插后始终归回首次出现槽位、保留最新帧且不重复渲染；已处理审批与断线态禁止重复提交 | `apps/web-merchant/src/pages/workbench/workbench-liquid-polish.test.tsx`（通过） |
| **TC-22** | AC-17 | 待确认审批或执行中计划离屏后在顶部一体状态槽按优先级显现（待确认 > 在屏待审批 > 离屏计划），点击居中 Modal 审阅/看完整计划并关闭后恢复原 `scrollTop`；邀请回执下一轮自动收起 | `apps/web-merchant/src/pages/workbench/workbench-liquid-polish.test.tsx` + `WorkbenchMessageFeed` 离屏监听（通过） |
| **TC-23** | AC-18 | `PlanBoardCard` 合并相同进度计数、聚焦下一步、失败按项展开详情；无权/只读态隐藏单步重试/跳过并显示原因；全部完成折叠态保留「展开步骤」与「完整计划」查看已交付摘要 | `packages/ui/src/ai/orchestrator-system-cards.test.tsx`（通过） |
| **TC-24** | AC-19 | 复用 184px 主导航壳层；`+` 菜单收敛为上传附件（按网关能力直列类型）/ 技能 / 连接器 3 项（不含素材库）；连接器支持搜索/过期警示/本轮屏蔽全部/恢复自动；联网搜索支持三态卡片浮层；执行中蓝色文字 `排队发送｜插入补充` 互斥切换 | `apps/web-merchant/src/pages/workbench/workbench-liquid-polish.test.tsx` + `workbench.test.tsx`（通过） |
| **TC-25** | AC-20 | 流式输出中行尾未闭合 `[kb:`/`[web:` 不闪现裸标记；正文与加粗嵌套渲染 18px 引用泡泡并可原位展开摘录与居中 Modal；幻觉编号静默剥离；代码块不误解析；无权项不透原文；合规高亮保 UTF-16 零偏移；44 卡统一 `LiquidSurfaceFrame` 与唯一底部操作栏；`pnpm check:constraints` 与 `web-design-guidelines` P0/P1 清零 | `packages/ui/src/ai/ai-markdown-citations.test.tsx` + `apps/api/src/modules/agent/session-turn-credits-kb-citations.pg-redis.integration.test.ts` + `pnpm check:constraints`（全部通过） |
