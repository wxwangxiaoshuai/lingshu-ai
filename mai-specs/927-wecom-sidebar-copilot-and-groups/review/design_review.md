# Feature 927 技术方案独立评审报告（L4 · 3 位独立评审者）

> Feature：`927-wecom-sidebar-copilot-and-groups` | 评审阶段：技术方案评审（`my-review-design`） | 风险分级：`L4` | 代码基线：`main @ b98fde1`
> 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-15） | 待审方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（v4） · [CODE_DESIGN.md](../design/CODE_DESIGN.md)（v4） · [TECH_DESIGN.html](../design/TECH_DESIGN.html)（v4）
> 最新评审轮次：**第 4 轮复评（2026-12-25）**（保留第 3、2、1 轮历史记录于文末 §7~§9）

---

## 1. 第 4 轮复评总体结论与元数据

| 项 | 结论 / 记录 |
|---|---|
| **第 4 轮复评结论** | **有条件通过（Conditional Pass）**（**0 项 P0 阻断 / 8 项定点接线与边界 P1 条件 / 6 项 P2 建议**）。第 3 轮全部 2 项 P0（`R3-P0-1`~`R3-P0-2`）、7 项 P1（`R3-P1-1`~`R3-P1-7`）与 5 项 P2（`R3-P2-1`~`R3-P2-5`）均已闭环；架构底座、鉴权物理隔离、多租户 RLS、计费零透支与双 UI 门禁已完全收口。本轮三位评审者沿全仓真实源码挖出 8 项小范围精准接线/契约/状态机 P1 条件（均为 3~15 行级补丁，无架构返工风险），**落实为实施前置/编码必选项并经对应自动化验收后即可无阻交付，无需再次发起整轮 L4 架构重评**。 |
| **第 4 轮独立评审者调度记录** | 并行派发 3 位全新只读 `architecture-review` 子代理（未预设通过结论，严格对照 `main @ b98fde1` 真实源码）：<br/>1. **评审者 1（业务契约、权限边界、商业化权益与跨模块一致性）**：`05708794-8c6b-491e-89e4-d43cb2673872` → 独立结论：**有条件通过**（0 P0 / 1 P1 / 2 P2）<br/>2. **评审者 2（安全鉴权、多租户隔离、计费并发、唯一约束与状态机恢复）**：`eba8b14d-8f10-457f-a65a-5d7315f59d54` → 独立结论：**有条件通过**（0 P0 / 3 P1 / 1 P2）<br/>3. **评审者 3（架构复用、减法推演、性能规模、双 UI 门禁与测试可信度）**：`b476abaa-4bf3-4005-aede-4747b994a9f9` → 独立结论：**有条件通过**（0 P0 / 4 P1 / 3 P2） |
| **主审交叉复核与裁决说明** | 主审逐行核验了三位评审者引用的全部关键生产源码，全部 8 项 P1 均 100% 属实并合并去重（归并评审者 1 与评审者 3 共同指出的 `proactive-routine-labels.ts:16` 路径问题至 `R4-P1-7`）：<br/>- `apps/agent-worker/src/system-packs/sys-wecom.pack.ts:138` & `packages/agent-runtime/src/core/system-pack-governance.ts:580`（证实 **R4-P1-1**）；<br/>- `CODE_DESIGN.md §2 & §6` 可空 `dispatchedAt` 与 72h 复合游标耦合（证实 **R4-P1-2**）；<br/>- `packages/core-domains/src/wecom/services/wecom-tag-enrich.service.ts:288,394` & `wecom-handoff-mute.service.ts:105`（证实 **R4-P1-3**）；<br/>- `packages/db/src/repositories/wecom-action-job.repository.ts:359`（证实 **R4-P1-4**）；<br/>- `packages/shared/src/jobs-labels.ts:36-99` & `jobs.ts`（证实 **R4-P1-5**）；<br/>- `apps/agent-worker/src/worker-app.ts:926-955` & `apps/job-worker/src/worker-app.ts:1414-1443`（证实 **R4-P1-6**）；<br/>- `packages/db/src/repositories/recovery-audit.repository.ts:479-499` & `packages/shared/src/proactive-routine-labels.ts:16-28`（证实 **R4-P1-7**）；<br/>- `packages/db/src/repositories/wecom-nurture-sync.repository.ts:386-403`（证实 **R4-P1-8**）。 |
| **第 3 轮问题闭环进度** | **全部闭环（14/14）**：`R3-P0-1`（`resolveAssetsForWecomDispatch` 防未分店越权 + `searchSidebarAssets` + `/media/prepare` 锁店）、`R3-P0-2`（入池局部上下文消除 `assertLeadStoreAccess` 403 死锁 + `LeadSidebarPort` 多跟进人真源）、`R3-P1-1`（`proactive-routine.executor.ts` 同事务调 `fanoutBroadcastInTx` 落库三类播报）、`R3-P1-2`（`wecom-identity.service.ts:96` `identity.isFriend` + 群 diff 走身份服务；同源扩展至既有 3 处见 `R4-P1-3`）、`R3-P1-3`（`ComplianceHit` 兼容适配与 `worker-app.ts:985` 保留 `hits`）、`R3-P1-4`（双端三分支 `orange/blue/gray` + `LOST_OBJECTION` + `.slice(0,10)` + `TRIAL` 降级）、`R3-P1-5`（`groupHealthService` 必填覆盖三端）、`R3-P1-6`（952 绑案校验与 `command` 前置幂等重放；叠加 `dispatchedAt` 联动与 `recovery-audit` 见 `R4-P1-2`/`R4-P1-7`）、`R3-P1-7`（72h 两路游标与部分索引；叠加 `dispatchedAt` 非空见 `R4-P1-2`），以及全部 `R3-P2-1`~`R3-P2-5` 与 `TECH_DESIGN.html`（v4）同步。 |

---

## 2. 第 4 轮阻断项（P0，共 0 项）

- **无 P0 阻断项**。

---

## 3. 有条件通过必须落实的 P1 条件清单（共 8 项，编码负责人落地并在验收测试强断言）

| 编号 | 条件摘要 | 来源 | 真实源码核验证据 | 触发反例与影响 | 最小可执行修正与验证方式 |
|---|---|---|---|---|---|
| **R4-P1-1** | **既有 `sys_wecom_prepare_channel_code` 与 `WecomCodeConfirmCardPropsSchema` 须显式收窄为 `'CONTACT_WAY' \| 'KF_LINK'`** | 评审者 1 + 主审复核 | `apps/agent-worker/src/system-packs/sys-wecom.pack.ts:138,284-305`、`packages/agent-runtime/src/core/system-pack-governance.ts:579-586`（`isHardRedline: false`）、`packages/shared/src/wecom.ts:24,177` | 若直接向 `CreateScrmChannelEntryBodySchema` 加 `GROUP_JOIN_WAY` 而未收窄旧工具参数，LLM 调 `sys_wecom_prepare_channel_code` 建群活码会绕过 `isHardRedline: true` 且错渲「微信客服入口」卡片 | 在 `packages/shared/src/{wecom.ts,wecom-api.ts}` 派生 `StandardWecomChannelEntryTypeSchema`（`CONTACT_WAY \| KF_LINK`）与 `CreateStandardScrmChannelEntryBodySchema` 绑定旧工具与 `WecomCodeConfirmCardPropsSchema`；强制群活码唯一走 `sys_wecom_create_group_join_way`。**验证**：T-07 单测断言旧工具拒绝 `GROUP_JOIN_WAY`。 |
| **R4-P1-2** | **进入 `dispatchStatus='DISPATCHED'` 的全部 3 条路径必须回填非空 `dispatchedAt` 并加 `CHECK` 约束，防路 2 72h 游标永久漏扫** | 评审者 2 + 主审复核 | `CODE_DESIGN.md §2` 可空 `dispatchedAt`、`§6` 路 1 暂存箱恢复与 952 `ATTACH_MSGID` 仅改状态未填 `dispatchedAt`、路 2 `WHERE dispatched_at >= $since72h` | 暂存箱恢复或 952 `ATTACH_MSGID` 后 `dispatched_at` 仍为 `NULL`，PG 中 `NULL >= $since72h` 恒为 FALSE，路 2 永久漏扫导致主单永卡 `SENT` | ① 正常派发、路 1 暂存箱恢复、952 `ATTACH_MSGID` 统一写 `dispatchedAt = COALESCE(dispatched_at, now)`；② `0062` 增 `CHECK (dispatch_status <> 'DISPATCHED' OR dispatched_at IS NOT NULL)`，路 2 首轮无游标不拼复合比较。**验证**：T-05/T-06 真机测试覆盖 `UNKNOWN → ATTACH_MSGID → 路 2 收敛 COMPLETED`。 |
| **R4-P1-3** | **既有 930 三处 `contactExternalUserId` 好友判定须同步收紧为 `isFriend && contactExternalUserId`** | 评审者 2 + 主审复核 | `packages/core-domains/src/wecom/services/wecom-tag-enrich.service.ts:288,394`、`wecom-handoff-mute.service.ts:105` | 先扫群活码入群（`isFriend=false`）再聊微信客服，上述 3 处误判为已是好友立即发 `READY` `TAG`，调企微报错或返回空 `followUsers` 误标 `DONE` 永久丢标签 | T-03 将上述 3 处同步改为 `Boolean(identity.isFriend && identity.contactExternalUserId)` 与 `if (!identity?.isFriend \|\| !identity.contactExternalUserId) return { waitFriend: true as const }`。**验证**：T-03/T-05 真机测试覆盖「入群未加微 → 客服转人工/意向抽取 → 保持 `WAIT_FRIEND` → 加好友才唤醒」。 |
| **R4-P1-4** | **`wecom_action_jobs` 租约过期恢复 `recoverExpiredLeasesPlatform` 须纳入 `'FOLLOWUP_REMINDER'`** | 评审者 2 + 主审复核 | `packages/db/src/repositories/wecom-action-job.repository.ts:359`（`inArray(wecomActionJobs.kind, ['INGEST', 'TAG'])`） | `WECOM_FOLLOWUP_REMINDER_PUSH` 消费中崩溃致租约过期，`recoverExpiredLeasesPlatform` 跳过导致提醒永久僵尸且因 24h 冷却丢失提醒 | T-02 将 `wecom-action-job.repository.ts:359` 扩为 `['INGEST', 'TAG', 'FOLLOWUP_REMINDER']`（消费端 `attempts >= 3` 转 `FAILED` 防毒消息）。**验证**：T-06 真机测试模拟 `SENDING` + `leaseUntil < now` 经 `WECOM_ACTION_JOB_SWEEP` 复位 `READY` 并补投。 |
| **R4-P1-5** | **新增 5 个 BullMQ 任务须同步 `jobs-labels.ts` 穷举映射与 `jobs.ts` `MAINTENANCE_JOB_DEFINITIONS`，并挂载 180 天清理** | 评审者 3 + 主审复核 | `packages/shared/src/jobs-labels.ts:36-99`（穷举 `Record`）、`packages/shared/src/jobs.ts:249-563`、`apps/job-worker/src/worker-app.ts:1665-1677` | 漏改 `jobs-labels.ts` 致 TS2739 编译失败；漏注册 `MAINTENANCE_JOB_DEFINITIONS` 致 2 条新定时任务 0 调度；`wecom_sidebar_events` 180 天清理无挂载点 | ① T-01 同步更新 `jobs-labels.ts`、`MAINTENANCE_JOB_NAME_VALUES`、`ASYNC_WORKLOAD_JOB_NAME_VALUES` 与 `MAINTENANCE_JOB_DEFINITIONS`（`*/10 * * * *` 与 `0 4 * * *`）；② 180 天分批清理挂载于每日 04:00 `WECOM_MEMBER_STATUS_RECONCILE` 末尾。**验证**：`pnpm typecheck` + `assertRequiredJobHandlers`。 |
| **R4-P1-6** | **`WecomAssetSearchPort.searchSidebarAssets?` 须设可选，且 `api` / `agent-worker` / `job-worker` 三端同步 3 参 `downloadAssetBuffer`** | 评审者 3 + 主审复核 | `packages/core-domains/src/wecom/ports.ts:276-292`、`apps/agent-worker/src/worker-app.ts:926-955`、`apps/job-worker/src/worker-app.ts:1414-1443` | 设为必填致双 Worker 编译失败；`agent-worker` 审批发 PNG 群发配图忽略第 3 参写死 `.jpg` 后缀 | ① `ports.ts` 将 `searchSidebarAssets?` 设可选（仅 `apps/api` 侧边栏强校验）；② 抽纯函数 `resolveAssetFilenameByMime` 同步接入三端 `downloadAssetBuffer`。**验证**：三端 `typecheck` + `agent-worker` PNG 配图群发单测。 |
| **R4-P1-7** | **952 `recovery-audit.repository.ts:479-499` 补 `WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN` 分支、清洗限长 `evidenceRef`，并修正 `proactive-routine-labels.ts` 路径** | 评审者 3 + 评审者 1 + 主审复核 | `packages/db/src/repositories/recovery-audit.repository.ts:479-499`、`packages/shared/src/recovery.ts:25`（`/^[\w:.-]{1,160}$/`）、`packages/shared/src/proactive-routine-labels.ts:16-28` | 缺核验分支致 952 案件永被 `REJECTED` 无法关闭；原始 `wecomMsgId` 可能超 160 字符或含非法字符撞校验；漏改 `proactive-routine-labels.ts` 致 TS 编译报错 | ① T-02 在 `recovery-audit.repository.ts` 增 `WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN` 分支（查 `dispatchStatus === 'UNKNOWN'`）；② `evidenceRef` 格式化为 `` `wgbd:${dispatchId}:${action}:${(wecomMsgId ?? 'none').replace(/[^\w.-]/g, '_').slice(0, 64)}` ``；③ T-01 更新 `proactive-routine-labels.ts`。**验证**：`typecheck` + 952 `REVIEW → VERIFIED → CLOSED` 真机闭环测试。 |
| **R4-P1-8** | **`wecomNurtureSyncRepository.listFeedbackInsights` 须扩展 `storeIds` / `includePendingSidebarCandidates` 入参与稀疏部分索引** | 评审者 3 + 主审复核 | `packages/db/src/repositories/wecom-nurture-sync.repository.ts:386-403`、`0061` 仅含 `(tenant_id, status, hit_count DESC)` 索引 | 仓储无门店过滤与 7 天豁免参数；默认 `hitCount=1` 候选在 `hitCount DESC` 排序下会被挤出 `TOP3_READONLY` 或大租户 `LIMIT 50` | ① T-02 扩展 `listFeedbackInsights` 支持 `storeIds` 与 `includePendingSidebarCandidates`，`0062` 补稀疏部分索引 `idx_wecom_feedback_pending_sidebar (tenant_id, created_at DESC) WHERE kind = 'SIDEBAR_QA_CANDIDATE' AND status = 'PENDING'`；② `LITE` 做「常规 Top 3 + 待审侧边栏候选（上限 50）」两路并集去重。**验证**：T-02/T-03 真机测试覆盖多店过滤、超 7 天未审与 `LITE` `hitCount=1` 候选可见。 |

---

## 4. 第 4 轮可选优化建议（P2，共 6 项，编码时顺手落位）

1. **R4-P2-1（946 试跑返回值与 `ownerCtx` 套餐校验细节）**：`proactive-routine.executor.ts:512-522` 循环 `fanoutBroadcastInTx` 后返回 `broadcastId: firstBroadcastId` 供 `testRunRoutine` 消费；`wecomGroupHealthService.runDailyPatrol` 直查 `subscriptionRepository.findByTenant` 校验 `ent.allowGroupHealthRoutine`（因 `ownerCtx` 不含 `planCode`）；解绑/换主体/降级对账同步置 `autoGroupHealthEnabled: false`。
2. **R4-P2-2（`LITE` 单店路由校验跨入口类型保持一致）**：`wecomChannelEntryService.createEntry` / `enableEntry` 的配额计数按 `'STANDARD' | 'GROUP'` 分域，但 `!ent.allowMultiStoreRouting` 单店一致性校验仍基于全部已启用入口（`CONTACT_WAY + KF_LINK + GROUP_JOIN_WAY`）的 `storeId` 集合，防多店 `LITE` 借群活码绕过单店限制。
3. **R4-P2-3（`LeadSidebarPort.undoSidebarAction` 注入 `onUndoneInTx` 回调严守跨域表边界）**：参考 `LeadSlaSweepService` 回调模式，`undoSidebarAction` 不在 `lead` 域直写 `wecom_sidebar_events`，改为注入 `onUndoneInTx(tx, undoneActivityId, now)` 由 `wecom` 域完成 `reverted_at` 冲销。
4. **R4-P2-4（`WecomGroupBroadcastConfirmCard` 缩略图预注入保 U8）**：后端 `customCardBuilders` 直接在 Props 注入 `assets: [{ assetId, title, thumbUrl }]`（1A 短时 `cover` 代理 URL），卡片零拉取直接渲染并点击唤起 `media_preview(source:'asset')`。
5. **R4-P2-5（`packages/db/src/client.ts` 顺带补录 928 `wecom-nurture.ts`）**：T-02 修改 `client.ts` 注册 `wecom-sidebar-groups.ts` 时顺带合并 `wecom-nurture.ts`，让运行时租户 SQL 守卫同时覆盖 928+927 全表。
6. **R4-P2-6（`TECH_DESIGN.html:196` 注释措辞微调与 U5 导出 1:1 对齐）**：`TECH_DESIGN.html:196` 图 4 `0061 RLS 放行` 可微调为 `激活连接查询`（`wecom_connections` 属 `0059`）；T-07 新增 `packages/ui` 导出严格与 `apps/web-admin/src/gallery/registry.ts` `covers` 数组 1:1 对齐。

---

## 5. 已确认的业务/架构决策记录（持续有效）

- **1A（30 天有效期）+ 2A（2026-12-25 用户拍板）**：
  - **1A**：932 降级 `news` 卡片采用 30 天 HMAC 匿名只读代理路由 `GET /api/v1/public/wecom-media/:signedToken` + 免登预览页 `/p/wecom-media/:signedToken`（经 `@lingshu/core-domains/assets` 只读端口实时复核租户非冻结/非归档 + `media_assets(ACTIVE+PASS)` + `storage_files(CONFIRMED)` 后 302 短时预签名 URL，视频封面查 `cover_file_id` 空回落默认静图，`/meta` 仅允 `preview` 且子 URL 继承原 `exp` 禁续期）。
  - **2A**：放弃改造 `StorageProviderPort` 与 COS `imageMogr2`，>2MB 图片与 >10MB/非 MP4 视频统一平滑降级为 `news` 卡片（零新 npm 依赖、零云万象依赖）。

---

## 6. 业务测试缺口回传（已可安排 `my-create-test-plan`）

- 方案已通过 L4 复评（有条件通过，0 P0），建议由编排者安排 `my-create-test-plan` 生成 `TEST_PLAN.md`，完整覆盖 PRD `AC-01` ~ `AC-15` 以及四轮评审暴露的全部高危防复发场景（含本轮 8 项 P1 条件对应的自动化断言：旧活码工具拒 `GROUP_JOIN_WAY`、952 `ATTACH_MSGID` → 路 2 72h 游标收敛 + `recovery-scan` `REVIEW → VERIFIED → CLOSED`、入群未加微再聊客服不误发 `TAG`、`FOLLOWUP_REMINDER` 租约过期恢复、`job-worker` 5 任务调度覆盖、三端 PNG 配图上传及 `wecom-feedback` 多店/超 7 天/`LITE` `hitCount=1` 候选可见）。

---

## 7. 历史评审归档：第 3 轮独立评审摘要（2026-12-25）

- **第 3 轮结论**：需要修改（2 项 P0 / 7 项 P1 / 5 项 P2）；独立评审者：`1830e0a6-9eeb-4278-9b2e-5987bd2eac1b`（业务）、`b74798a3-958b-4890-94da-6e37a91efb6b`（安全）、`04d253b9-d093-45c6-afa3-f26e4868549f`（架构/UI）。
- **第 3 轮问题在第 4 轮复核状态**：全部 2 项 P0（`R3-P0-1`~`R3-P0-2`）、7 项 P1（`R3-P1-1`~`R3-P1-7`）与 5 项 P2（`R3-P2-1`~`R3-P2-5`）均已闭环。

---

## 8. 历史评审归档：第 2 轮独立评审摘要（2026-12-25）

- **第 2 轮结论**：需要修改（5 项 P0 / 7 项 P1 / 6 项 P2）；独立评审者：`b3c41b8e-fa0c-499b-be3d-4d03cacb802c`（业务）、`c4fa7261-3b0b-4fbc-b99f-b203a372d8b3`（安全）、`08606f96-e1c1-4947-b80d-ae123702e62d`（架构/UI）。全部问题已于 v3~v4 闭环。

---

## 9. 历史评审归档：第 1 轮独立评审摘要（2026-12-25）

- **第 1 轮结论**：需要修改（9 项 P0 / 8 项 P1 / 5 项 P2）；独立评审者：`3b7b1c27-afbf-43cc-a5f6-77ea691923ff`（业务）、`9754351c-1a2e-4e96-87d7-fc5402c7aa70`（安全）、`54362c83-e944-4d97-b1cd-49be3633620e`（架构/UI）；基线 `pnpm check:constraints` 30/30 通过（`SQL: 62, TS: 1845, UI: 755`）。
