# 企微聊天侧边栏 AI 销冠副驾驶与客户群轻运营闭环 技术方案

> Feature：927 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-25 二审定稿） | Profile：`standard` | 风险分级：`L4` | 模板：[mai-specs/_templates/TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main @ b98fde1` | 版本：v4（依据第 3 轮 L4 独立评审报告定点清零全部 R3-P0-1~R3-P0-2、R3-P1-1~R3-P1-7，并顺带采纳 R3-P2-1~R3-P2-5） | 状态：待第 4 轮复评

[返回需求简报](../BRIEF.md) · [查看供评审代码设计附录](CODE_DESIGN.md) · [查看 HTML 图解审阅版](TECH_DESIGN.html) · [查看独立评审报告](../review/design_review.md)

---

## 需求依据与验收

本方案严格承接 [spec/PRD.md](../spec/PRD.md) 的全部 14 项新增功能需求（`FR-01` ~ `FR-14`）、6 项跨模块契约变更（`930-CH-01`、`928-CH-01`、`928-CH-02`、`944-CH-01`、`946-CH-01`、`934-CH-01`）、12 条核心业务规则（`BR-01` ~ `BR-12`）、5 条非功能约束（`NFR-01` ~ `NFR-05`）与 15 条验收标准（`AC-01` ~ `AC-15`），视觉与交互对照静态高保真原型 [spec/prototype/index.html](../spec/prototype/index.html) 及公用设计真源 [lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)。

### 本轮修订清零清单（v4 对照第 3 轮 L4 独立复评报告）

- **已拍板业务/架构取舍（持续有效：`1A [30天] + 2A`）**：
  - **1A（30 天有效期）**：932 降级 `news` 图文卡采用带 HMAC-SHA256 签名的匿名公开只读代理路由 `GET /api/v1/public/wecom-media/:signedToken`（经 `@lingshu/core-domains/assets` 新增只读端口绕开 `fileQueryPort`，同事务核验租户非归档/非冻结 + `media_assets(status='ACTIVE' AND light='PASS')` + `storage_files(status='CONFIRMED' AND deleted_at IS NULL)` 后 302 短时 COS 预签名 URL；视频 `kind='cover'` 联查 `cover_file_id` 空则回落默认封面静态图绝不 302 `.mp4`；`/meta` 仅允 `kind='preview'` 且子 URL 严格继承原 `exp` 禁续期）+ 极简免登预览页 `/p/wecom-media/:signedToken`。
  - **2A（减法落地）**：放弃改造 `StorageProviderPort` 与 COS `imageMogr2`，>2MB 图片与 >10MB/非 MP4 视频统一平滑降级为带封面 `news` 卡片（零新 npm 依赖、零云万象依赖）。
- **第 3 轮全部 2 项 P0（`R3-P0-1`~`R3-P0-2`）、7 项 P1（`R3-P1-1`~`R3-P1-7`）与 5 项 P2（`R3-P2-1`~`R3-P2-5`）均已逐项闭环**（同时继承第 2 轮全部已闭环加固项），对应设计落点见下表与 [CODE_DESIGN.md](CODE_DESIGN.md)（v4）。

### L4 风险分级与八大业务不变量映射

| 不变量 ID | 不可破坏的业务条件 | 核心保证机制 | 关联 AC | 责任模块 |
|---|---|---|---|---|
| **INV-01** | **双轨免登、防 CSRF（AND 语义）、受限会话物理隔离、租户/订阅全态校验与离职实时熔断**（`BR-01`）：OAuth2 强校验一次性服务端签名 `state`（含 `corpId` 与 `timingSafeEqual`）且 `redirect_uri` 锁 DB `sidebarDomain`；未绑定员工锚定 `wecom_members` 绝不伪造 `users` 假账号；受限会话物理隔离仅限 `/api/v1/wecom-sidebar/*`；离职/停用/撤权/关开关/门店冻结/租户归档或 `INACTIVE`/`TRIAL`/退款失活实时 403 并于事务外驱逐会话；`FROZEN_READONLY` 只读放行 `/js-sdk/sign` | 独立 Fastify 路由插件 `/api/v1/wecom-sidebar/*` + 专属 `requireSidebarAuth({ isWriteAction? })` 守卫（Cookie `ls_wcsid` `HttpOnly; SameSite=Lax` + 复用 `resolveCookieSecure(env)` 兼容本地 HTTP + Cookie 写路由强制 **AND** 校验 `Origin`/`Referer` 白名单与 `X-Requested-With: XMLHttpRequest` + `x-wecom-sidebar-token` 降级，与商家端 `ls_sid` 彻底隔离；`POST /js-sdk/sign` 显式设 `isWriteAction: false` 保留 CSRF 并放行 `FROZEN_READONLY` 只读鉴权，R3-P2-2）；`TenantIdSchema.safeParse` 非法入参统一 401；Redis `GETDEL` 一次性签名 `state`；`verifySidebarSessionLive` 同事务拦截 `!tenant \|\| tenant.status IN ('INACTIVE','TRIAL','ARCHIVED') \|\| tenant.isFrozen`、`!sub \|\| sub.status IN ('INACTIVE','TRIAL','ARCHIVED') \|\| !ent.allowSidebarRealUse`、`user.role === 'platform_admin'`，设 `tenantReadOnly = tenant.status === 'FROZEN_READONLY' \|\| sub.status === 'FROZEN_READONLY'`，事务外执行 Redis 驱逐；`wecom_connections.sidebarRevocationEpoch` + 带 12h TTL 的 `RedisKeys.wecomSidebarMemberSids` 实现单人/全租户 O(1) 驱逐；`change_contact`（`update_user` 仅当 `Status` 显式非空且 `!== '1'`）与每日游标对账实时置 `isActive=false` | AC-01 | `api`, `core-domains/wecom`, `shared`, `db` |
| **INV-02** | **多租户隔离（含 `PlatformTx` RLS 与运行时守卫注册）、三层门店作用域（含未分店协作者素材防越权与 `searchSidebarAssets`）、既有 `/bind` 唯一入口防提权与三态缓存隔离**（`BR-02`）：10 张新表强制 `tenantId: TenantId` + 复用 `0061` FORCE RLS（含 `app.is_platform_admin`）+ 注册进 `packages/db/src/client.ts` `TENANT_TABLE_REGISTRY`；`BOUND_USER` 门店与权限实时以 `users.role + users.storeId` 为准；**未分店协作者严禁越权拉取或发送他店专属素材/他店名片**；收口唯一 `PATCH /scrm/members/:id/bind`（保留 `allowRealBinding` 403 + 校验老板目标引用）严禁店长绑老板或劫持多店老板 `storeId=NULL` 成员；930/928 全写入链路透传 `is_friend` 与 `follow_wecom_userids_json`；10m 胶囊缓存严格三态隔离（`ALL_STORES` / `{storeId}` / `GLOBAL`） | `createTenantScope(tx, tenantId)` + `0062` 迁移 10 表 FORCE RLS + `client.ts` 注册 schema；升级 `packages/core-domains/src/assets/distribution.ts:141` `resolveAssetsForWecomDispatch`（`ctx.role !== 'tenant_owner' && storeId === null` 时强拦 `row.storeId !== null` 抛 403，R3-P0-1）；新增免 `verifyActor`、支持三态 `AssetRange` 与 `IMAGE\|VIDEO` 及 1A `cover` 缩略图的 `searchSidebarAssets`（R3-P0-1）；`POST /media/prepare` 对非老板强锁 `principal.storeScope.resolvedStoreId` 禁信请求体 `body.storeId`；`wecom_contact_identities` 扩 `follow_wecom_userids_json` 与 `is_friend`，升级 `wecom-welcome`/`wecom-identity`/`upsertByUnionidOrExternalId`/`upsertSyncedContactsBatch` 及删好友移出；唯一加固 `PATCH /scrm/members/:id/bind`（保留 `ent.allowRealBinding` 403 + `connector.manage` + 校验原/目标用户非 `tenant_owner` 且属本店 + 老板亦校验目标用户 `ACTIVE && !== platform_admin` 与目标门店本租户有效 + 事务外驱逐，R3-P2-3）；`resolveSidebarStoreScope` 以单查 / `LIMIT 2` 返回 `isMultiStore`；胶囊缓存 `storeScopeKey` 严格区分 `ALL_STORES` / `{storeId}` / `GLOBAL`；域名/校验文件/全员开关强制 `ctx.role === 'tenant_owner'` | AC-02, AC-11 | `db`, `core-domains/wecom`, `core-domains/assets`, `api` |
| **INV-03** | **未入池老好友防污染、未分店协作者免 403 死锁与并发幂等建档**（`BR-03`）：仅打开未建档好友聊天窗不静默写 944；显式点击「1 秒入池」或任一实质业务动作自动顺带建档，多销售并发建档零 23505 冲突，多店未分店协作者选定有效门店入池绝不撞 `assertLeadStoreAccess` 403 死锁 | `GET /single-chat/brief` 零写库只读预览；实质动作统一调 `ensureLeadArchivedForExternalContact`（先校验 `targetStoreId` 属本租户且 `ACTIVE && !deletedAt`，已分店成员锁死 `resolvedStoreId`，仅 `isUnassignedMultiStore` 或老板可传 `pickedStoreId`；`withLock` 按 `(tenantId, externalUserId)` 串行 + **仅在调用 `leadIngestPort.ingestLead` 时传入已校验门店的局部上下文 `{ ...sidebarCtx, storeId: targetStoreId }`**，不削弱全局 `assertLeadStoreAccess` 也不改变 KB/素材侧 `storeId: undefined` 隔离，R3-P0-2；传 `sourceChannel='WECOM_DIRECT'`、`autoHandoff=false` 与稳定 `idempotencyKey` + `upsertByUnionidOrExternalId` 23505 重读兜底）；`LeadSidebarPort` 以企微多跟进人归属为授权真源，严禁复用 `assertLeadStoreAccess` 误拦共客与未分店协作者 | AC-03 | `core-domains/wecom`, `core-domains/lead`, `shared` |
| **INV-04** | **余额 ≥ 2 点最前置、绝对 0 透支、`LITE` 先原子扣次再不可逆扣分 + 失败释冻精准补偿、PLG 提交后触发与 10 分钟三态防重缓存**（`BR-04`）：所有 AI 能力禁触发 `-50` 应急透支；首屏零自动扣次；同作用域同客户同胶囊 10 分钟缓存免重扣；`LITE` 20 次/月仅成功后扣次且 `settleAggregatedCommit` 失败释冻后补偿减次、绝不提前误发 PLG；80%/100% 企微+站内双轨触达老板；耗尽/0 余额时基础能力 100% 可用且一线不见充值按钮 | 复用 928 `assertWecomNurtureCreditOrThrow(..., 2)`（与 `estimateAndHold(2)` 对齐）+ `allowOverdraft: false` + `capOverdraftAtLimit: true`（方案 A）；明确 `COLLABORATOR` `TenantContext` 契约（`userId:'usr_system_wecom'`, `role:'store_operator'`, 透传 `entitlements.planCode`）；927 新增 3 个 `meterKey` 全部声明 `freeOnFailure: true`；**严格执行顺序**：10m 三态缓存命中直返 → 只读预检（余额≥2 + `LITE` 查 PG `used_count < 20` + 成员频控）→ `estimateAndHold(2)` → LLM + 980 → **先 PG 条件原子扣次 `WHERE used_count < 20`** → 成功后再 `settleAggregatedCommit` → **commit 成功后**才落 PLG 标记/写 946 站内播报/旁路企微战报；异常走 `meteringService.releaseHold` 且仅当 `rel.status === 'RELEASED'` 时补偿 `GREATEST(0, used_count - 1)` | AC-04, AC-12 | `core-domains/wecom`, `billing`, `db`, `job-worker` |
| **INV-05** | **980 全量合规闸门（`ComplianceHit` 兼容适配）、微调单次唯一复检、932 真实表/封面实时阻断（1A+2A）与防大群社死红线**（`BR-05`、`BR-06`）：AI 帮回/改写、欢迎语、群发草稿及 `APPROVED_WITH_EDITS` 微调文案 100% 过 980；932 屏蔽未过审与 `BLOCKED`；>2MB 图与 >10MB/非 MP4 视频平滑降级为 30 天 HMAC 代理绝对 URL `news` 卡片（不续期/不越权/视频取封面）；群高意向弹窗零调用 `sendChatMessage` | `WecomComplianceGuardPort.checkFields` 扩展返回 `fields[].hits?: readonly Pick<ComplianceHit, 'start'\|'end'\|'matchedText'\|'severity'\|'legalBasis'\|'suggestedReplacement'>[]`（与 `apps/api/src/app.ts:2017` `guardService` 零冲突编译，并在 `apps/agent-worker/src/worker-app.ts:985` 保留 `hits: f.hits`），经 `wecom-compliance.helper.ts` 纯函数 `toComplianceAnnotations(hits)` 将 `legalBasis → reason`、`suggestedReplacement ?? undefined` 转为 `ComplianceAnnotationItem[]` 供 `ComplianceHighlightedText` 消费（R3-P1-3）；`agent-hitl.service.ts` L754 前规范化 `argsToValidate = { ...orig, contentText: nextContent }` 复用既有 `safeParse`/唯一 980/`computeArgsDiff`，L841/935 统一落库与透传锁定参数；`@lingshu/core-domains/assets` 新增只读代理端口联查 `tenants` + `media_assets(ACTIVE+PASS)` + `storage_files(CONFIRMED & deleted_at IS NULL)`，视频 `kind='cover'` 联查 `cover_file_id` 空则回落默认封面图；`/meta` 仅允 `kind='preview'` 且子 URL 继承原 `exp` 禁续期；`downloadAssetBuffer` 扩 3 参按 `mimeType` 推后缀；`news` 绝对 `https://` 基址优先 `https://${conn.sidebarDomain}` 兜底 `WECOM_PUBLIC_MEDIA_BASE_URL`（生产 `env.ts` `superRefine` 强校验非 localhost `https://`，R3-P2-4）；群高意向弹窗仅绑定 `ww.openUserProfile` + 剪贴板 | AC-04, AC-05, AC-07, AC-09, AC-15 | `core-domains/wecom`, `core-domains/assets`, `compliance`, `api`, `agent-worker`, `web-merchant` |
| **INV-06** | **944 单源幂等写入、ROI 事件联动、持久化 5 分钟防乱序撤回、928 审批锁内 0 误唤醒与跨域解耦 Outbox 到期闭环**（`BR-07`）：`lead_activities` 幂等防弱网重累加成交额；未绑定销售记 `WECOM_MEMBER` 不污染 `assigneeUserId`；仅允许撤回最新推进且同步冲销助攻额与发 ROI 事件；928 强校验 `isFriend` 禁缺行 fallback；预约到期经 `LeadSlaSweepService` 注入回调写 `wecom_action_jobs(kind='FOLLOWUP_REMINDER')` 必达 | `0062` 为 `lead_activities` 增可空列 `idempotency_key` + 部分唯一索引；`LeadSidebarPort` 以企微多跟进人归属鉴权（不调 `assertLeadStoreAccess`）、锁行查重 + 23505 兜底 + 接入 `LeadDomainEventBus`；`undoSidebarAction` 校验最新推进并置 `wecom_sidebar_events.reverted_at`；`SET_FOLLOW_UP` 固化 `metadataJson.sidebarFollowUpWecomUserId`、`COMPLETE_FOLLOW_UP` 闭环；`WECOM_ACTION_JOB_KINDS` 增 `'FOLLOWUP_REMINDER'`，`LeadSlaSweepService` 注入 `onFollowUpDueInTx`/`onFollowUpDueAfterCommit` 回调（仅存在激活 `wecom_connections` 时写 `wecom_action_jobs(kind:'FOLLOWUP_REMINDER')` 且即使站内接收人为空也计入 `followUpAlertedIds`），`WECOM_ACTION_JOB_SWEEP` 补齐扫描退避补投分支；`wecom-wakeup.service.ts` 强校验 `idRow?.isFriend && !idRow.isDeletedByCustomer` | AC-06, AC-08 | `core-domains/lead`, `core-domains/wecom`, `db`, `job-worker` |
| **INV-07** | **976 待审不截断且双端三分支统一 + 客户群协议硬边界（群 diff 走身份服务禁误唤醒标签 + 日 1 唯一索引含拒收态 + `SENT` 主单态 + 72h 回执截断 + 952 绑案幂等裁决 + 946 三端装配与 `fanoutBroadcastInTx` 播报落库）**（`BR-08`、`BR-09`）：待审 `SIDEBAR_QA_CANDIDATE` 不受 7 天窗口与 `LITE` 截断且工作台卡/PC 面板统一三分支；仅入群未加好友绝不误唤醒 `WAIT_FRIEND` 标签任务；普通活码与群活码全链路分域；`wecom_group_broadcast_targets` 部分唯一索引锁死日 1 上限；群发刚受理落 `SENT` 且回执轮询限定 72h 窗口防永久空扫；952 裁决强校验案件-对象绑定、`dispatchStatus==='UNKNOWN'`、`ATTACH_MSGID` 非空与幂等重放顺序；946 `WECOM_GROUP_HEALTH_PATROL` 三端强制装配且真落库三类管家播报 | `wecom-feedback.service.ts:listInsights` 多店非老板强制 `storeId` 过滤 + `LITE` 放行待审候选；`ScrmFeedbackPanel.tsx` 与 `packages/ui/src/ai/wecom-nurture-cards.tsx:249-251` 统一三分支（`KF_BLIND_SPOT → orange`、`SIDEBAR_QA_CANDIDATE → blue`「侧边栏推荐」、`LOST_OBJECTION → gray`，R3-P1-4）；`sys_wecom_feedback_summary` 复用 `listInsights` 后显式 `.slice(0, 10)` 并对 `TRIAL` 403 优雅降级；客户群 diff 统一调用 `wecomIdentityService.resolveAndIngestContact(..., isFriend: false)` 且 `wecom-identity.service.ts:96` 收紧为 `if (identity.isFriend && identity.contactExternalUserId)`（R3-P1-2）；`wecomChannelEntryService` 全链路按 `'STANDARD' \| 'GROUP'` 分域；`uq_wecom_gb_targets_daily_cap` 谓词覆盖 `('QUEUED', 'DELIVERED', 'REJECTED_DAILY_LIMIT')`；群发主单增 `SENT` 态；`WECOM_GROUP_RECEIPT_POLL` 拆两路游标（`PENDING` 不截断、`DISPATCHED` 限 `dispatched_at >= now - 72h`，R3-P1-7）；952 裁决收口 `recovery.routes.ts`（Zod 强校验 `ATTACH_MSGID` 非空 `wecomMsgId`，事务内先锁核 `recovery_cases(id, kind, objectId)` → 先调 `recoveryRepository.command(REQUEST_REVIEW)` 识别幂等重放 → 仅新建事件时锁核 `dispatchStatus === 'UNKNOWN'` 再三态写回与 `finalizeGroupBroadcastStatusInTx`，R3-P1-6）；`createWecomNurtureRoutineTrigger` 将 `groupHealthService` 改为**必填依赖**由 TS 兜底 `app.ts:2062` / `wecom.handlers.ts:202` / `agent-worker/worker-app.ts:1049` 三端无遗漏（R3-P1-5），并扩展 `WecomNurtureRoutineTrigger` 返回 `broadcasts?`，在 `proactive-routine.executor.ts:512-520` 同事务调用 `deps.routineService.fanoutBroadcastInTx` 真落库 AC-10 三类播报（R3-P1-1） | AC-07, AC-08, AC-09, AC-10 | `db`, `core-domains/wecom`, `core-domains/agent-ops`, `job-worker`, `agent-worker`, `api`, `ui` |
| **INV-08** | **自有域名 `WW_verify_*.txt` 单连接替换/换主体与解绑清理 + 防绕过 SSRF 体检 + 双入口 A2UI 终态收敛（含 24h 过期扫盘）与双 UI 门禁（含 `TRIAL` 沙盒预览）**（`BR-10`、`BR-11`、`BR-12`）：校验文件单连接原子替换、`disconnectConnection` 与 `saveConnection` 换 `corpId` 同步清理；体检封死 DNS Rebinding/3xx/全量保留段/OOM；总管家两步起草、7 处注册点与后台 24h 过期扫盘全闭环；前端 `main.tsx` 双 `React.lazy` 分流、`ScrmTrialSandbox` 开放 340px 预览、U4/U5/U7/U8/M1 零违规 | `wecom_domain_verifications` 兼备 `UNIQUE(file_name)` 与 `UNIQUE(tenant_id, connection_id)`，`disconnectConnection` 与 `saveConnection` 换主体分支同事务删校验文件、递增 Epoch、暂停巡检，根路由 `INNER JOIN wecom_connections(ACTIVE)`；体检补齐 `::/128`、`64:ff9b::/96`、`2001:db8::/32`、`192.0.0.0/24`、`198.18.0.0/15`、`240.0.0.0/4` 拒绝 + DNS 2s 超时 + `agent: false` + 禁 3xx + 4KB 截断；`agent-wait-deadline-sweep.handler.ts:116` 同步取消群发草稿；`main.tsx` 对 `App` 与 `SidebarPublicRoot` 双 `React.lazy` 分流、`vite.config.ts` 补 `^/WW_verify_` 代理、侧边栏原语沉淀 `packages/ui` 并登记 `registry.ts`、`ScrmPage` 独立 `isTenantOwner`、`ScrmTrialSandbox.tsx` 补齐 340px 预览按钮（R3-P2-1） | AC-11, AC-12, AC-13, AC-14 | `shared`, `ui`, `web-merchant`, `web-admin`, `agent-worker`, `job-worker`, `api` |

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心目标**：在完整复用 Feature 930（企微凭证保险箱、`wecom_members`、`wecom_contact_identities`、`wecom_channel_entries`、企业标签、Webhook 验签解密）与 Feature 928（零透支计量、980 包装、932 素材批量复核、928 反哺池、双入口 HITL 同步适配器、回执暂存箱与 952 恢复闭环）的前提下，以最小增量交付：
  1. **零门槛嵌入式企微聊天侧边栏 H5**（`/wecom-sidebar` 单聊/群聊双视角 + `/wecom-sidebar/reminder` 预约到期落地页 + `/p/wecom-media/:signedToken` 极简素材预览页）：免登双轨身份（物理锚定 `wecom_members`）、三层门店作用域、实时离职熔断、2 行紧凑简报 + 冷启动 + 未入池轻提示、互斥双模式合规帮回/查违规改写（首屏零扣次 + 10 分钟门店隔离缓存）、932 媒体转传与 30 天安全代理 `news` 降级 + 934 品牌名片速发、底部 1-Click 推进（含幂等防重与 5 分钟持久化撤回）及群聊高意向安全转私聊 + 976 候选沉淀；
  2. **合规轻社群增长引擎**：客户群活码（5 群上限 + `update_join_way` 原码续命替换 + 可选 `secretCode` 挂载 934/931）、`change_external_chat` dirty 闭环驱动 `groupchat/get` 批量 upsert 成员 diff 强归因、入群欢迎语素材库同步、按群主拆批显式 `chat_id_list`（≤200）每日 1 次唯一锁精准群发与 `chat_id` 回执轻催 + 952 三态裁决、946 0 积分群主级官方活跃度与单群沉寂/末槽巡检；
  3. **商家端 `/scrm` 5 Tab 与总管家 `sys_wecom` 扩展**：新增「客户群」Tab、扩展「接入与规则」（老板独占自有子域名 CNAME + `WW_verify_*.txt` 托管与防绕过 SSRF 体检、按部门两步 `dryRun` + `conflictResolutions` 批量分店、成员分店与防提权账号绑定、居中 340px `mock` 预览 Modal）、扩展「养熟与复盘」（门店隔离统一反哺池 + 助攻指标条 + 企业版跨门店汇总），以及总管家 L1+L2 强事务工具与 2 张 A2UI 确认卡；
  4. **四档商业化阶梯与老板侧 PLG 转化**：扩展 `PLAN_CATALOG[planCode].wecom`，实现 `LITE` 20 次/月租户共享体验钩子（先原子扣次再不可逆扣分零资损）与 80%/100% 企微+站内双轨老板战报触达，以及 `PRO→LITE` 平滑无损降级。
- **MVP 复用与减法原则**：
  - **不另建平行系统**：绝不建平行客户主表、绝不向 `users` 表伪造假账号、绝不建平行知识审核池（复用 `wecom_feedback_insights`）、绝不自建审批引擎（复用 `hitl_approvals` + `createWecomHitlSyncAdapter`）、绝不自建 Outbox 表（复用 `wecom_action_jobs`）、绝不新增私有 Redis 并发槽（避开门禁 L1）、绝不改造 COS `imageMogr2` 或引入 `sharp`（已拍板 2A：>2MB 图片统一平滑降级为 30 天 HMAC 安全代理 `news` 卡片）。
  - **UI 门禁与设计真源**：已加载 [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与 [a2ui-patterns.md](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md)，严格对齐 [docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) 与 [packages/ui/src/tokens.css](../../../packages/ui/src/tokens.css)：零紫粉、三层 Token、业务层仅写布局类（U4，侧边栏复合容器原语全部沉淀 `packages/ui` 并登记画廊 U5）、零原生 `<button>/<input>/<select>/<option>/<textarea>`（预约时间复用 `DatePicker + TimePicker`，违禁高亮复用 `ComplianceHighlightedText`）、全端零 `Drawer`、可读名称为主零裸 ID、彻底去研发化文案；任务分解显式纳入 `web-design-guidelines` 离线逐行审计。
- **明确不做**：任何非官方企微/个微外挂 Hook 或 RPA；企微付费「会话内容存档」独立套件；企微「代开发自建应用」服务商全套协议栈；侧边栏手机号短信自助认领账号；企微 H5 独立语音转码 ASR 链路；满员阈值/沉寂天数自定义配置表单；COS 数据万象 `imageMogr2` 或本地图片重压缩依赖。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Client["前端多形态入口 (apps/web-merchant · main.tsx 顶层路径分流)"]
        H5["企微侧边栏 H5 (绕过 MerchantSessionProvider)<br/>/wecom-sidebar (单聊/群聊) · /wecom-sidebar/reminder<br/>/p/wecom-media/:signedToken (极简免登预览页)"]
        SCRM["PC 商家端 /scrm (5 Tab)<br/>实时托管 / 活码与入口 / 客户群(新)<br/>养熟与复盘 / 接入与规则 + 340px 预览Modal"]
        WB["AI 总管家 /workbench<br/>+2 张 L2 A2UI 确认卡 (LiquidSurfaceFrame)"]
    end

    subgraph Edge["路由与鉴权物理隔离层 (apps/api)"]
        ROOT["公开根/代理路由 (免登)<br/>GET /WW_verify_:rest (text/plain · 联查激活连接)<br/>GET /api/v1/public/wecom-media/:signedToken (30天HMAC·实时复核302)<br/>POST /api/v1/webhooks/wecom/callback/:corpId"]
        SBAR["/api/v1/wecom-sidebar/*<br/>requireSidebarAuth (ls_wcsid+CSRF / fallbackToken)<br/>物理隔离禁访 merchant/admin · 事务外驱逐"]
        MERCH["/api/v1/merchant/scrm/*<br/>requireMerchantAuth (ls_sid · 老板独占安全配置)"]
    end

    subgraph Core["领域编排与端口层 (packages/core-domains/src/wecom)"]
        AUTH["WecomSidebarAuthService<br/>OAuth2 state / 双轨解析 / Epoch 驱逐 / 防绕过SSRF体检"]
        COPILOT["WecomSidebarCopilotService<br/>紧凑简报 / 双模式帮回 / 门店隔离10m缓存 / 先扣次后扣分 / 媒体转传与1A降级"]
        GROUPS["WecomGroupService<br/>群活码+原码替换 / dirty闭环批量diff归因 / 欢迎语素材库"]
        BCAST["WecomGroupBroadcastService<br/>日1唯一锁 / 按群主chat_id_list拆批 / 回执轻催 / 952三态裁决"]
        PATROL["WecomGroupHealthService<br/>游标扫表 / groupchat/statistic(<=100批) / 沉寂与末槽巡检"]
    end

    subgraph Workers["执行进程"]
        AGW["apps/agent-worker<br/>sys_wecom L1起草 + 2个L2确认工具 & 卡构建器"]
        JBW["apps/job-worker<br/>群dirty同步 / Outbox提醒 / PLG双轨战报 / 游标回执与健康巡检"]
    end

    subgraph Cross["复用与扩展跨领域底座"]
        GW["WecomGatewayPort (Prod/Mock)<br/>+13 个官方合规 API"]
        LEAD["944 LeadSidebarPort(幂等+ROI事件) + LeadSlaSweep Outbox"]
        GEO["934 WecomBrandCardQueryPort + 931 secretCode挂载"]
        ASSET["932 searchSidebarAssets + 980 Compliance(hits) + 976 KB + 947 画像"]
        BILL["billing (PLAN_CATALOG.wecom + 3新meterKey[freeOnFailure=true]) + 946 六处接入 + 952"]
    end

    H5 --> SBAR
    H5 --> ROOT
    SCRM --> MERCH
    WB --> AGW
    ROOT --> AUTH
    ROOT --> JBW
    SBAR --> AUTH
    SBAR --> COPILOT
    MERCH --> AUTH
    MERCH --> GROUPS
    MERCH --> BCAST
    AGW --> GROUPS
    AGW --> BCAST
    JBW --> GROUPS
    JBW --> BCAST
    JBW --> PATROL
    Core --> GW
    Core --> LEAD
    Core --> GEO
    Core --> ASSET
    Core --> BILL
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：侧边栏路由物理隔离 `/api/v1/wecom-sidebar/*` + `ls_wcsid` AND 防 CSRF + 事务外驱逐 + 全态租户/订阅实时核验** | 严格满足 `BR-01`、`01-architecture` 与 `08-context-lifecycle`：商家 PC Cookie（`ls_sid`）与侧边栏会话（`ls_wcsid` 复用 `resolveCookieSecure(env)` 兼容本地 HTTP + Cookie 写路由 **AND** 校验 `Origin`/`Referer` 白名单与 `X-Requested-With: XMLHttpRequest` + `x-wecom-sidebar-token`；`POST /js-sdk/sign` 显式设 `isWriteAction: false` 放行 `FROZEN_READONLY` 只读鉴权）互不识别；`/auth/authorize` `redirect_uri` 严格锁 DB `conn.sidebarDomain`；`verifySidebarSessionLive` 拦 `!tenant \|\| INACTIVE/TRIAL/ARCHIVED/isFrozen`、`!sub \|\| INACTIVE/TRIAL/ARCHIVED`、`platform_admin`，`tenantReadOnly` 覆盖 `tenant/sub FROZEN_READONLY`，事务外执行 Redis 驱逐；既有 `PATCH /scrm/members/:id/bind` 唯一收口并保留 `allowRealBinding` 与防店长提权/老板目标引用校验。 | 新增 1 套约 150 行轻守卫插件；备选为复用 `ls_sid` 靠 role 分支拦截，违反信任域物理隔离铁律。 | 已按 R3-P2-2 / R3-P2-3 加固 | §2.3.2 / [CODE_DESIGN.md §3](CODE_DESIGN.md) |
| **D-02：扩展 `wecom_contact_identities` 维护多跟进人并集 `follow_wecom_userids_json` 与 `is_friend` 全链路真源（群 diff 走身份服务禁误唤醒标签）** | 930 原表仅有单值 `follow_wecom_userid`，无法支撑共客校验与隔离仅入群未加微成员。同步改造 `wecom-welcome.service.ts`、`wecom-identity.service.ts`（L96 唤醒 `WAIT_FRIEND` `TAG` 收紧为 `identity.isFriend && identity.contactExternalUserId`，客户群 diff 统一调用 `resolveAndIngestContact(..., isFriend: false)`）、`upsertByUnionidOrExternalId`、`upsertSyncedContactsBatch` 及删好友移出逻辑，并禁止 `wecom-wakeup.service.ts` 缺行 fallback。 | 维护 1 个短 JSONB 数组与 1 个布尔列；备选为新建关联表，当前规模下增加不必要 Join。 | 已按 R3-P1-2 闭环 | §2.1.1 / [CODE_DESIGN.md §2 & §5](CODE_DESIGN.md) |
| **D-03：`LITE` 20 次/月以 PG 耐久表为真源 + 「先原子扣次、后不可逆扣分 + 失败释冻补偿减次 + 提交后发 PLG」 + 三态 10 分钟胶囊缓存** | 严守门禁 L1/E1 与零资损：删减私有并发槽；预检对齐 **2 点**；明确 `COLLABORATOR` `TenantContext` 契约；LLM + 980 通过后**先执行 PG 条件原子扣次 `WHERE used_count < 20`** → 再执行 `settleAggregatedCommit` → **commit 成功后**才落 PLG 标记/946 站内播报/旁路企微战报；若 commit 失败且 `releaseHold` 返回 `RELEASED` 则补偿 `GREATEST(0, used_count - 1)`；10m 胶囊缓存 `storeScopeKey` 严格区分老板 `ALL_STORES` / 门店 `{storeId}` / 未分店协作者 `GLOBAL`。 | 极端 20/21 并发临界点最多多消耗 1 次内部 LLM 推理但零扣租户积分、零烧体验次、零误发 PLG。 | 已按 R2-P0-3 / R2-P1-4 修订 | §2.3.2 / [CODE_DESIGN.md §4](CODE_DESIGN.md) |
| **D-04（已拍板 `1A[30天] + 2A`）：932 素材未分店防越权 + `searchSidebarAssets` 三态检索 + 30 天 HMAC 绝对 URL `news` 降级** | 经 2026-12-25 用户拍板 **1A + 2A** 并闭环 **R3-P0-1**：升级 `resolveAssetsForWecomDispatch`（`ctx.role !== 'tenant_owner' && storeId === null` 拦截 `row.storeId !== null`）；新增免 `verifyActor`、支持三态 `AssetRange` 与 `IMAGE\|VIDEO` 及 1A `cover` 缩略图的 `searchSidebarAssets`；`POST /media/prepare` 对非老板锁 `resolvedStoreId`；>2MB 图与超限视频降级绝对 `https://` 基址（生产 `env.ts` `superRefine` 强校验非 localhost `https://`）30 天 HMAC 代理 `news` 卡片；视频封面查 `cover_file_id`（空则回落默认静图），`/meta` 仅允 `kind='preview'` 禁续期。 | 超过 2MB 原图以图文卡片送达；30 天自动失效且拉黑即刻 404/410；未分店协作者零越权发他店素材/名片。 | **已按 R3-P0-1 / R3-P2-4 闭环** | §2.1.3 / §2.3.2 / [CODE_DESIGN.md §4](CODE_DESIGN.md) |
| **D-05：944 `LeadSidebarPort` 幂等防重累加、未分店协作者入池局部上下文（免 403 死锁）、ROI 事件联动与跨域解耦 Outbox** | 闭环 **R3-P0-2**：`ensureLeadArchivedForExternalContact` 先验活跃门店再仅对 `leadIngestPort.ingestLead` 传 `{ ...sidebarCtx, storeId: targetStoreId }`（不削弱全局 `assertLeadStoreAccess` 亦不扩大 KB/素材权限）；`LeadSidebarPort` 以企微多跟进人归属为授权真源不复用 `assertLeadStoreAccess`；`lead_activities.idempotency_key` 部分唯一索引防重累加；`undoSidebarAction` 仅撤最新推进并冲销助攻额；`LeadSlaSweepService` 回调解耦写 `wecom_action_jobs(kind='FOLLOWUP_REMINDER')`。 | `lead_activities` 增 1 可空列与 1 部分唯一索引，复用 `wecom_action_jobs` 零新表且彻底消除未分店协作者 403 死锁。 | **已按 R3-P0-2 闭环** | §2.3.3 / [CODE_DESIGN.md §5](CODE_DESIGN.md) |
| **D-06：客户群活码分域 + 日 1 唯一索引（含拒收态）+ `SENT` 态与 72h 回执截断 + 952 绑案幂等裁决 + 946 三端装配与 `fanoutBroadcastInTx` 播报** | `uq_wecom_gb_targets_daily_cap` 覆盖 `('QUEUED','DELIVERED','REJECTED_DAILY_LIMIT')`；群发主单增 `SENT` 态；`WECOM_GROUP_RECEIPT_POLL` 拆 `PENDING`（不截断）与 `DISPATCHED`（限 `dispatched_at >= now - 72h`，R3-P1-7）；952 裁决强校验 `ATTACH_MSGID` 非空 `wecomMsgId`、先锁核 `recovery_cases(id, kind, objectId)` → 先调 `recoveryRepository.command(REQUEST_REVIEW)` 判幂等重放 → 仅新建事件时校验 `dispatchStatus === 'UNKNOWN'` 再写回（R3-P1-6）；`createWecomNurtureRoutineTrigger` 将 `groupHealthService` 设为必填并在 `app.ts` / `wecom.handlers.ts` / `agent-worker/worker-app.ts` 三端全量注入（R3-P1-5），扩展返回 `broadcasts?` 供 `proactive-routine.executor.ts:512-520` 同事务调用 `fanoutBroadcastInTx` 真落库 AC-10 三类播报（R3-P1-1）。 | 与 928/952/946 真实生产代码契约 100% 对齐，杜绝 0 播报、永久空轮询、越权改单与漏装配 500。 | **已按 R3-P1-1/5/6/7 闭环** | §2.3.4 / [CODE_DESIGN.md §2 & §6](CODE_DESIGN.md) |
| **D-07：总管家 L1 起草 + L2 确认两步闭环、`ComplianceHit` 兼容适配、`APPROVED_WITH_EDITS` 融合改稿与 24h 过期扫盘取消** | `WecomComplianceGuardPort.fields[].hits` 采用 `Pick<ComplianceHit, ...>` 与 `app.ts:2017` 零冲突编译（`worker-app.ts:985` 保留 `hits`），经纯函数 `toComplianceAnnotations` 转 `ComplianceAnnotationItem[]`（R3-P1-3）；`agent-hitl.service.ts:754` 融合改稿、L841/935 统一 `validatedEditedArgs`、`agent-wait-deadline-sweep.handler.ts:116` 同步取消 24h 过期草稿；`sys_wecom_feedback_summary` 复用 `listInsights` 后显式 `.slice(0, 10)` 并对 `TRIAL` 403 降级（R3-P1-4）。 | 零编译冲突、零双重 980、零 24h 过期孤儿单。 | **已按 R3-P1-3 / R3-P1-4 闭环** | §2.1.3 / §2.3.5 / [CODE_DESIGN.md §7](CODE_DESIGN.md) |
| **D-08：前端 `main.tsx` 双 `React.lazy` 分流 + `ScrmTrialSandbox` 340px 预览 + 双端反哺卡片三分支统一** | `main.tsx` 对 `MerchantAppRoot` 与 `SidebarPublicRoot` 双 `React.lazy` 分流；`ScrmTrialSandbox.tsx` 补齐「体验企微侧边栏（340px 预览）」按钮（R3-P2-1）；`packages/ui/src/ai/wecom-nurture-cards.tsx:249-251` 与 `ScrmFeedbackPanel.tsx` 统一三分支：`KF_BLIND_SPOT → orange`、`SIDEBAR_QA_CANDIDATE → blue`（「侧边栏推荐」）、`LOST_OBJECTION → gray`（R3-P1-4）。 | 单应用构建、视觉 100% 同源、首屏物理隔离且双端徽章/枚举零编译错误。 | **已按 R3-P1-4 / R3-P2-1 闭环** | §2.3.5 / [CODE_DESIGN.md §7](CODE_DESIGN.md) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

迁移脚本编号：**`packages/db/migrations/0062_wecom_sidebar_and_groups.sql`**（紧接 `0061_wecom_nurture_and_feedback.sql`）。所有新增表与增量列均**严禁物理外键 DDL**、强制 `tenant_id` + 逻辑外键索引 + 中文 `COMMENT ON TABLE/COLUMN` + `ENABLE/FORCE ROW LEVEL SECURITY`（全部 10 张新增表严格复用 `0061` 策略模板，必须包含 `current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true)` 以保证非 superuser 下 `PlatformTx` 合法跨租户读取；并在 `packages/db/src/client.ts` 将 `wecom-sidebar-groups.ts` 注册进 `schema` 与 `TENANT_TABLE_REGISTRY` 激活运行时租户 SQL 守卫，R2-P0-1）。

##### A. 既有表最小增量变更（6 张表）

| 既有表 | 新增列（Drizzle / SQL） | 类型与默认值 / 索引 | 业务语义与用途 |
|---|---|---|---|
| `wecom_connections` | `sidebarDomain` (`sidebar_domain`)<br/>`sidebarDomainVerifiedAt` (`sidebar_domain_verified_at`)<br/>`sidebarAllowAllActiveMembers` (`sidebar_allow_all_active_members`)<br/>`sidebarRevocationEpoch` (`sidebar_revocation_epoch`)<br/>`autoGroupHealthEnabled` (`auto_group_health_enabled`) | `text`<br/>`timestamptz`<br/>`boolean NOT NULL DEFAULT true`<br/>`integer NOT NULL DEFAULT 1`<br/>`boolean NOT NULL DEFAULT false` | 老板配置的自有已备案子域名、最近体检通过时间、在职全员即开即用开关、O(1) 会话全量驱逐纪元号、946 社群健康巡检开关 |
| `wecom_members` | `lastPickedStoreId` (`last_picked_store_id`) | `text`（`$type<StoreId>`） | 多店未分店成员首次给老客建档时选择的默认门店（仅作 UX 预填，不授予门店素材权限） |
| `wecom_contact_identities` | `followWecomUserIdsJson` (`follow_wecom_userids_json`)<br/>`isFriend` (`is_friend`) | `jsonb NOT NULL DEFAULT '[]'`<br/>`boolean NOT NULL DEFAULT false` | 多销售共客跟进人 `wecomUserId` 去重集合（930 原 `follow_wecom_userid` 保持主跟进人同步）；精确标识是否已加员工好友（`0062` 迁移回填已有 `contact_external_userid IS NOT NULL` 历史行为 `is_friend = true` 与单元素数组，同时升级 930/928 全量写入与删好友回调持续维护，防新好友被误杀或共客覆写） |
| `wecom_channel_entries` | `groupChatIdsJson` (`group_chat_ids_json`)<br/>`autoCreateRoom` (`auto_create_room`)<br/>`roomBaseName` (`room_base_name`)<br/>`roomBaseId` (`room_base_id`) | `jsonb NOT NULL DEFAULT '[]'`<br/>`boolean NOT NULL DEFAULT true`<br/>`text`<br/>`integer` | `GROUP_JOIN_WAY` 客户群活码专属字段：当前绑定的 1~5 个 `chat_id`、满 200 自动建群标记、自动建群名前缀与起始序号（同时复用既有 `secret_code` 列支撑 931 公域追爆挂载） |
| `wecom_feedback_insights` | `submittedByWecomMemberId` (`submitted_by_wecom_member_id`)<br/>`submittedByName` (`submitted_by_name`) | `text`<br/>`text` | 侧边栏一线员工提交 `SIDEBAR_QA_CANDIDATE` 时的推荐人锚点与可读姓名 |
| `lead_activities` | `idempotencyKey` (`idempotency_key`) | `text`（可空）+ **部分唯一索引 `uq_lead_activities_tenant_idem (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL`** | 企微移动端弱网重试防重（P0-9）：彻底杜绝「加成交 2000 元」重发累加为 4000 元与重复活动流水 |

> 注：`leads(tenant_id, wecom_external_user_id)` 部分索引已由 `0044_lead_pool_and_handoff_bus.sql:119-120` 创建，`0062` 无需重复建索引。

##### B. 新增表设计（`packages/db/src/schema/wecom-sidebar-groups.ts`，共 **10 张表**，全部完整定义见 [CODE_DESIGN.md §2](CODE_DESIGN.md)）

| 序号 | 表名（Drizzle 符号） | 核心字段摘要 | 唯一索引 / 关键索引 | 解决的当前问题（不变量） |
|---|---|---|---|---|
| 1 | `wecom_domain_verifications`<br/>(`wecomDomainVerifications`) | `id` (`wdv_*`), `tenantId`, `connectionId`, `fileName`, `fileContent` (≤1KB), `uploadedByUserId`, `createdAt`, `updatedAt` | **`UNIQUE (file_name)`（全局唯一防跨租户覆盖）**；**`UNIQUE (tenant_id, connection_id)`（单连接原子替换防残留自锁）** | 托管 `WW_verify_*.txt` 供根路由联查激活连接直出，解绑同事务清理（INV-08 / P1-4） |
| 2 | `wecom_sidebar_ai_usage_monthly`<br/>(`wecomSidebarAiUsageMonthly`) | `id` (`wsau_*`), `tenantId`, `monthKey` (`YYYY-MM` 东八区), `usedCount`, `replyCount`, `polishCount`, `noteCount`, `notified80At`, `notified100At`, `createdAt`, `updatedAt` | `UNIQUE (tenant_id, month_key)` | `LITE` 20 次/月租户共享配额耐久真源 + 80%/100% 老板 PLG 幂等触达标记（INV-04） |
| 3 | `wecom_sidebar_events`<br/>(`wecomSidebarEvents`) | `id` (`wsev_*`), `tenantId`, `storeId`, `wecomMemberId`, `memberName`, `eventKind`, `capsuleKey`, `leadId`, `leadActivityId`, `dealAmountCents`, `revertedAt`, `eventDateKey` (`YYYY-MM-DD`), `createdAt` | `INDEX (tenant_id, store_id, event_date_key, event_kind, capsule_key)`；`INDEX (tenant_id, wecom_member_id, event_date_key)`；`INDEX (tenant_id, lead_activity_id) WHERE lead_activity_id IS NOT NULL` | 助攻战报、`/scrm` 助攻指标条、`ENTERPRISE` 跨门店采用率与高采纳话术 Top 5；支持 5 分钟撤回置 `reverted_at` 冲销助攻额（P1-2）；`BRIEF_VIEW` 按 `(member, date)` Redis 去重防写放大 + 180 天维护清理（P2-1） |
| 4 | `wecom_groups`<br/>(`wecomGroups`) | `id` (`wgrp_*`), `tenantId`, `connectionId`, `chatId`, `name`, `storeId`, `ownerWecomUserId`, `ownerName`, `officialStatus` (`0/1/2/3`), `memberCount`, `externalMemberCount`, `joins7dCount`, `leaves7dCount`, `lastBroadcastAt`, `healthStatus`, `lastSyncedAt`, `dismissedAt`, `createdAt`, `updatedAt` | `UNIQUE (tenant_id, connection_id, chat_id)`；`INDEX (tenant_id, store_id, official_status)`；`INDEX (tenant_id, owner_wecom_userid)` | 客户群快照真源、容量与近 7 天入退动态、健康态与换群主保门店归属（INV-07） |
| 5 | `wecom_group_members`<br/>(`wecomGroupMembers`) | `id` (`wgmb_*`), `tenantId`, `groupId`, `chatId`, `memberType` (`1/2`), `memberUserId`, `unionid`, `nickname`, `joinScene`, `joinTime`, `stateCode`, `leftAt`, `createdAt`, `updatedAt` | `UNIQUE (tenant_id, group_id, member_user_id)`；`INDEX (tenant_id, chat_id) WHERE left_at IS NULL`；`INDEX (tenant_id, member_user_id) WHERE left_at IS NULL` | 群回调批量 upsert diff 强归因真源（显式支持退群重入清 `left_at`）+ 群聊侧边栏单次 SQL 高意向交集查询（INV-07 / P1-3 / P1-6） |
| 6 | `wecom_group_welcome_templates`<br/>(`wecomGroupWelcomeTemplates`) | `id` (`wgwt_*`), `tenantId`, `connectionId`, `storeId`, `name`, `wecomTemplateId`, `contentText`, `attachmentJson`（可选 1 张 932 `assetId` 或 934 `anchorPageId`）, `complianceStatus`, `lastNotifiedAt`, `createdByUserId`, `createdAt`, `updatedAt` | `INDEX (tenant_id, connection_id, store_id)`；`UNIQUE (tenant_id, connection_id, wecom_template_id) WHERE wecom_template_id IS NOT NULL` | 企微入群欢迎语素材库映射与 `LITE` 1 套上限计数（FR-09） |
| 7 | `wecom_group_broadcasts`<br/>(`wecomGroupBroadcasts`) | `id` (`wgb_*`), `tenantId`, `connectionId`, `storeId`, `title`, `triggerSource` (`MANUAL \| WORKBENCH`), `contentText`, `assetIdsJson`, `targetChatIdsJson`, `skippedSummaryJson`, `complianceStatus`, `status` (`DRAFT \| PENDING_APPROVAL \| DISPATCHING \| SENT \| COMPLETED \| PARTIAL_FAILED \| FAILED \| CANCELLED`), `approvalId`, `quotaConsumed`, `quotaMonthKey`, `totalGroupCount`, `deliveredGroupCount`, `failedGroupCount`, `totalOwnerCount`, `confirmedOwnerCount`, `dispatchedAt`, `lastReceiptSyncedAt`, `createdByUserId`, `approvedByUserId`, `idempotencyKey`, `createdAt`, `updatedAt` | `UNIQUE (tenant_id, idempotency_key)`；`INDEX (tenant_id, quota_month_key, quota_consumed)`；`INDEX (tenant_id, status, created_at DESC)`；`INDEX (tenant_id, approval_id) WHERE approval_id IS NOT NULL` | 客户群精准群发主单、月配额账本、双入口审批同步与终态收敛真源（对齐 928 增 `SENT` 待群主确认态，R2-P0-4） |
| 8 | `wecom_group_broadcast_dispatches`<br/>(`wecomGroupBroadcastDispatches`) | `id` (`wgbd_*`), `tenantId`, `broadcastId`, `connectionId`, `ownerWecomUserId`, `ownerName`, `batchIndex`, `chatIdsJson` (≤200), `claimId`, `wecomMsgId`, `dispatchStatus` (`PENDING \| DISPATCHED \| CONFIRMED \| PARTIAL_FAILED \| FAILED \| UNKNOWN`), `sentGroupCount`, `failedGroupCount`, `lastNudgedAt`, `nudgeCount`, `dispatchedAt`, `confirmedAt`, `lastSyncedAt`, `resolutionNote`, `createdAt`, `updatedAt` | `UNIQUE (tenant_id, broadcast_id, owner_wecom_userid, batch_index)`；**`INDEX idx_wecom_gb_dispatches_pending (id) WHERE dispatch_status = 'PENDING'`**；**`INDEX idx_wecom_gb_dispatches_dispatched_poll (dispatched_at, id) WHERE dispatch_status = 'DISPATCHED'`**（匹配两路游标：PENDING 全量恢复 + DISPATCHED 72h 截断零全表扫，R3-P1-7）；`INDEX (tenant_id, broadcast_id)` | 按群主每批 ≤200 `chat_id` 派发单、`claim_id` 对应 24h 回执暂存箱、952 `UNKNOWN` 人工三态裁决与超 4h 轻催记录（INV-07 / R3-P1-7） |
| 9 | `wecom_group_broadcast_targets`<br/>(`wecomGroupBroadcastTargets`) | `id` (`wgbt_*`), `tenantId`, `broadcastId`, `dispatchId`, `chatId`, `groupName`, `ownerWecomUserId`, `sentDateKey` (`YYYY-MM-DD` 东八区), `receiptStatus` (`QUEUED \| DELIVERED \| REJECTED_DAILY_LIMIT \| FAILED`), `rejectReasonText`, `sentAt`, `createdAt`, `updatedAt` | `UNIQUE (tenant_id, broadcast_id, chat_id)`；**部分唯一索引 `uq_wecom_gb_targets_daily_cap (tenant_id, chat_id, sent_date_key) WHERE receipt_status IN ('QUEUED', 'DELIVERED', 'REJECTED_DAILY_LIMIT')`**（覆盖企微当日已拒收群防二次重撞，R2-P2-3）；`INDEX (tenant_id, dispatch_id)` | 单群回执与**物理唯一索引锁死每群每日 1 次硬上限**；网关明确拒收同事务置 `FAILED` 释放日配额、真 `UNKNOWN` 保持 `QUEUED` 锁槽（INV-07） |
| 10 | `wecom_group_owner_daily_stats`<br/>(`wecomGroupOwnerDailyStats`) | `id` (`wgds_*`), `tenantId`, `connectionId`, `ownerWecomUserId`, `statDateKey` (`YYYY-MM-DD`), `chatTotal`, `chatHasMsg`, `newChatCnt`, `newMemberCnt`, `memberTotal`, `memberHasMsg`, `msgTotal`, `syncedAt`, `createdAt`, `updatedAt` | `UNIQUE (tenant_id, connection_id, owner_wecom_userid, stat_date_key)`；`INDEX (tenant_id, stat_date_key)` | 企微官方 `groupchat/statistic` 按群主/自然日聚合真源，驱动 7 天 0 发言沉寂判定与 `/scrm` 活跃群占比 KPI（INV-07 / P0-9） |

> **减法说明**：群成员入/退 7 天统计直接利用 `wecom_group_members` 的 `join_time` 与 `left_at` 范围聚合，不另建 `wecom_group_member_events` 流水表；到期提醒 Outbox 复用既有 `wecom_action_jobs`，不另建 Outbox 表。

---

#### 2.1.2 数据流设计

##### 链路 1：企微侧边栏 OAuth2 双轨免登、三层作用域与事务外实时离职熔断（INV-01 / INV-02 / P0-5 / P1-1）

```mermaid
sequenceDiagram
    autonumber
    participant WW as 企微侧边栏 WebView
    participant API as /api/v1/wecom-sidebar/*
    participant RD as Redis (state / 会话 / 12h成员集合)
    participant DB as PG (TenantTx / PlatformTx)
    participant GW as WeCom OAuth2 / Webhook

    WW->>API: GET /auth/authorize?corpId=...&redirectPath=/wecom-sidebar
    API->>API: 规范化 Host 核验 === conn.sidebarDomain; redirect_uri 强制取 DB sidebarDomain
    API->>DB: PlatformTx 查激活态 wecom_connections
    API->>RD: SETEX ls:sys:wecom:sidebar-oauth-state:{nonce} (300s, 含 corpId + HMAC)
    API-->>WW: 302 跳转 open.weixin.qq.com/connect/oauth2/authorize (snsapi_base)

    WW->>API: POST /auth/exchange { code, state, corpId }
    API->>RD: GETDEL sidebar-oauth-state:{nonce} (校验 corpId 一致 + timingSafeEqual)
    API->>GW: getOAuthUserInfo(code) -> wecomUserId
    API->>DB: TenantTx 查 tenants + subscriptions + connection + member + boundUser + O(1)门店
    alt 租户/订阅 INACTIVE·TRIAL·ARCHIVED·冻结 / platform_admin / 离职 / 关开关 / 门店冻结
        API-->>WW: 403 (WECOM_SIDEBAR_ACCESS_DENIED / WECOM_PLAN_REQUIRED)
    else 通过校验
        API->>RD: 写 sidebar-sess:{sid} (12h) + SADD member-sids:{memberId} + EXPIRE 43200
        API-->>WW: 200 Set-Cookie ls_wcsid (HttpOnly; resolveCookieSecure; SameSite=Lax) + fallbackToken
    end

    Note over API,RD: 每次请求实时守卫(零事务内 Redis I/O)
    WW->>API: POST /single-chat/... (Cookie ls_wcsid + Origin白名单 AND X-Requested-With)
    API->>DB: TenantTx 核验租户/订阅/连接/Epoch/成员/绑定角色门店(O(1)) -> 返回校验结果
    alt 校验失败 (需驱逐)
        API->>RD: 事务外执行 DEL 会话 / 成员会话集合 -> 返回 403
    end

    Note over GW,RD: 离职实时熔断 (update_user 仅当 Status 显式非空且 !== '1')
    GW->>API: POST /webhooks/wecom/callback/:corpId (change_contact: delete_user/update_user)
    API->>DB: TenantTx 置 wecom_members.isActive=false
    API->>RD: 事务外 SMEMBERS member-sids:{memberId} -> DEL 全部会话键
```

##### 链路 2：单聊 AI 帮回/改写（门店隔离 10m 缓存 → 零透支预检 → 先 PG 原子扣次、后不可逆扣分，INV-04 / P0-4 / P0-5）

```mermaid
flowchart TD
    A["POST /api/v1/wecom-sidebar/single-chat/ai-assist"] --> B{"mode === REPLY 且命中 preset 胶囊?"}
    B -->|是| C["查 Redis 三态隔离 10m 缓存 (ALL_STORES / storeId / GLOBAL)<br/>ls:{tid}:wecom:sidebar-capsule:{storeScopeKey}:{extId}:{capsule}:{stage}"]
    C -->|命中| C2["若含 matchedAsset 复核仍 ACTIVE+PASS<br/>否则剔除配图 -> 直接返回 (0扣次/0积分/0LLM)"]
    B -->|否| E["若未入池则先幂等顺带建档(0积分)"]
    C -->|未命中| E
    E --> F["最前置只读门禁:<br/>1) 租户非 FROZEN_READONLY & 余额 >= 2 点 (对齐 Hold, 禁 -50 透支)<br/>2) LITE 查 PG used_count < 20<br/>3) 单成员频控 (10次/分)"]
    F -->|拦截| G["返回柔和降级错误码<br/>(仅降级 AI 区, 简报/素材/1-Click 可用)"]
    F -->|通过| H["976 KB + 947 画像 + 932 配套实拍 + 944 前情<br/>estimateAndHold(meterKey='wecom.sidebar_ai_assist', quantity:2, allowOverdraft:false)"]
    H --> I["model-runtime (WecomModelPort.generateSidebarReply/polishSidebarDraft)"]
    I --> J["980 complianceGuard.checkFields<br/>(回传 ComplianceAnnotationItem[] 供原文高亮)"]
    J -->|失败/异常| K["meteringService.releaseHold (freeOnFailure:true, 严守 E1)<br/>若已扣次且 rel.status==='RELEASED' 则 PG 补偿 GREATEST(0, used_count-1)"]
    J -->|过审成功| L1{"套餐为 LITE?"}
    L1 -->|是| L2["先执行 PG 条件原子扣次<br/>UPDATE ... WHERE used_count < 20<br/>(并发满 20 返回 null -> 走 releaseHold 抛 403, 绝不误扣积分!)"]
    L2 -->|扣次成功| L3["再执行不可逆 settleAggregatedCommit(capOverdraftAtLimit:true)<br/>commit 成功后若命中 16/20: 落 PLG 标记 + 写 946 站内播报 + 旁路企微战报(失败仅 warn)"]
    L1 -->|否 PRO/ENT| L4["直接执行 settleAggregatedCommit(capOverdraftAtLimit:true)"]
    L3 --> M["若胶囊模式写三态隔离 10m Redis 缓存 -> 返回结果"]
    L4 --> M
```

##### 链路 3：客户群群发两步编排、锁白名单单次 980 复检、按群主 `chat_id_list` 拆批派发与 952 三态恢复（INV-07 / P0-1 / P0-3 / P1-5）

1. **草稿创建（`/scrm` 或总管家两步编排 Step 1 `sys_wecom_generate_group_broadcast_draft`）**：
   - 最前置余额 ≥ 0 预检 + 套餐月度 `monthlyGroupBroadcastLimit` 预检 + 目标群实时过滤（排除 `official_status != 0` 与 `wecom_group_broadcast_targets` 当日东八区已存在 `QUEUED/DELIVERED/REJECTED_DAILY_LIMIT` 的群，与 `uq_wecom_gb_targets_daily_cap` 保持一致防起草可选但审批撞 23505，R3-P2-5）。
   - AI 起草或人工填写 → 强制过 980 合规闸门 → 落库 `wecom_group_broadcasts`（`status = 'PENDING_APPROVAL'`）拿到 `broadcastId` 与过审正文。
   - 若由总管家发起，Step 2 调用 L2 工具 `sys_wecom_draft_group_broadcast({ broadcastId, storeId, contentText })`，`worker-app.ts` 在 `onApprovalCreatedInTx` 原子回填 `wecom_group_broadcasts.approval_id` 并输出 `wecom_group_broadcast_confirm` 卡片（取消旧待审单时同事务调 `cancelPendingDraftsByApprovalIdsInTx` 同步取消关联 `wecom_group_broadcasts`）。
2. **行内微调与 L2 审批（与 L754-801 融合的唯一 980 复检 + 24h 过期扫盘取消 + 固定锁序，R2-P1-3）**：
   - 工作台点击「行内微调文案」→ `HITL_DECISION`（`decision: 'APPROVED_WITH_EDITS'`, `editedArgs: { contentText }`）；在 `agent-hitl.service.ts:754` 之前对 `sys_wecom_draft_group_broadcast` 规范化 `argsToValidate = { ...orig, contentText: nextContent }`（强制锁死 `broadcastId`/`storeId`/`targetChatIds`/`assetIds` 不可变），直接复用既有 L754 `toolSpec.parameters.safeParse`、L790 **唯一一次 980 `checkFields`**（`BLOCK` 返回 422 + `ComplianceAnnotationItem[]` 保持 `PENDING`）与 L795 `computeArgsDiff`；**L841 落库 `transitionInput.editedArgs` 与 L935 传递 `effectiveArgs` 统一使用 `validatedEditedArgs`**；唤醒 `execute()` 后落库新正文并调 `approveAndDispatch(fromHitlResume: true)`（不重复调 980）。
   - 工作台驳回 / 24h 过期 / 取消：`agent-hitl.service.ts:204,712,862`、`worker-app.ts:1226` 与 **`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts:116`** 全部同事务调用 `wecomGroupRepository.cancelPendingBroadcastsByApprovalIdsInTx`，彻底杜绝 24h 后台过期孤儿单。
   - `/scrm` 批准/驳回：若存在 `approvalId`，沿用 928 固定锁序 **`hitl:decide:${approvalId}` → `wecom:conn-write:${connectionId}`** 与 PG 锁序 **`hitl_approvals` → `wecom_connections` → `wecom_group_broadcasts`**，经扩展后的 `WecomHitlSyncPort.syncScrmDecisionInTx(cardKind: 'wecom_group_broadcast_confirm')` 收敛工作台卡片。
3. **短锁占唯一日配额 + 锁外按群主拆批派发 + `SENT` 主单收敛与 952 `REQUEST_REVIEW` 正规裁决（R2-P0-4）**：
   - 审批短锁内：复核连接激活/门店未冻结/月配额/各群 `officialStatus === 0` 与当日未发 → 按各群当前 `ownerWecomUserId` 分组且每批 ≤ **200** `chat_id` 插入 `wecom_group_broadcast_dispatches`（`PENDING`）与 `wecom_group_broadcast_targets`（`QUEUED`，命中 **`uq_wecom_gb_targets_daily_cap` 部分唯一索引**物理防并发双发）→ 主单置 `DISPATCHING`、`quotaConsumed = true` 提交释锁。
   - 锁外任务锁 `wecom:group-bcast-exec:${broadcastId}`（`autoRenew: true`）：先过 `resolveAssetsForWecomDispatch` + `uploadTempMedia` 上传可选实拍图；逐批（并发上限 3）`checkpoint('remote')` + 轻查连接激活 → 调 `gateway.addGroupMsgTemplate({ chatType: 'group', sender, chatIdList, text, attachments })`：
     - **成功受理**：立写 `RedisKeys.externalOperationReceipt(tenantId, dispatchId, claimId)`（TTL 24h）并短重试落库 `wecom_msgid` 置 `DISPATCHED`；
     - **明确网关拒收 / 撤权 / 素材失效（400xx/410xx）**：同事务置该批次 `FAILED` 并将名下目标行置 `FAILED`（**立即释放当日日 1 唯一索引槽位**）；
     - **真未知异常（超时/断连/本地写库失败且无回执）**：保持 `PENDING`/`UNKNOWN` 且目标行保持 `QUEUED` 锁槽防重发，入 952 `WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN` 待管理员经 `POST /api/v1/admin/jobs/recovery/wecom-group-broadcast` 三态裁决写回并走 `REQUEST_REVIEW → VERIFIED → CLOSED`。
   - 全部批次处理完毕或 10m 轮询/裁决后统一调用 **`finalizeGroupBroadcastStatusInTx`**：含 `PENDING \| UNKNOWN` → 保持 `DISPATCHING` 锁月配额；无 `PENDING/UNKNOWN` 但仍含 `DISPATCHED`（待群主在手机确认）→ 置 **`SENT`**（绝不提前转 `COMPLETED`）；全部批次脱离 `PENDING \| DISPATCHED \| UNKNOWN` 后，全失败 → `FAILED` + 退月配额（`quotaConsumed = false`），含部分失败/拒收 → `PARTIAL_FAILED`，全成 → `COMPLETED`。

---

#### 2.1.3 接口设计

##### A. 企微侧边栏专用独立域 API（前缀：`/api/v1/wecom-sidebar/*`，`requireSidebarAuth` 守卫）

> **安全边界**：所有经 Cookie `ls_wcsid` 鉴权的写路由（`POST`/`PUT`/`PATCH`/`DELETE`）强制通过 **AND** 语义 CSRF 守卫（同时满足：`Origin` 或 `Referer` 源站匹配商家 `sidebarDomain`/配置白名单 **AND** 显式携带自定义头 `X-Requested-With: XMLHttpRequest`；降级直传非 Cookie 头 `x-wecom-sidebar-token` 天然免疫 CSRF）；`requireSidebarAuth` 支持显式 `isWriteAction?: boolean`（默认非 GET/HEAD 为 `true`，对只读签名路由 `POST /js-sdk/sign` 显式设 `false`，保留 CSRF 且允许欠费只读态完成 JS-SDK 鉴权，R3-P2-2）；`tenant.status === 'FROZEN_READONLY' || sub.status === 'FROZEN_READONLY'` 时所有 `isWriteAction: true` 路由返回 403 只读欠费。

| Method & Path | 鉴权与门禁 | 请求/响应关键契约 | 错误与幂等语义 |
|---|---|---|---|
| `GET /auth/authorize` | 免登（校验激活 `corpId`） | Query: `corpId`, `redirectPath`（白名单 `/wecom-sidebar*`，严禁 `//`/`\`/控制符）→ 302 企微 OAuth2 授权页（附一次性签名 `state`）；规范化 `Host`（去 `:443`/小写）生产强校验 `=== conn.sidebarDomain`，`redirect_uri` **严格锁 DB `https://${conn.sidebarDomain}/wecom-sidebar`**（非生产兜底开发配置基址，R2-P1-5） | 非法 `redirectPath` / `Host` 不匹配 / 未激活 `corpId` → 400/403 |
| `POST /auth/exchange` | 免登（校验一次性 `state`） | Body: `{ corpId, code, state }` → `{ principal, storeScope, entitlements, fallbackToken }` + `Set-Cookie: ls_wcsid`（`HttpOnly; SameSite=Lax; Path=/api/v1/wecom-sidebar`，`secure` 复用 `resolveCookieSecure(env)` 兼容本地 HTTP 测试，R2-P1-5） | 强校验 `storedState.corpId === body.corpId` 与 `timingSafeEqual`；租户/订阅 `INACTIVE`/`TRIAL`/`ARCHIVED`/冻结/`platform_admin`/离职/关开关/门店冻结 → 403 |
| `GET /session/me` | `requireSidebarAuth` | 返回 `WecomSidebarPrincipal`、三层门店作用域、`LITE` 剩余体验次数（`used/limit`）、未分店轻提示态 | 实时复核租户/订阅/在职/开关/门店冻结，事务外驱逐失效会话 |
| `POST /js-sdk/sign` | `requireSidebarAuth({ isWriteAction: false })` | Body: `{ url, forceRefresh?: boolean }` → `{ corpId, agentId, timestamp, nonceStr, corpSignature, agentSignature }` | `url` 自动去 `#hash`；`forceRefresh=true` 清 Redis ticket 缓存自愈重签；保留 CSRF 且在 `FROZEN_READONLY` 只读欠费态放行（R3-P2-2） |
| `GET /single-chat/brief` | `requireSidebarAuth` | Query: `externalUserId` → `{ archived, contact, promisedOffer, briefLines, isColdStart, defaultOpener, recommendedConcern, presetCapsules, stage, nextFollowUpAt, intentLevel, corpTags, lastUndoableAction, aiQuotaState, historyDetail }` | 0 积分、零写 944；多跟进人校验 + 2.5s `getExternalContactDetail` 兜底；`presetCapsules` 动态随 `WON`/928 近 30 天 Top 抗拒点返回（P2-3）；`BRIEF_VIEW` 按 `(member, date)` Redis 去重防写放大 |
| `POST /single-chat/archive` | `requireSidebarAuth` | Body: `{ externalUserId, storeId? }` → `{ leadId, created }` | 0 积分；多店未分店必传 `storeId` 并记 `lastPickedStoreId`；分布式锁 + 幂等建档（`sourceChannel='WECOM_DIRECT'`, `autoHandoff=false`） |
| `POST /single-chat/ai-assist` | `requireSidebarAuth` | Body: `{ externalUserId, storeId?, mode: 'REPLY' \| 'POLISH', capsuleKey?, customerMessage?, draftText? }` → `{ cached, candidates: [{ styleLabel, text, compliancePassed, matchedAsset? }], complianceHighlights?: ComplianceAnnotationItem[], quotaRemaining? }` | 胶囊模式先查三态隔离 10m 缓存（复核配图仍 `ACTIVE+PASS`）；最前置余额 ≥ 2 点 + `LITE` 20 次预检；LLM+980 后先 PG 原子扣次再 `settleAggregatedCommit`（失败释冻补偿减次） |
| `POST /single-chat/ai-assist/adopt` | `requireSidebarAuth` | Body: `{ externalUserId, mode, capsuleKey?, candidateIndex }` → `{ ok: true }` | 0 积分；写 `wecom_sidebar_events` 供助攻战报与高采纳话术统计 |
| `GET /assets` | `requireSidebarAuth` | Query: `q?, externalUserId?, chatId?, limit?` → `{ brandCard: { published, title, desc, url, picurl, storeName } \| null, items: [{ assetId, title, mediaType, mimeType, fileSize, thumbUrl, sendMode: 'image' \| 'video' \| 'news', degradedReason? }] }` | 0 积分；经新增 `searchSidebarAssets`（跳过 `verifyActor`，传三态 `AssetRange`：`boundRole==='tenant_owner' && !resolvedStoreId ? undefined : (resolvedStoreId ?? null)`，强制 `ACTIVE+PASS` + `storage_files(CONFIRMED)`，支持 `IMAGE\|VIDEO` 并以 1A 短时 `cover` 代理 URL 构造 `thumbUrl`，屏蔽 `BLOCKED`，R3-P0-1） |
| `POST /media/prepare` | `requireSidebarAuth` | Body: `{ kind: 'ASSET' \| 'BRAND_CARD', assetId?, storeId?, externalUserId?, chatId? }` → `{ sendMode: 'image' \| 'video' \| 'news', mediaId?, newsPayload?: { title, desc, url, picurl }, degradedReason? }` | 0 积分；**非老板强锁 `principal.storeScope.resolvedStoreId` 严禁信任请求体 `body.storeId`**（未分店协作者仅可发 `storeId IS NULL` 通用素材且不可越权发他店名片，由升级后的 `resolveAssetsForWecomDispatch` 兜底 403，R3-P0-1）；≤2MB 图 & ≤10MB MP4 走 60h `media_id` 缓存；>2MB 图 & >10MB/非 MP4 视频统一降级绝对 `https://` URL `news` 卡片（基址优先 `https://${conn.sidebarDomain}` 兜底 `WECOM_PUBLIC_MEDIA_BASE_URL`，`url=${base}/p/wecom-media/:previewToken`、`picurl=${base}/api/v1/public/wecom-media/:coverToken`，30 天 HMAC）；934 名片追加 `from=wecom_sidebar&member=<id>` |
| `POST /single-chat/progress` | `requireSidebarAuth` | Body: `{ externalUserId, storeId?, action: 'SET_FOLLOW_UP' \| 'COMPLETE_FOLLOW_UP' \| 'CLEAR_FOLLOW_UP' \| 'MARK_WON' \| 'APPEND_DEAL_AMOUNT' \| 'MARK_LOST' \| 'SET_INTENT_LEVEL', nextFollowUpAt?, dealAmountCents?, lostReason?, note?, intentLevel?, idempotencyKey }` → `{ leadStatus, intentLevel, dealAmountCents, nextFollowUpAt, lastUndoableAction }` | 0 积分；`lead_activities.idempotency_key` 物理防重累加；`SET_FOLLOW_UP` 固化预约人 `wecomUserId`；`COMPLETE_FOLLOW_UP` 清 `nextFollowUpAt` + 刷 `lastFollowedAt`；写 944 并发 ROI 事件 |
| `POST /single-chat/progress/undo` | `requireSidebarAuth` | Body: `{ externalUserId, activityId, idempotencyKey }` → `{ restoredStatus, dealAmountCents, lastUndoableAction: null }` | 0 积分；仅允许撤回 5 分钟内最新有效推进（否则 409），同事务置 `wecom_sidebar_events.reverted_at` 冲销助攻额并发布 ROI 变更事件 |
| `POST /single-chat/tags` | `requireSidebarAuth` | Body: `{ externalUserId, addTagIds: string[], removeTagIds: string[] }` → `{ corpTagIds }` | 0 积分；调企微 `mark_tag` 支持增删标签并更新本地缓存 |
| `POST /single-chat/ai-note/extract` | `requireSidebarAuth` | Body: `{ externalUserId, storeId?, rawText }` → `{ suggestedIntentLevel?, suggestedNextFollowUpAt?, suggestedTagIds, cleanedSummary, quotaRemaining? }` | 两步流第 1 步：余额 ≥ 2 点 + `LITE` 20 次预检（先原子扣次再扣分，R3-P2-5），不写 944 |
| `POST /single-chat/ai-note/commit` | `requireSidebarAuth` | Body: `{ externalUserId, storeId?, summary, intentLevel?, nextFollowUpAt?, addTagIds?, idempotencyKey }` → `{ ok: true }` | 两步流第 2 步：0 积分按用户勾选微调结果幂等写入 944 与企微标签 |
| `GET /reminder/:leadId` | `requireSidebarAuth` | 返回到期提醒落地页数据（客户昵称、备注名、`externalUserId`、预约事项、顾虑摘要、当前状态） | 0 积分；校验归属后提供跳转资料页 + 1 键 `COMPLETE_FOLLOW_UP`/延后改期 |
| `GET /group-chat/overview` | `requireSidebarAuth` | Query: `chatId` → `{ group: { chatId, name, memberCount, capacity: 200, joins7d, leaves7d, daysSinceLastBroadcast, healthStatus, ownerName }, highIntentLeads: [{ leadId, externalUserId, customerName, intentLevel, isFriend, followMemberName, promisedOffer, summaryLines, icebreakerCopy }], canSubmitKbCandidate }` | 0 积分；校验成员在本群或门店权限内；单次 SQL 查高意向（≤500ms） |
| `POST /group-chat/ai-assist` | `requireSidebarAuth` | Body: `{ chatId, questionText }` → `{ candidates: [{ styleLabel, text, compliancePassed }], quotaRemaining? }` | 余额 ≥ 2 点 + `LITE` 20 次先扣次后扣分 + 980 过审（R3-P2-5），面向公开群聊风格 |
| `POST /group-chat/kb-candidate` | `requireSidebarAuth` | Body: `{ chatId, question, answer, idempotencyKey }` → `{ insightId, status: 'PENDING' }` | 0 积分；校验 `ent.allowSidebarKbCandidate`（`PRO`+）；脱敏写 `wecom_feedback_insights`（`SIDEBAR_QA_CANDIDATE`），严禁写 976 正式库 |

##### B. 商家端 PC `/scrm` 增量 REST API（统一前缀：`/api/v1/merchant/scrm/*`，`requireMerchantAuth` 守卫）

| Method & Path | 权限与作用域 | 功能说明 |
|---|---|---|
| `GET /api/v1/merchant/scrm/overview`（扩展） | `lead.view` | 新增返回 `sidebarAiMonthlyUsage: { used, limit, remaining, monthKey }` 与 **`enabledGroupChannelCodeCount` / `maxGroupChannelCodes`**（R2-P2-4） |
| `GET /api/v1/merchant/scrm/sidebar-config` | `lead.view` | 获取侧边栏 3 步配置态（自有域名、DNS 解析目标、SSL/校验文件态、全员开关、授权回调 URL） |
| `PUT /api/v1/merchant/scrm/sidebar-config` | **`ctx.role === 'tenant_owner'` 独占** | 保存自有已备案子域名（RFC 1123 校验）与 `sidebarAllowAllActiveMembers` 开关；关闭开关时自增 `sidebarRevocationEpoch` 实时驱逐所有未绑定成员会话 |
| `POST /api/v1/merchant/scrm/sidebar-config/verify-file` | **`ctx.role === 'tenant_owner'` 独占** | 上传/替换 `WW_verify_*.txt`（正则校验 + ≤1KB + 单连接原子替换 + 全局唯一防跨租户覆盖冲突 409） |
| `POST /api/v1/merchant/scrm/sidebar-config/probe` | **`ctx.role === 'tenant_owner'` 独占** | 一键连通性体检（10s 租户频控 + RFC 1123 + 全量 A/AAAA 保留段过滤 + DNS 2s 超时 + 绑公网 IP 直连 `https.request({ agent: false })` + 禁 3xx + 4KB 截断） |
| `GET /api/v1/merchant/scrm/departments` / `POST /api/v1/merchant/scrm/members/assign-by-department` | `connector.manage`（显式保留 `ent.allowRealBinding` 403；店长仅限本门店且只可操作 `member.storeId IS NULL \|\| === ctx.storeId` 且原绑定非 `tenant_owner`；老板亦校验目标门店属本租户有效，R3-P2-3） | 拉取企微部门树并按两步契约 `{ mappings, dryRun?, conflictResolutions? }` 批量分店：`dryRun=true` 返回拟更新人数与多部门命中多门店 `conflicts[]`，用户弹窗点选后带 `conflictResolutions` 执行提交；成员门店变动后事务外驱逐受影响成员会话 |
| **`PATCH /api/v1/merchant/scrm/members/:id/bind`（收口并加固唯一既有路由，R2-P0-3 / R3-P2-3）** | **`connector.manage`（显式保留 `ent.allowRealBinding` 403；严禁平行新建 `/store` 与 `/bind-user`）** | 统一承载成员分店与绑定灵枢账号：先校验 `ent.allowRealBinding`（`TRIAL` 抛 403）与 `connector.manage`；无论老板或店长均校验非空 `patch.boundUserId` 存在且 `status === 'ACTIVE' && role !== 'platform_admin'`、非空 `patch.storeId` 属于本租户且 `ACTIVE && deletedAt === null`；非老板额外强校验**原 `member.boundUserId` 非 `tenant_owner` 且非他店用户**、`member.storeId IS NULL \|\| === ctx.storeId`、目标 `storeId` 仅限 `ctx.storeId`、目标 `boundUserId` 非 `tenant_owner` 且 `storeId === ctx.storeId`；变更提交后事务外驱逐该成员侧边栏会话 |
| `POST /api/v1/merchant/scrm/channel-entries/:id/replace-group-chats` | `connector.manage` / `lead.handoff`（按门店） | 原码续命：事务内校验目标群全部属于本租户、匹配 `entry.storeId`、`officialStatus === 0`、`memberCount < 200`，再调 `groupchat/update_join_way` 保持 `wecomConfigId` & `qrCodeUrl` 不变 |
| `GET /api/v1/merchant/scrm/groups/overview` / `GET /api/v1/merchant/scrm/groups` / `POST /api/v1/merchant/scrm/groups/sync` | `lead.view` / `connector.manage` | 3 联 KPI（含群主级官方近 7 日活跃群占比）、客户群分页列表（含高意向计数）、手动全量同步（Redis 冷却 ≥ 10 分钟） |
| `GET /api/v1/merchant/scrm/groups/:chatId/high-intent` / `PATCH /api/v1/merchant/scrm/groups/:chatId/store` | `lead.view` / `connector.manage` | 居中弹窗查看单群 A/B 高意向客户名单与跟进人；老板手动修正群归属门店 |
| `GET/POST/PUT /api/v1/merchant/scrm/group-welcome-templates` / `POST .../ai-draft` / `POST .../:id/notify` | `lead.view` / `content.generate` / `content.publish` | 入群欢迎语素材库 CRUD（`LITE` 手动限 1 套，`PRO`+ 开放 AI 起草），附带 `assetId` 时强制经 `resolveAssetsForWecomDispatch` 复核 `ACTIVE + PASS` 且 100% 过 980 后调 `group_welcome_template/add\|edit(notify=1)` |
| `GET /api/v1/merchant/scrm/group-broadcasts` / `POST .../draft` / `GET .../:id` / `PATCH .../:id` / `POST .../:id/approve` / `POST .../:id/nudge` | `lead.view` / `content.generate` / `content.publish` | 客户群精准合规群发全生命周期、按「群主 → 单群」查看回执明细、超 4 小时未确认轻催（受 `allowStaffNudge` 校验） |
| `PUT /api/v1/merchant/scrm/groups/health-patrol` | `content.publish`（单店店长 `scope:'STORE'`，多店限老板） | 更新 `wecom_connections.auto_group_health_enabled` 并经 `syncNurtureRoutines` 同步启停 946 `WECOM_GROUP_HEALTH_PATROL` 0 积分每日巡检（R2-P0-5） |
| `GET /api/v1/merchant/scrm/sidebar/analytics` | `lead.view`（跨门店排行仅 `ENTERPRISE` + `tenant_owner`） | 「养熟与复盘」顶部侧边栏助攻指标条（已扣减 `reverted_at IS NOT NULL`）+ `ENTERPRISE` 跨门店采用率与高采纳话术 Top 5 汇总表 |

##### C. 公开根/素材代理路由、952 管理端裁决与企微 Webhook 扩展

- **`GET /WW_verify_:rest`**（注册于根 `app`，免登录）：正则校验 `^WW_verify_[A-Za-z0-9_-]{8,64}\.txt$`，经 `withPlatformAdminTransaction` **联查 `wecom_domain_verifications INNER JOIN wecom_connections`** 强制过滤 `wecom_connections.status = 'ACTIVE' AND wecom_connections.deleted_at IS NULL`（P1-4），命中返回 `200 text/plain; charset=utf-8`（`X-Content-Type-Options: nosniff`、`Cache-Control: public, max-age=300`），解绑或未命中立返 `404 text/plain`。
- **`GET /api/v1/public/wecom-media/:signedToken`** & **`GET /api/v1/public/wecom-media/:signedToken/meta`**（已拍板 **1A，30 天有效**，免登录 + Redis 外置 IP 频控 `RedisKeys.wecomPublicMediaRateLimit(ip)`，R2-P0-2）：
  - Token 格式：`base64url(JSON({ tid, aid, kind: 'preview' | 'file' | 'cover', exp })).base64url(HMAC_SHA256(WECOM_PUBLIC_MEDIA_SECRET))`，`exp` 默认签发时刻 + **30 天**（`2_592_000s`），验签强制 `crypto.timingSafeEqual` + Zod `safeParse`；
  - 路由 `GET /api/v1/public/wecom-media/:signedToken` 仅允许 `kind === 'file' | 'cover'`（拒 `preview` 403）；路由 `/meta` **仅允许 `kind === 'preview'`**（拒 `cover`/`file` 403 防封面 Token 越权读原视频），且其返回的子代理 URL（`fileProxyUrl`、`coverProxyUrl`）**严格继承原 Token 的 `exp`（剩余有效秒数 = `origExp - nowSec`，严禁重新签发 30 天导致无限续期）**；
  - 验签通过且未过期后，经 `@lingshu/core-domains/assets` 新增公开只读端口 `resolveAssetForPublicWecomProxy`（底层查询 `packages/db/src/repositories/assets/distribution.ts`，**绕开 `fileQueryPort` 对 `bizDomain==='assets'` 的阻断**），同 `TenantTx` 强校验：**`tenants` 非 `ARCHIVED` 且 `!isFrozen`** + **`media_assets` 表 `status === 'ACTIVE' && light === 'PASS'`** + 联查 **`storage_files` 表 `status === 'CONFIRMED' && deleted_at IS NULL`**；当 `kind === 'cover'` 且 `mediaType === 'VIDEO'` 时联查 `media_assets.cover_file_id`（若为空或文件缺失，直接回落至内置默认视频封面静态图，**绝不 302 到 `.mp4`**）；
  - 校验通过后签发短时（≤300s）COS 预签名 URL 并 `302` 跳转，统一附安全防抓取响应头：`Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Robots-Tag: noindex, nofollow`；素材拉黑/下架/删除或租户冻结即刻返回 `404/410`。
- **952 管理端裁决写回入口（收口至既有 `apps/api/src/modules/job-control/recovery.routes.ts`，R2-P0-4 / R3-P1-6）**：`POST /api/v1/admin/jobs/recovery/wecom-group-broadcast`（`guards.requireAdminAuth({ permission: 'admin.jobs.manage' })`），Zod `superRefine` 强校验 Body `{ tenantId, caseId, dispatchId, action: 'ATTACH_MSGID' | 'CONFIRM_FAILED' | 'CONFIRM_COMPLETED', wecomMsgId?, reason?, round, revision, idempotencyKey }` 且 **`action === 'ATTACH_MSGID'` 时 `wecomMsgId` 必传非空（`trim().min(1).max(128)`）**；同 `TenantTx` 严格按顺序执行：
  1. 行锁校验 `recovery_cases` 满足 `(tenant_id = tenantId AND id = caseId AND kind = 'WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN' AND object_id = dispatchId)`，不匹配立即抛 409 并记录 `beforeRevision = incident.revision`；
  2. 先调 **`recoveryRepository.command(tx, tenantId, { tenantId, caseId, action: 'REQUEST_REVIEW', round, revision, evidenceRef: \`dispatch:${dispatchId}:${action}:${wecomMsgId ?? ''}\`, idempotencyKey }, actor.userId)`**：若 `beforeRevision !== revision` 说明命中同一 `idempotencyKey` 幂等重放，直接幂等返回不再改动派发单（相同键改参自动被 `recoveryRepository.replay` 摘要校验 409 拒绝）；
  3. 仅新建事件（`beforeRevision === revision`）时行锁 `wecom_group_broadcast_dispatches` 强校验 **`dispatch.dispatchStatus === 'UNKNOWN'`**（否则抛 409 整事务回滚），按三态写回（`CONFIRM_COMPLETED` 同事务把名下 `QUEUED` 目标置 `DELIVERED` 且 `sentAt = now`；`CONFIRM_FAILED` 同步置 `FAILED` 释放日 1 唯一槽）→ 调 `finalizeGroupBroadcastStatusInTx` 重算主单状态。
- **`POST /api/v1/webhooks/wecom/callback/:corpId` 新增 3 类事件路由**：
  1. `Event === 'change_external_chat'`：写 `SET ls:{tid}:wecom:group-dirty:{chatId} <nowMs> EX 300` 并以 2~3 秒防抖延迟投递 `wecom.group_chat_sync`（执行完毕后检查 dirty 时间戳是否更新，最多闭环重扫 3 轮，零吞事件，P1-3）。
  2. `Event === 'change_contact'`（`ChangeType === 'delete_user' | 'update_user'`）：`delete_user` 置 `isActive = false`；**`update_user` 仅当 XML `<Status>` 存在且非空且 `!== '1'` 时置 `isActive = false`**（绝不因改名/改部门缺 `<Status>` 误踢在职员工，P1-3）；事务提交后于事务外驱逐该成员全部 Redis 会话。
  3. `Event === 'change_external_contact'`（`ChangeType === 'del_follow_user' | 'del_external_contact'`）：从 `wecom_contact_identities.follow_wecom_userids_json` 移出对应 `UserID`，若移除后数组为空则置 `is_friend = false`（`del_follow_user` 同步标记客户删好友态，P0-2）。

##### D. 总管家 `sys_wecom` 工具（L1 起草 + 2 个 L2 确认）与 2 张 A2UI 确认卡（P0-1）

| 工具名（`sys_wecom`） | HITL 与权限 | 对应 A2UI 卡片（`a2ui-catalog.ts`） | 允许动作类（`LiquidActionKind`） | `APPROVED_WITH_EDITS` 策略 |
|---|---|---|---|---|
| `sys_wecom_generate_group_broadcast_draft` | `L1_AUTO` / `content.generate` | 无（仅落库 `PENDING_APPROVAL` 草稿返回 `broadcastId`、目标群摘要与 980 过审文案，供下一步弹 L2 卡） | — | — |
| `sys_wecom_create_group_join_way` | `L2_INLINE_CONFIRM` (`isHardRedline: true`, `recoveryPolicy: 'IDEMPOTENT_REPLAY'`) / `connector.manage` | `wecom_group_code_confirm` | `HITL_DECISION`、`INSPECT_NAV`（确认后海报走 `{ modalKind: 'wecom_group_code_poster', refId: entryId }` + `/scrm?tab=codes`）、`LOCAL_UI` | 禁直改（422 `HITL_EDIT_NOT_SUPPORTED`） |
| `sys_wecom_draft_group_broadcast` | `L2_INLINE_CONFIRM` (`isHardRedline: true`, `recoveryPolicy: 'IDEMPOTENT_REPLAY'`) / `content.publish` | `wecom_group_broadcast_confirm` | `HITL_DECISION`、`LOCAL_UI`（行内微调切态锁定外层栏）、`INSPECT_NAV`（配图走 `{ modalKind: 'media_preview', source: 'asset', refId: assetId }` + `/scrm?tab=groups`） | **允许仅改 `contentText`**（`agent-hitl.service.ts:754` 前规范化 `argsToValidate = { ...orig, contentText: nextContent }` 融合复用既有 `safeParse`/唯一 980/`computeArgsDiff`，L841/935 统一落库与透传锁定参数，拦截返回 422 + `ComplianceAnnotationItem[]`；`execute()` 不重检） |

##### E. `WecomGatewayPort` 新增 13 个企微官方合规方法（Prod / Mock 双实现）

1. `getOAuthUserInfo(tenantId, connectionId, creds, code)` → `GET /cgi-bin/auth/getuserinfo`
2. `getJsApiTickets(tenantId, connectionId, creds, forceRefresh?)` → `GET /cgi-bin/get_jsapi_ticket` & `GET /cgi-bin/ticket/get?type=agent_config`（Redis 缓存 7000s + 分布式锁防击穿）
3. `listDepartments(tenantId, connectionId, creds)` → `GET /cgi-bin/department/simplelist`（或 `department/list`）
4. `markExternalContactTag` 扩展支持 `removeTagIds?: readonly string[]`（企微原生 `/cgi-bin/externalcontact/mark_tag` 的 `remove_tag`）
5. `uploadTempMedia` 扩展支持 `type: 'image' | 'video'`
6. `sendAppTemplateCard(tenantId, connectionId, creds, input)` → `POST /cgi-bin/message/send`（`msgtype: 'template_card'`, `card_type: 'text_notice'`）
7. `createGroupJoinWay(...)` → `POST /cgi-bin/externalcontact/groupchat/add_join_way`
8. `updateGroupJoinWay(...)` → `POST /cgi-bin/externalcontact/groupchat/update_join_way`
9. `listGroupChats(...)` → `POST /cgi-bin/externalcontact/groupchat/list`
10. `getGroupChatDetail(...)` → `POST /cgi-bin/externalcontact/groupchat/get`（`need_name: 1`）
11. `upsertGroupWelcomeTemplate(...)` → `POST /cgi-bin/externalcontact/group_welcome_template/add` / `edit`（`notify: 1`）
12. `addGroupMsgTemplate(...)` → `POST /cgi-bin/externalcontact/add_msg_template`（`chat_type: 'group'`, 强制显式传 `chat_id_list` ≤ 200）
13. `getGroupChatStatistic(...)` → `POST /cgi-bin/externalcontact/groupchat/statistic`（按 `owner_filter.userid_list` 每批 ≤ 100）

---

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `WECOM_SIDEBAR_CNAME_TARGET` | `/scrm` 3 步向导展示给商家的固定 CNAME 接入目标域名（如 `sidebar-cname.lingshu.ai`） | 本地开发默认 `localhost`；`prod` 必填（缺失时 `/scrm` 侧边栏向导提示管理员配置网关环境变量，不影响客户群能力） | `apps/api` 启动加载 `loadEnv()` |
| `WECOM_SIDEBAR_STATE_SECRET` | 侧边栏 OAuth2 `state` HMAC-SHA256 签名密钥（独立于商家登录密钥） | 未显式设置时派生自既有 **`COOKIE_SECRET`**（`apps/api/src/config/env.ts:19`，P1-8 修正）；`prod` 建议独立配置 | `apps/api` 启动加载 |
| `WECOM_PUBLIC_MEDIA_SECRET` | 932 降级 `news` 卡片 30 天 HMAC 匿名公开素材代理签名密钥（1A 方案） | 未显式设置时派生自 **`COOKIE_SECRET`** + 固定域盐；`prod` 建议独立配置（≥32 字节） | `apps/api` 启动加载 |
| `WECOM_PUBLIC_MEDIA_BASE_URL` | 932 降级 `news` 卡片绝对 `https://` 基址兜底（优先取 `https://${conn.sidebarDomain}`，未配置侧边栏域名时兜底此基址，确保企微 `sendChatMessage` 永不收相对路径，R2-P0-2） | 本地开发默认 `http://localhost:5173`；`prod` 必填（参照 `apps/api/src/config/env.ts:229-235`，在 `EnvSchema.superRefine` 对 `NODE_ENV === 'production'` 强校验其为非 `localhost`/`127.0.0.1` 的合法 `https://` URL，启动期 fail-fast，R3-P2-4） | `apps/api` 启动加载 |
| `GEO_PUBLIC_BASE_URL`（复用既有） | 934 门店品牌名片公开 URL 拼装基址 | 复用既有配置 | 运行期读取 |
| 反向代理 / Ingress 路由规则与 Vite 开发代理 | 网关将 `^/WW_verify_[A-Za-z0-9_-]{8,64}\.txt$`、`/api/v1/wecom-sidebar/*` 与 `/api/v1/public/wecom-media/*` 优先反代至 `apps/api`（绕过 SPA fallback）；`apps/web-merchant/vite.config.ts` 同步补 `'^/WW_verify_': 'http://127.0.0.1:3000'` 代理（P1-7） | 部署文档与 `vite.config.ts` 同步补齐 | 网关 / Vite 启动生效 |

---

### 2.3 分模块详细设计

#### 2.3.1 `packages/shared` 与 `packages/billing`（SSOT 契约、计费项与四档权益）

- **`packages/shared/src/wecom.ts` & `wecom-api.ts`**：`WECOM_CHANNEL_ENTRY_TYPES` 增 `'GROUP_JOIN_WAY'`；**`WECOM_ACTION_JOB_KINDS` 增 `'FOLLOWUP_REMINDER'`**（R2-P1-2）；`CreateScrmChannelEntryBodySchema` 补齐 `GROUP_JOIN_WAY` 分支（`groupChatIds` 1~5 个、`autoCreateRoom`、`roomBaseName`、`roomBaseId`、可选 `secretCode`）；新增 `WECOM_GROUP_HEALTH_STATUSES = ['HEALTHY', 'NEAR_FULL', 'URGENT_ROTATE', 'DORMANT']`；扩展 `WecomPlanEntitlementsSchema` 新增 PRD 8.2 节全部 8 个字段。
- **`packages/shared/src/wecom-nurture.ts`**：`WECOM_FEEDBACK_KINDS` 增 `'SIDEBAR_QA_CANDIDATE'`。
- **`packages/shared/src/wecom-sidebar.ts`（新增）**：收口侧边栏与客户群全部请求/响应 Zod DTO（含 `AssignMembersByDepartmentBodySchema` 的 `dryRun` + `conflictResolutions`、`ScrmOverviewDto` 的 `sidebarAiMonthlyUsage` + `enabledGroupChannelCodeCount`/`maxGroupChannelCodes`、`complianceHighlights: ComplianceAnnotationItem[]`）、`WecomGroupCodeConfirmCardPropsSchema`、`WecomGroupBroadcastConfirmCardPropsSchema` 与面向用户去研发化文案常量。
- **`packages/shared/src/a2ui-catalog.ts` & `a2ui-actions.ts`（P0-1）**：
  - `A2UI_BUSINESS_COMPONENTS` 与 **`HITL_CONVERGEABLE_CARD_COMPONENTS`** 同步加入 `'wecom_group_code_confirm'` 与 `'wecom_group_broadcast_confirm'`；
  - `LIQUID_INSPECT_MODAL_KINDS` 新增 `'wecom_group_code_poster'`；配图放大明确使用既有 `{ modalKind: 'media_preview', source: 'asset', refId: AssetId }`。
- **`packages/shared/src/lead.ts`**：`LEAD_ACTIVITY_ACTOR_TYPES` 增 `'WECOM_MEMBER'`；`LEAD_ACTIVITY_TYPES` 增 `'SIDEBAR_ACTION_UNDONE'`；**`BUILTIN_LEAD_SOURCE_CHANNELS` 增 `WECOM_DIRECT: '企微好友直聊'`**（P1-8）。
- **`packages/shared/src/proactive-routine.ts`（P0-8）**：`ROUTINE_TYPES`、`getRoutineKindByType`（归入 `'SCHEDULED'`）与 `ROUTINE_TYPE_LABELS`（`'社群健康与满员巡检'`）同步增 `'WECOM_GROUP_HEALTH_PATROL'`。
- **`packages/shared/src/jobs.ts`**：
  - `ASYNC_WORKLOAD_JOB_NAMES` 增 `WECOM_GROUP_CHAT_SYNC = 'wecom.group_chat_sync'`、`WECOM_FOLLOWUP_REMINDER_PUSH = 'wecom.followup_reminder_push'`、`WECOM_PLG_BOSS_NOTIFY = 'wecom.plg_boss_notify'`；
  - `MAINTENANCE_JOB_NAMES` 增 `WECOM_GROUP_RECEIPT_POLL = 'wecom.group_receipt_poll'`（每 10 分钟）、`WECOM_MEMBER_STATUS_RECONCILE = 'wecom.member_status_reconcile'`（每日 04:00 东八区）。
- **`packages/shared/src/tenant.ts`**：在 `RedisKeys` 注册 14 类键工厂（零私有并发槽，严守门禁 L1）：`wecomSidebarOAuthState`、`wecomSidebarSession`、`wecomSidebarMemberSids`、`wecomJsApiTicket`、`wecomSidebarCapsuleCache`（含三态 `storeScopeKey`）、`wecomTempMediaCache`、`wecomGroupSyncCooldown`、`wecomGroupDirty`、`wecomGroupPatrolBroadcastCooldown`（AC-10 巡检播报防重复冷却，R3-P1-1）、`wecomSidebarMemberRateLimit`、`wecomDomainProbeRateLimit`、`wecomPublicMediaRateLimit`（`ls:sys:wecom:public-media-rl:{ip}`，R2-P0-2）、`wecomSidebarBriefViewDedup`、`wecomContactIngestLock`。
- **`packages/shared/src/ids.ts` & `errors.ts`**：新增 10 枚 Branded ID（`wdv`、`wsau`、`wsev`、`wgrp`、`wgmb`、`wgwt`、`wgb`、`wgbd`、`wgbt`、`wgds`）；新增错误码 `WECOM_SIDEBAR_ACCESS_DENIED`、`WECOM_SIDEBAR_AI_QUOTA_EXCEEDED`（入 `PORTAL_FORBIDDEN_KEEP_CODES`）、`WECOM_VERIFY_FILE_CONFLICT`、`WECOM_DOMAIN_PROBE_FAILED`、`WECOM_GROUP_DAILY_LIMIT_EXCEEDED`。
- **`packages/billing/src/domain/plans.ts` & `catalog-seed-data.ts`（P0-4）**：
  - 补齐 `TRIAL`/`LITE`/`PRO`/`ENTERPRISE` 8 项 `wecom` 权益；
  - 在 `catalog-seed-data.ts` 注册 3 个 927 聚合父计费项：`wecom.sidebar_ai_assist`、`wecom.group_welcome_draft`、`wecom.group_broadcast_draft`，全部显式配置 **`freeOnFailure: true`**、`mode: 'FLAT_UNIT'`、`chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 1 }`（严禁透支，方案 A 吸收尾差）。

#### 2.3.2 企微侧边栏认证、防绕过 SSRF 体检与副驾驶服务（`packages/core-domains/src/wecom/services/`）

1. **`wecom-sidebar-auth.service.ts`**：
   - 双轨身份解析与 `verifySidebarSessionLive`（R2-P0-3 / R2-P1-4 / R2-P1-5 / R2-P2-2 / R3-P2-2）：`TenantIdSchema.safeParse` 非法统一 401；短 `TenantTx` 核验 `tenants`（拦 `!tenant || status IN ('INACTIVE','TRIAL','ARCHIVED') || isFrozen`）、`subscriptions`（拦 `!sub || status IN ('INACTIVE','TRIAL','ARCHIVED') || !ent.allowSidebarRealUse`）、`tenantReadOnly = tenant.status === 'FROZEN_READONLY' || sub.status === 'FROZEN_READONLY'`（仅对 `isWriteAction: true` 路由返回 403，放行 `POST /js-sdk/sign` 只读鉴权）、`wecom_connections`（`ACTIVE` + `sidebarRevocationEpoch`）、`wecom_members`（`isActive`；仓储收口至 `wecomConnectionRepository`）、`users`（拦 `status !== 'ACTIVE' || role === 'platform_admin'`，`BOUND_USER` 以 `boundUser.role + boundUser.storeId` 决定门店与权限，老板不进未分店降级）；门店查询按 `effectiveStoreId` 单查 `findById`，仅无门店且非老板执行 `listActiveSample(tx, tenantId, 2)` O(1) 判定 `isMultiStore: boolean`；明确 `COLLABORATOR` 构造 `TenantContext` 契约（`userId: 'usr_system_wecom'`, `role: 'store_operator'`, `storeId: resolvedStoreId`, 透传 `entitlements.planCode`）；**事务内零 Redis I/O，驱逐一律在事务外执行**。
   - 域名托管与防绕过 SSRF 一键体检（R2-P2-5）：
     - `uploadVerifyFile`：严格正则 + ≤1KB + 事务内以 `UNIQUE(tenant_id, connection_id)` 原子替换旧文件 + `UNIQUE(file_name)` 防跨租户冲突（409）；
     - `probeSidebarDomain`：10 秒租户频控（`RedisKeys.wecomDomainProbeRateLimit`）→ RFC 1123 纯主机名校验 → `dns.promises.resolve4` + `resolve6`（加 **2s 超时**）解析全量 A/AAAA 并拒绝全部保留网段（含 `10/8`、`127/8`、`169.254/16`、`172.16/12`、`192.168/16`、`100.64/10`、`0/8`、`192.0.0.0/24`、`198.18.0.0/15`、`224/4`、`240.0.0.0/4`、`::/128`、`::1`、`64:ff9b::/96`、`2001:db8::/32`、`fc00::/7`、`fe80::/10`、`ff00::/8`、`::ffff:0:0/96`）→ 选定已校验公网 IP 直连 `https.request({ host: verifiedIp, port: 443, path: '/' + fileName, servername: domain, headers: { Host: domain }, agent: false })` 封死 DNS Rebinding 与连接池复用 → 拒绝全部 3xx → 超时 3s、流式读超 4KB 立即 `req.destroy()` → 精确比对状态 200 与文件内容。
2. **`wecom-sidebar-copilot.service.ts`**：
   - **WecomModelPort 扩展与 API 侧真实装配**：在 `packages/core-domains/src/wecom/ports.ts` 与 `adapters/wecom-model-nurture.adapter.ts` 新增 4 个方法：`generateSidebarReply`、`polishSidebarDraft`、`extractSidebarNote`、`draftGroupWelcomeAndBroadcast`（统一传 `maxOutputTokens` 与 `WecomAggregatedBillingRef`）；`apps/api/src/app.ts:2019-2034` 的 `wecomModelPort` 透传展开 `createWecomModelNurtureAdapter(modelRuntimeCenter.client)`。
   - **单聊简报**：先多跟进人校验（`followWecomUserIdsJson` → miss 则限时 2.5s 调 `getExternalContactDetail` 兜底并回写）；未建档走 0 积分只读预览不写 944；已建档聚合 944 线索 + 930/928 前情 + 5 分钟可撤回动作 `lastUndoableAction`；按 `lead.status === 'WON'` 与 928 近 30 天 Top 抗拒点直接返回 `presetCapsules`；`BRIEF_VIEW` 事件经 `RedisKeys.wecomSidebarBriefViewDedup` 按日去重。
   - **未入池老客幂等建档 `ensureLeadArchivedForExternalContact`（R3-P0-2）**：先在 `TenantTx` 校验 `targetStoreId` 属于本租户且 `status === 'ACTIVE' && deletedAt === null`（已分店成员强锁 `resolvedStoreId`；仅 `isUnassignedMultiStore` 或老板可传 `pickedStoreId`），经 `withLock` 串行并**仅在调用 `leadIngestPort.ingestLead` 时传入已校验门店的局部上下文 `{ ...sidebarCtx, storeId: targetStoreId }`**（避免多店未分店协作者撞 `assertLeadStoreAccess` 100% 403 死锁，且不削弱全局 `assertLeadStoreAccess` 也不扩大 KB/素材侧 `storeId: undefined` 权限）。
   - **双模式 AI 帮回/改写（R2-P0-3 / R2-P1-4 / R3-P1-3）**：三态隔离 10m 缓存（`storeScopeKey = boundRole === 'tenant_owner' && !resolvedStoreId ? 'ALL_STORES' : (resolvedStoreId ?? 'GLOBAL')`，命中前复核配图仍 `ACTIVE+PASS`）→ 只读门禁（**余额 ≥ 2 点**对齐 `estimateAndHold(2)` + `LITE` 查 PG `used_count < 20` + 频控）→ `estimateAndHold(meterKey: 'wecom.sidebar_ai_assist', quantity: 2, allowOverdraft: false)` → LLM → 980 `checkFields`（返回兼容 `ComplianceHit` 的 `fields[].hits`，经纯函数 `toComplianceAnnotations` 转为 `ComplianceAnnotationItem[]`）→ **若 `LITE` 先 PG 条件原子扣次 `WHERE used_count < 20`** → 成功再 `settleAggregatedCommit(capOverdraftAtLimit: true)` → **commit 成功后**才落 PLG 80%/100% 标记 + 写 946 站内播报 + 事务外旁路投递企微战报（旁路入队异常仅记 warn 不返回 500）；若 commit 失败，在 `catch` 中经 `const rel = await meteringService.releaseHold(...)` 释冻，**仅当 `quotaIncremented && rel.status === 'RELEASED'` 时执行 PG 补偿 `GREATEST(0, used_count - 1)`**。
   - **素材检索与媒体/名片准备（1A[30天] + 2A，R2-P0-2 / R3-P0-1）**：
     - 升级 `packages/core-domains/src/assets/distribution.ts:141` `resolveAssetsForWecomDispatch`：新增 `if (ctx.role !== 'tenant_owner' && storeId === null && row.storeId !== null) throw AppError.forbidden(...)`，彻底封死未分店协作者越权使用他店专属素材；
     - 在 `packages/db/src/repositories/assets/distribution.ts` 与 `packages/core-domains/src/assets/distribution.ts` 新增 `searchSidebarAssets(tenantId, range: AssetRange, query)`（跳过 `verifyActor`，接收三态 `AssetRange`，强制 `media_assets(ACTIVE+PASS)` 联查 `storage_files(CONFIRMED)`，同时支持 `IMAGE | VIDEO`，并以 1A 短时 `cover` 代理 URL 构造 `thumbUrl`），同步扩 `WecomAssetSearchPort`；
     - `POST /media/prepare` 对非老板强锁 `principal.storeScope.resolvedStoreId`（严禁信任请求体 `body.storeId`）；`WecomAssetSearchPort.downloadAssetBuffer` 扩至 3 参 `(storageKey, providerCode?, mimeType?)` 并在 `apps/api/src/app.ts:2002-2016` 按真实 `mimeType` 推导文件名后缀；≤2MB 图片与 ≤10MB MP4 视频复用 60h `media_id` 缓存；>2MB 图片与 >10MB/非 MP4 视频按绝对 `https://` 基址（优先 `https://${conn.sidebarDomain}`，兜底 `WECOM_PUBLIC_MEDIA_BASE_URL`）签发 30 天 HMAC Token 降级为 `news` 图文卡（`url=${base}/p/wecom-media/:previewToken`、`picurl=${base}/api/v1/public/wecom-media/:coverToken`）。

#### 2.3.3 跨领域契约增量（944 / 928 / 930 / 934 / 931 / 946 / 952）

- **944（`packages/core-domains/src/lead/`，R2-P1-2 / R2-P2-6 / R3-P0-2）**：
  - 新增 `lead-sidebar.port.ts`：明确以企微多跟进人归属（`wecom_contact_identities.follow_wecom_userids_json` / 群成员归属）为授权真源，**严禁复用 `assertLeadStoreAccess` 误拦多销售共客或未分店协作者**（R3-P0-2）；提供 `mutateLeadFromSidebar`（接入 `LeadDomainEventBus` 发布 ROI 状态变更事件；锁 `leads` 行查 `lead_activities.idempotency_key` 幂等防重 + 23505 兜底；支持 `WECOM_MEMBER`、`COMPLETE_FOLLOW_UP`、`APPEND_DEAL_AMOUNT`、`SET_FOLLOW_UP` 固化 `metadataJson.sidebarFollowUpWecomUserId`/`sidebarFollowUpMemberId`）、`undoSidebarAction`（仅允许撤回该线索 5 分钟内最新有效推进活动否则 409，同步置 `wecom_sidebar_events.reverted_at` 冲销助攻额并发布 ROI 事件）、`getLastUndoableAction`、`batchFindHighIntentByExternalUserIds`。
  - `lead-nurture-query.port.ts` 显式新增 `listLeadStatusesInTx(tx: TenantTx, tenantId: TenantId, leadIds: readonly LeadId[])`。
  - `lead-sla-sweep.service.ts`（跨域解耦，R2-P1-2 & R2-P2-6）：不直插 `wecom` 表，改为注入可选回调 `onFollowUpDueInTx` 与 `onFollowUpDueAfterCommit`；在 `apps/job-worker` 装配侧于 `TenantTx` 内仅当该租户存在激活态 `wecom_connections` 时写入 `wecom_action_jobs`（列 **`kind = 'FOLLOWUP_REMINDER'`** + `connectionId = activeConn.id` + 唯一幂等键含 `leadId + nextFollowUpAt`），提交后投递队列；**即使站内 `recipients` 为空，只要写入了 Outbox 也记入 `followUpAlertedIds` 防重复扫盘**；`apps/job-worker/src/handlers/wecom.handlers.ts`（`WECOM_ACTION_JOB_SWEEP`）同步补齐 `kind: 'FOLLOWUP_REMINDER'` 的扫描、退避与补投分支。
- **928（`wecom-wakeup.service.ts` & `wecom-feedback.service.ts` & `sys-wecom-nurture.tools.ts`，R2-P2-4）**：
  - `wecom-wakeup.service.ts:140-149` 强校验 `if (!idRow || !idRow.isFriend || idRow.isDeletedByCustomer)` 直接跳过，严禁缺行 fallback 误放行仅入群未加微成员；`decideCampaign` 审批锁内调 `listLeadStatusesInTx` + `isFriend` 二次过滤 `WON`/`LOST`/`INVALID` 与新跟进线索。
  - `wecom-feedback.service.ts:listInsights`：多店非老板（`ctx.role !== 'tenant_owner' && ctx.storeId`）强制叠加 `storeId` 过滤（匹配 `ctx.storeId` 或 `storeId IS NULL`）；`LITE`（`TOP3_READONLY`）先查常规 Top 3 再并集放行全部待审 `kind = 'SIDEBAR_QA_CANDIDATE' AND status = 'PENDING'` 只读列表（不因 `hitCount=1` 被截断）；超 7 天未审候选始终不隐藏；`apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.ts:90-100` `sys_wecom_feedback_summary` 复用 `feedbackService.listInsights` 后显式 **`.slice(0, 10)`**（对齐卡片 `.max(10)` 契约）并对 `TRIAL` 403（`WECOM_PLAN_REQUIRED`）优雅降级返回空列表与升级提示（R3-P1-4）。
- **930（`wecom-welcome.service.ts` / `wecom-identity.service.ts` / `wecom-identity.repository.ts` / `wecom-nurture-sync.repository.ts` / `wecom-channel-entry.service.ts` / `wecom-connection.service.ts`，R2-P0-3 / R2-P1-1 / R2-P1-6 / R3-P1-2 / R3-P2-3）**：
  - **`wecom-identity.service.ts`（`ResolveAndIngestWecomContactInput` 增 `isFriend?: boolean`）与 `wecom-welcome.service.ts:343-356`（R2-P1-1 / R3-P1-2）**：`add_external_contact` 与侧边栏归档显式透传 `isFriend: true`，仅客户群 diff 入池传 `isFriend: false`；**`wecom-identity.service.ts:96` 唤醒 `WAIT_FRIEND` `TAG` 任务条件收紧为 `if (identity.isFriend && identity.contactExternalUserId)`**（防止仅入群未加好友误唤醒企微 `mark_tag` 报错）；`upsertByUnionidOrExternalId` 已有 `true` 绝不降级，行合并/更新对 `follow_wecom_userids_json` 取去重并集；`upsertSyncedContactsBatch` 同页先按 `externalUserId` 聚合多跟进人、强制 `is_friend = true` 并以 JSONB 去重并集更新；
  - `wecomChannelEntryService`：`createEntry` 改显式三分支（`CONTACT_WAY` / `KF_LINK` / `GROUP_JOIN_WAY`）并全链路（含 `enableEntry` 与前端 `ScrmChannelCodesTab`）按 `'STANDARD' | 'GROUP'` 分域统计配额；`GROUP_JOIN_WAY` 支持可选 `secretCode` 对接 931；`replaceGroupJoinWayChats` 事务内校验所有目标群属于本租户/匹配 `entry.storeId`/`officialStatus === 0`/`memberCount < 200`；
  - `wecomConnectionService`：`disconnectConnection` **以及 `saveConnection` 切换 `corpId` 断开旧连接分支（L214-220，R2-P1-6）**均同事务自增 `sidebarRevocationEpoch`、删除旧连接的 `wecom_domain_verifications` 并暂停 `WECOM_GROUP_HEALTH_PATROL`；唯一收口加固 `bindMember`（`PATCH /scrm/members/:id/bind`）与 `assignMembersByDepartments`（显式保留 `ent.allowRealBinding` 403 + `connector.manage` + 老板亦校验非空 `boundUserId` `ACTIVE && !== platform_admin` 与非空 `storeId` 属本租户有效 + 严禁店长绑老板或劫持原绑定为 `tenant_owner`/他店的成员，提交后事务外驱逐会话，R3-P2-3）。
- **934 & 931（`934-CH-01`）**：`geo-anchor.service.ts` 新增 `getPublishedBrandCardForWecom(ctx, storeId)`；934 名片与 931 追爆挂载放行 `GROUP_JOIN_WAY`（931 保持 `entry.secretCode` 非空校验，创建群活码时显式提供可选暗号配置）。
- **946 七处完整接入（含 `fanoutBroadcastInTx` 播报落库与三端必填装配，R3-P1-1 / R3-P1-5）与 952 绑案幂等裁决（R3-P1-6）**：
  - 946 七处改动点：① `packages/shared/src/proactive-routine.ts`（`ROUTINE_TYPES` / `getRoutineKindByType` / `ROUTINE_TYPE_LABELS`）；② **`proactive-routine.executor.ts:468-524`（接入 `WECOM_GROUP_HEALTH_PATROL` + `skipCreditGate`，扩展 `WecomNurtureRoutineTrigger` 返回可选 `broadcasts?: ReadonlyArray<{ broadcastKind, title, cardPayload }>`，在 L512-520 同事务调用 `deps.routineService.fanoutBroadcastInTx(tx, tenantId, preflight.recipients, ...)` 真落库 AC-10 末槽换码/沉寂群破冰[设 `allowDraftChat: true`]/周一侧边栏助攻战报三类管家播报，R3-P1-1）**；③ `proactive-routine.service.ts:526`（创建与 `resumeRoutine` 加 `skipCreditGate`）；④ **`packages/core-domains/src/wecom/adapters/wecom-model-nurture.adapter.ts:244-299`（`createWecomNurtureRoutineTrigger` 将 `groupHealthService` 设为必填依赖由 TS 编译期兜底无遗漏，显式分支 `WECOM_GROUP_HEALTH_PATROL` 与 `WECOM_FEEDBACK_CLUSTER` 消除 `else` 穿透误扣 3 积分！同步在 `apps/api/src/app.ts:2062`、`apps/job-worker/src/handlers/wecom.handlers.ts:202` 与 `apps/agent-worker/src/worker-app.ts:1049` 三端全量注入，R3-P1-5）**；⑤ `syncNurtureRoutines` 纳入 `WECOM_GROUP_HEALTH_PATROL` 供 `PUT /scrm/groups/health-patrol` 同步启停；⑥ `apps/job-worker/src/handlers/wecom.handlers.ts`（`WECOM_ENTITLEMENT_RECONCILE` 降级暂停）；⑦ `wecom-connection.service.ts`（`disconnectConnection` 与 `saveConnection` 换主体暂停）。
  - 952：新增 `WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN` 异常核验 + `apps/api/src/modules/job-control/recovery.routes.ts` 管理员三态裁决写回路由（`admin.jobs.manage`，强校验 `ATTACH_MSGID` 非空 `wecomMsgId`、先锁核案件-对象绑定 → 先调 `recoveryRepository.command(REQUEST_REVIEW)` 判幂等重放 → 仅新建事件时锁核 `dispatchStatus === 'UNKNOWN'` 再三态写回，R3-P1-6）。

#### 2.3.4 客户群同步归因、精准群发与 946 游标健康巡检（P1-3 / P1-5 / P1-6 / P2-4）

1. **`wecom-group.service.ts`**：
   - `executeGroupChatSync(ctx, { chatId })`（R2-P2-6 / R3-P1-2）：记录 `syncStartedAt`，锁 `(tenantId, chatId)` 拉取 `groupchat/get` 详情；成员同步采用**单 SQL 分批（每批 200 行）批量 `INSERT ... ON CONFLICT (tenant_id, group_id, member_user_id) DO UPDATE SET left_at = NULL, ...`**（显式处理退群重入清 `left_at`）+ **单 SQL 批量标记退群**（`activeIds.length > 0` 时带 `AND member_user_id != ALL($activeIds)`；**`activeIds.length === 0` 时走无排除条件分支将当前活跃成员全部标退，防止空数组 SQL 异常**，严守门禁 P2）；仅对本次 diff 新增且 `stateCode` 非空外部成员按有界并发（concurrency ≤ 5）**统一调用 `wecomIdentityService.resolveAndIngestContact(ctx, { ..., contactExternalUserId, isFriend: false })`**（收敛身份、维护活码线索数且由 L96 `identity.isFriend && ...` 保证不误唤醒 `WAIT_FRIEND` `TAG` 任务，严禁直调 `LeadIngestPort.ingestLead`）；同步完成后检查 `GET ls:{tid}:wecom:group-dirty:{chatId}` 是否 `> syncStartedAt`，若已更新且 `round < 3` 则重新入队闭环重扫，彻底消除事件吞没。
   - `upsertWelcomeTemplate` / `notifyWelcomeTemplate`（P2-4）：若携带 `assetId`，强制经 `resolveAssetsForWecomDispatch` 实时复核 `ACTIVE + PASS` 并通过 980 后再调 `group_welcome_template/add|edit(notify=1)`。
2. **`wecom-group-broadcast.service.ts`**：详见 §2.1.2 链路 3 与 [CODE_DESIGN.md §6](CODE_DESIGN.md)。
3. **三类批处理任务稳定游标翻页契约（P1-6 / 规则 07 / 门禁 P1 / R3-P1-7）**：
   - `WECOM_MEMBER_STATUS_RECONCILE`（每日 04:00）：按激活 `wecom_connections.id ASC` 游标翻页（`WHERE id > $cursor ORDER BY id ASC LIMIT 50`）遍历全量连接；仅当企微远端成员列表分页完整成功且非空时，与本地 `is_active = true` 成员取差集批量置 `is_active = false` 并于事务外逐一驱逐会话（P1-3）。
   - `WECOM_GROUP_RECEIPT_POLL`（每 10 分钟，**拆分为两路独立游标防 >72h 永久空轮询，R3-P1-7**）：
     - ① `PENDING` 滞留恢复游标（**不截断**）：`WHERE dispatch_status = 'PENDING' AND id > $cursor ORDER BY id ASC LIMIT 50`（命中 `idx_wecom_gb_dispatches_pending`），查 24h 暂存箱回补 `wecom_msgid` 转 `DISPATCHED`，或超 5m 无回执转 `UNKNOWN` 登 952；
     - ② `DISPATCHED` 回执轮询游标（**强限 72h 窗口**）：`WHERE dispatch_status = 'DISPATCHED' AND dispatched_at >= $since72h AND (dispatched_at, id) > ($cursorAt, $cursorId) ORDER BY dispatched_at ASC, id ASC LIMIT 50`（命中 `idx_wecom_gb_dispatches_dispatched_poll`），拉 `getGroupmsgTask`/`getGroupmsgSendResult` 更新单群回执并调 `finalizeGroupBroadcastStatusInTx`；超 72h 未确认批次不再轮询消耗企微配额，UI 明确展示「已超过企微 72 小时回执窗口，停止自动回采」。
   - `WECOM_GROUP_HEALTH_PATROL`（每日巡检，0 积分）：按租户内 `wecom_groups.id ASC` 游标翻页（`LIMIT 200`）评估全量群健康态，同时按 `owner_filter.userid_list` 每批 ≤ 100 调 `groupchat/statistic` 防 `81017`；经 `RedisKeys.wecomGroupPatrolBroadcastCooldown` 冷却去重后向 `proactive-routine.executor.ts` 返回 `broadcasts` 扇出三类管家播报（末槽换码预警、沉寂群破冰建议[设 `allowDraftChat: true`]、周一侧边栏助攻战报，R3-P1-1）。

#### 2.3.5 前端与 UI 架构（`packages/ui`、`apps/web-merchant`、`apps/web-admin`，P1-7）

- **`packages/ui` 新增原语与 A2UI 卡片（U4 / U5 / U7 / U8）**：
  - `packages/ui/src/ai/wecom-group-cards.tsx`（新增）与 `packages/ui/src/ai/wecom-nurture-cards.tsx:249-251`（修订，R3-P1-4）：新增 `WecomGroupCodeConfirmCard` 与 `WecomGroupBroadcastConfirmCard`（包裹 `<LiquidSurfaceFrame>` + `<LiquidActionButton>`，零直接网络请求 U8、零 `Drawer` U7；行内微调切态锁定外层栏，422 违禁词复用 `ComplianceHighlightedText`；海报居中 Modal 走 `wecom_group_code_poster`，配图放大走 `media_preview(source:'asset')`）；同步升级既有 `WecomFeedbackDigestCard` 为三分支（`KF_BLIND_SPOT → orange`「未答盲区」 / `SIDEBAR_QA_CANDIDATE → blue`「侧边栏推荐」 / `LOST_OBJECTION → gray`「流失抗拒」）。
  - `packages/ui/src/wecom/sidebar-primitives.tsx`（新增，P1-7）：沉淀企微侧边栏所需的语义视觉原语（`SidebarShellFrame`、`SidebarBriefBanner`、`SidebarActionDock`、`SidebarCapsuleRow`、`SidebarPreviewDeviceFrame`），在 `packages/ui/src/index.tsx`、`a2ui-business-cards.tsx` 与 `apps/web-admin/src/gallery/registry.ts`（+ 样板 section）完成 U5 登记，确保 `apps/web-merchant/src/pages/wecom-sidebar/*` 100% 仅写布局类（U4）。
- **企微侧边栏 H5 路由物理隔离与彻底分包（R2-P2-1 / 门禁 M1）**：
  - 修改 `apps/web-merchant/src/main.tsx`：顶层按 `window.location.pathname` 分流，且**对 PC 端 `MerchantAppRoot`（包裹 `MerchantSessionProvider` + `ContextBoundary` + `App`）与侧边栏 `SidebarPublicRoot` 均采用 `React.lazy(() => import(...))`**——命中 `/wecom-sidebar`（含 `/wecom-sidebar/reminder`）或 `/p/wecom-media/` 时彻底不下载也不执行 PC 会话壳代码，杜绝 401 误跳 `/login`；严守门禁 **M1**（侧边栏使用轻量 `fetch` 客户端 `wecom-sidebar.api.ts`，不自行 `new QueryClient`，不读写 `ls.merchant.*` Storage 键，降级 Token 存 `sessionStorage` 独立键 `ls.wecom_sidebar.fallback_token`）。
  - 修改 `apps/web-merchant/src/App.tsx`：将重量级 PC 页面拆分为路由级 `React.lazy`，消除静态全量打包耦合。
  - 单聊视图预约时间复用 `@lingshu/ui` `DatePicker` + `TimePicker` 组合；违禁词高亮复用 `ComplianceHighlightedText`（直接消费 `ComplianceAnnotationItem[]`，R2-P1-7）；群高意向弹窗零调用 `sendChatMessage`（单测强断言）。
- **商家端 PC `/scrm` 5 Tab（`apps/web-merchant/src/pages/scrm/`）**：
  - `ScrmPage.tsx` 扩至 5 Tab（`hosting` / `codes` / `groups` / `nurture` / `settings`），并**独立下发 `isTenantOwner = user?.role === 'tenant_owner'`** 给 `ScrmSettingsTab` 独占管控域名、校验文件与全员开关（不复用含单店店长的 `canManageTenantConfig`）；**`ScrmTrialSandbox.tsx`（R3-P2-1）**新增「体验企微侧边栏（340px 预览）」按钮唤起 `ScrmSidebarPreviewModal`（`mode="mock"`），闭环 `TRIAL` 体验版 FR-12 / US-10 体验路径。
  - `ScrmChannelCodesTab.tsx` 按「普通活码 / 客户群活码」双配额条分别展示，群活码支持原码续命替换 Modal 与可选专属暗号（对接 931）；
  - **`ScrmFeedbackPanel.tsx`（R2-P1-7 / R3-P1-4）**：将原二元三目表达式升级为与 `WecomFeedbackDigestCard` 完全一致的三分支（`KF_BLIND_SPOT` → `orange`「高频未答盲区」 / `SIDEBAR_QA_CANDIDATE` → **`blue`**「侧边栏推荐」+ 展示 `submittedByName` 推荐人姓名 + `PRO→LITE` 只读提示 / **`LOST_OBJECTION`** → `gray`「流失抗拒点」），彻底消除 `tone="brand"` 与 `'LOST_REASON'` 类型错误及侧边栏候选误标缺陷；
  - `ScrmGroupsTab.tsx`、`ScrmSettingsTab.tsx`（含 340px `ScrmSidebarPreviewModal` 复用侧边栏受控组件 `mode="mock"` 与两步 `dryRun` 部门分店冲突 Modal，成员分店与绑定统一调用唯一加固路由 `PATCH /scrm/members/:id/bind`）、`ScrmNurtureTab.tsx`（门店隔离反哺池 + 助攻指标条 + `ENTERPRISE` 跨门店汇总）与 `WorkbenchPage.tsx`（补充 `wecom_group_code_poster` 居中海报 Modal 分支）同步落地。

---

### 2.4 供评审的代码设计（for review check）

全部 10 张新增表 Schema + `0062` FORCE RLS 与唯一索引、双轨鉴权与事务外驱逐守卫、未分店协作者素材防越权与 `searchSidebarAssets` 三态检索、未分店协作者入池局部上下文、门店隔离 10m 缓存与「先扣次后扣分」零资损链路、1A(30天)+2A 媒体转传、防绕过 SSRF 体检、944 幂等/ROI/防乱序撤回、928 锁内零误唤醒、客户群 dirty 闭环批量 upsert、`chat_id_list` 精准群发与 72h 截断轮询 + 952 绑案幂等裁决、946 三端装配与 `fanoutBroadcastInTx` 播报、以及 `agent-hitl.service.ts` L841/935 `validatedEditedArgs` 锁定骨架均已完整展开至同目录代码设计附录：

- **[CODE_DESIGN.md](CODE_DESIGN.md)**（v4，按模块 1~7 组织，覆盖全部 R3-P0-1~R3-P0-2、R3-P1-1~R3-P1-7 与 R3-P2-1~R3-P2-5 定点修正代码示意，零 TODO 隐藏核心分支，尚未写入生产源码）。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R-01：侧边栏受限会话越权、CSRF、退款/冻结穿透、未分店协作者跨店素材越权/入池 403 死锁或离职后旧 Token 仍存活** | 离职销售/体验版/退款 `INACTIVE` 继续看简报、未分店协作者跨店发他店素材/名片或点击 1 秒入池 100% 403 死锁 | ① `/api/v1/wecom-sidebar/*` 物理隔离 + `ls_wcsid`(`resolveCookieSecure(env)`) + Cookie 写路由 **AND** CSRF（`POST /js-sdk/sign` 设 `isWriteAction: false` 保留 CSRF 放行只读欠费态）；② `verifySidebarSessionLive` 拦 `!tenant\|\|INACTIVE/TRIAL/ARCHIVED/isFrozen`、`!sub\|\|INACTIVE/TRIAL/ARCHIVED`、`platform_admin`，`tenantReadOnly` 覆盖 `tenant/sub FROZEN_READONLY`，事务外驱逐；③ 升级 `resolveAssetsForWecomDispatch`（拦截未分店跨店素材）+ `searchSidebarAssets` 三态检索 + `POST /media/prepare` 非老板锁 `resolvedStoreId`；④ `ensureLeadArchivedForExternalContact` 仅对 `leadIngestPort.ingestLead` 传已校验局部 `{ ...sidebarCtx, storeId: targetStoreId }`，且 `LeadSidebarPort` 不调 `assertLeadStoreAccess`；⑤ 收口唯一 `/bind`（保留 `allowRealBinding` 与老板目标引用校验）+ `update_user` 条件离职熔断 | 真机 PG 16 + Redis 7 集成测试（AC-01 / AC-02 / AC-03） |
| **R-02：企微移动端 WebView 禁用第三方 Cookie 或 PC 端 401 误跳 `/login`** | 侧边栏反复 401 重定向、首屏包过大或白屏 | ① `main.tsx` 双 `React.lazy` 顶层路径分流彻底隔离 `MerchantAppRoot` 与 `SidebarPublicRoot`；② 主路径同源第一方 Cookie + `fallbackToken` 存 `sessionStorage` 经 `x-wecom-sidebar-token` 兜底 | 集成测试 + 真机验收（AC-15） |
| **R-03：新好友被 928 全量误杀、多销售共客覆写或老板/未分店员工缓存串味** | 928 唤醒 0 触达、共客误 403、未分店员工读到老板视角他店专属报价或已拉黑素材 | ① 升级 `wecom-welcome`/`wecom-identity`/`upsertByUnionidOrExternalId`/`upsertSyncedContactsBatch` 全链路透传 `is_friend` 与 `follow_wecom_userids_json` 并集 + 删好友移出；② 禁用 `wecom-wakeup.service.ts` 缺行 fallback；③ 胶囊缓存 `storeScopeKey` 严分 `ALL_STORES` / `{storeId}` / `GLOBAL` 且命中前复核素材仍 `ACTIVE+PASS` | 真机 PG 16 + Redis 7 跨 930/928 回归测试（AC-02 / AC-03） |
| **R-04：`LITE` 20 次/月并发先扣分后扣次失败资损、commit 失败烧次/误发 PLG 或踩门禁 L1/E1** | 扣积分无结果、commit 失败烧次与误发 PLG、配额击穿或阻断约束门禁 | ① 预检对齐 2 点；LLM+980 通过后**先 PG 条件原子扣次** → 再 `settleAggregatedCommit` → **commit 成功后**才落 PLG 标记与站内/企微播报；② `catch` 中 `releaseHold` 返回 `RELEASED` 时补偿 `GREATEST(0, used_count - 1)`；③ 删私有 Redis 并发槽（避 L1）且全部 `meterKey` 声明 `freeOnFailure: true`（守 E1） | 真机 PG 16 + Redis 7 并发与账本测试 + `pnpm check:constraints`（AC-04 / AC-12） |
| **R-05：932 外发素材封面裂图、`/meta` 越权读视频/无限续期、冻结租户仍可外链下载或拉黑未失效** | 微信卡片裂图/拒收相对路径、封面 Token 越权读原视频、第 29 天调 `/meta` 无限续期或合规整改失效 | ① `@lingshu/core-domains/assets` 只读端口绕开 `fileQueryPort` 联查 `tenants(非归档/非冻结)` + `media_assets(ACTIVE+PASS)` + `storage_files(CONFIRMED & deleted_at IS NULL)`，视频 `cover` 联查 `cover_file_id` 空则回落默认封面静图；② `/meta` 仅允 `kind='preview'` 且子 URL 严格继承原 `exp`；③ 绝对 `https://` 基址优先 `https://${conn.sidebarDomain}` 兜底 `WECOM_PUBLIC_MEDIA_BASE_URL`；④ `downloadAssetBuffer` 扩 3 参按 `mimeType` 推后缀 + IP 频控 | 真机 PG + COS/Mock 集成测试（AC-05） |
| **R-06：客户群刚受理误变 `COMPLETED`、>72h 永久空轮询、并发同日双发、952 错案/重放冲突、946 巡检 0 播报或漏装配 500、总管家 24h 过期孤儿单** | 0 确认即标完结、永久空扫打满企微配额、击穿日 1 上限、952 错改正常单或重放 409、AC-10 管家播报 0 落库、总管家触发巡检 500、24h 过期残留草稿 | ① 主单增 `SENT` 态 + `WECOM_GROUP_RECEIPT_POLL` 拆两路游标（`PENDING` 不截断、`DISPATCHED` 限 `dispatched_at >= now - 72h`）；② `uq_wecom_gb_targets_daily_cap` 覆盖 `('QUEUED','DELIVERED','REJECTED_DAILY_LIMIT')`；③ 952 裁决强校验 `ATTACH_MSGID` 非空、先锁核 `recovery_cases(id, kind, objectId)` → 先调 `recoveryRepository.command(REQUEST_REVIEW)` 判幂等重放 → 仅新建事件时锁核 `dispatchStatus==='UNKNOWN'` 再三态写回；④ `createWecomNurtureRoutineTrigger` `groupHealthService` 改为必填并在 `app.ts` / `wecom.handlers.ts` / `agent-worker/worker-app.ts` 三端全量注入，且 `proactive-routine.executor.ts:512-520` 同事务调用 `fanoutBroadcastInTx` 真落库三类播报；⑤ 群 diff 走 `wecomIdentityService.resolveAndIngestContact(isFriend:false)` 且 L96 收紧为 `identity.isFriend && ...`；⑥ `agent-hitl.service.ts:754` 融合改稿与 `agent-wait-deadline-sweep.handler.ts:116` 取消群发 | 真机 PG 16 + Redis 7 并发/故障注入测试（AC-09 / AC-10 / AC-13） |
| **R-07：`WW_verify_*.txt` 跨租户覆盖、换主体/解绑残留 200 或体检 SSRF 四重绕过** | 越权篡改他租户文件、换 `corpId` 409 自锁、DNS Rebinding/3xx 探测云元数据或 OOM | ① `UNIQUE(file_name)` + `UNIQUE(tenant_id, connection_id)` + `disconnectConnection` 与 `saveConnection` 换主体同事务清理 + 根路由 `INNER JOIN wecom_connections(ACTIVE)`；② RFC 1123 + 全量 A/AAAA 保留段过滤（含 `::/128`、`64:ff9b::/96`、`2001:db8::/32`、`192.0.0.0/24`、`198.18.0.0/15`、`240.0.0.0/4`）+ DNS 2s 超时 + 绑 IP 直连 `agent: false` + 禁 3xx + 4KB 截断 + 10s 频控 | 安全边界单测与集成测试（AC-11） |
| **R-08：0062 10 表 FORCE RLS 阻塞 `PlatformTx`、200~500 人群回调吞事件或空数组退群报错** | 非 superuser 下 `PlatformTx` 读 10 表返回 0 行、漏归因、慢查询超时或空数组退群 SQL 异常 | ① 0062 10 表 FORCE RLS 复用 `0061` 模板含 `app.is_platform_admin` 放行并注册进 `packages/db/src/client.ts`；② `group-dirty:{chatId}` 闭环重扫 + 单 SQL 批量 upsert + `activeIds.length===0` 独立退群分支；③ 3 类批处理全部 `(id ASC)` 游标翻页（配 `(id)` 部分索引） | `TEST_RLS_DATABASE_URL` 非 superuser 集成测试 + 200 人群压力测试（NFR-01 / AC-07 / AC-10） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **数据库迁移 `0062`** | 完全向后兼容（仅增 10 张新表、6 张既有表增可空/带默认值列与历史 `is_friend` 数据回填） | 无破坏性删列或改名；既有 `follow_wecom_userid` 继续同步维护 | 先执行 `0062` 迁移，再滚动发布 `job-worker` / `agent-worker` / `api` / `web-merchant` / `web-admin` |
| **930/928/944/946 既有链路** | 完全兼容（`wecomChannelEntryRepository.countEnabled` 默认 `scope = 'STANDARD'`；`wecom-feedback` 多店非老板补门店过滤修复存量串店） | `wecom-wakeup.service.ts` 取消缺行 fallback 需确保 `0062` 历史回填与 930/928 写入改造同批上线 | 同步全仓发版并在 T-09 执行 930/928/944/946 真机回归复跑 |
| **网关反代与商家自有域名 CNAME** | 新增配置项，不影响未配置侧边栏的商家使用客户群活码/欢迎语/群发 | 未配侧边栏域名时 `/scrm` 顶部横幅显式告知客户群能力立即可用 | 运维开放 CNAME 入口与 `/WW_verify_*.txt`、`/api/v1/public/wecom-media/*` 反代规则 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T-01：Shared 契约、Branded ID、RedisKeys、错误码与 Billing 四档权益及 3 个新计费项** | `shared`, `billing` (D-01, D-03, D-06, D-07) | 修改：`packages/shared/src/{wecom.ts,wecom-api.ts,wecom-nurture.ts,lead.ts,proactive-routine.ts,jobs.ts,tenant.ts,ids.ts,errors.ts,a2ui-catalog.ts,a2ui-actions.ts,index.ts}`、`packages/billing/src/domain/{plans.ts,catalog-seed-data.ts}`<br/>新增：`packages/shared/src/wecom-sidebar.ts` | 无 | 含 `WECOM_ACTION_JOB_KINDS += 'FOLLOWUP_REMINDER'`、`WECOM_DIRECT`、946 枚举标签、两张卡入 `HITL_CONVERGEABLE_CARD_COMPONENTS`、`wecom_group_code_poster`、`ComplianceAnnotationItem[]` 对齐、10 Branded ID、14 RedisKeys（含 `wecomPublicMediaRateLimit` 与 `wecomGroupPatrolBroadcastCooldown`）、3 个 `freeOnFailure: true` 计费项；单测全绿 |
| **T-02：DB Schema（10 新表 + 6 改表）、`client.ts` 运行时守卫注册、迁移 `0062` 与仓储层实现** | `db` (D-02, D-03, D-05, D-06) | 新增：`packages/db/src/schema/wecom-sidebar-groups.ts`、`packages/db/migrations/0062_wecom_sidebar_and_groups.sql`、`packages/db/src/repositories/{wecom-sidebar.repository.ts,wecom-group.repository.ts}`<br/>修改：`packages/db/src/schema/{wecom.ts,wecom-nurture.ts,lead.ts}`、`packages/db/src/client.ts`（将 `wecom-sidebar-groups.ts` 纳入 `schema` 与 `TENANT_TABLE_REGISTRY`，R2-P0-1）、`packages/db/src/repositories/{wecom-connection.repository.ts,wecom-channel-entry.repository.ts,wecom-identity.repository.ts,wecom-nurture-sync.repository.ts,store.repository.ts,assets/distribution.ts}`（含 `findPublicMediaAssetWithStorage` 与 `searchSidebarAssetsRows`）、`packages/db/src/index.ts` | T-01 | 零物理外键、全中文 `COMMENT`、10 表 FORCE RLS 含 `app.is_platform_admin` 放行、`client.ts` 运行时租户守卫生效、`uq_wecom_gb_targets_daily_cap` 覆盖拒收态、`idx_wecom_gb_dispatches_pending (id)` 与 `idx_wecom_gb_dispatches_dispatched_poll (dispatched_at, id)`（R3-P1-7）、`pnpm check:constraints` T1–T4 全绿 |
| **T-03：944 `LeadSidebarPort`、930/928/932/934/931/946 七处/952 跨领域契约升级** | `lead`, `wecom`, `geo`, `assets`, `agent-ops`, `compliance` (D-02, D-04, D-05, D-06) | 新增：`packages/core-domains/src/lead/lead-sidebar.port.ts`<br/>修改：`packages/core-domains/src/lead/{lead-sla-sweep.service.ts,lead-nurture-query.port.ts,index.ts}`、`packages/core-domains/src/wecom/services/{wecom-welcome.service.ts,wecom-identity.service.ts,wecom-wakeup.service.ts,wecom-feedback.service.ts,wecom-channel-entry.service.ts,wecom-connection.service.ts,wecom-compliance.helper.ts}`、`packages/core-domains/src/wecom/adapters/wecom-model-nurture.adapter.ts`（`groupHealthService` 改为必填 + 显式路由 `WECOM_GROUP_HEALTH_PATROL` 与 `WECOM_FEEDBACK_CLUSTER`，R3-P1-5）、`packages/core-domains/src/wecom/nurture-ports.ts`、`packages/core-domains/src/geo/services/geo-anchor.service.ts`、`packages/core-domains/src/assets/distribution.ts`（升级 `resolveAssetsForWecomDispatch` 防未分店越权 + 新增 `searchSidebarAssets` + 新增 `resolveAssetForPublicWecomProxy`，R3-P0-1）、`packages/core-domains/src/agent-ops/{proactive-routine.executor.ts,proactive-routine.service.ts}`（扩展 `WecomNurtureRoutineTrigger` `broadcasts?` 并在 L512-520 同事务调 `fanoutBroadcastInTx`，R3-P1-1）、952 恢复核验分支 | T-02 | 覆盖 R3-P0-1/2、R3-P1-1/2/3/5、R3-P2-3：`resolveAssetsForWecomDispatch` 拦未分店跨店素材、`searchSidebarAssets` 免 `verifyActor` 支持三态与 `IMAGE+VIDEO`、`wecom-identity.service.ts:96` 收紧 `identity.isFriend && ...`、`WecomComplianceGuardPort.hits` 兼容 `ComplianceHit` + `toComplianceAnnotations` 纯函数、`bindMember` 保留 `allowRealBinding` 与老板目标引用校验、`proactive-routine.executor.ts` 真落库播报 |
| **T-04：`WecomGatewayPort` 13 个官方 API、`WecomModelPort` 4 个新方法与侧边栏认证/体检/副驾驶/1A 公开代理服务** | `core-domains/wecom` (D-01, D-03, D-04, D-05) | 新增：`packages/core-domains/src/wecom/services/{wecom-sidebar-auth.service.ts,wecom-sidebar-copilot.service.ts,wecom-public-media.service.ts}`<br/>修改：`packages/core-domains/src/wecom/{ports.ts,index.ts}`（`downloadAssetBuffer` 扩 3 参 + `WecomAssetSearchPort` 增 `searchSidebarAssets`）、`packages/core-domains/src/wecom/adapters/{wecom-prod.gateway.ts,wecom-mock.gateway.ts,wecom-model-nurture.adapter.ts}` | T-02, T-03 | 真机 PG + Redis 集成测试覆盖 AC-01~AC-05、AC-11~AC-12（含未分店协作者素材 403 与入池不撞 `assertLeadStoreAccess` 403、`FROZEN_READONLY` 放行 `/js-sdk/sign`、三态缓存隔离、2 点预检 + commit 失败释冻补偿减次 + 提交后 PLG、1A 视频封面/禁续期/绝对基址、SSRF 防护） |
| **T-05：客户群 dirty 闭环批量同步、欢迎语素材复核、精准群发（`SENT` 态 + 72h 截断 + 唯一日 1 锁 + 952 绑案幂等）与游标健康巡检** | `core-domains/wecom` (D-06) | 新增：`packages/core-domains/src/wecom/services/{wecom-group.service.ts,wecom-group-broadcast.service.ts,wecom-group-health.service.ts}`<br/>修改：`packages/core-domains/src/wecom/index.ts` | T-04 | 真机 PG + Redis 集成测试覆盖 AC-08（群 diff 调 `wecomIdentityService.resolveAndIngestContact(isFriend:false)` 不误唤醒 `TAG`）、AC-09（`DISPATCHED` 落 `SENT` + 72h 截断轮询 + `uq_wecom_gb_targets_daily_cap` 含拒收态 + 952 绑案与幂等重放）、AC-10（0 积分巡检返回冷却去重 `broadcasts` 真落库 `proactive_broadcasts`）、批量 upsert 200 人群与空数组退群边界 |
| **T-06：`apps/api` 侧边栏/公开素材代理/校验文件/`/scrm`/952 裁决/Webhook/HITL 融合改稿与 `apps/job-worker`** | `api`, `job-worker` (D-01, D-04, D-05, D-07) | 新增：`apps/api/src/modules/wecom/{wecom-sidebar.routes.ts,wecom-sidebar-auth.guard.ts,wecom-groups.routes.ts,wecom-verify-file.routes.ts,wecom-public-media.routes.ts}`<br/>修改：`apps/api/src/config/env.ts`（`WECOM_PUBLIC_MEDIA_BASE_URL` 生产 `superRefine` 非 localhost `https://` 校验，R3-P2-4）、`apps/api/src/app.ts`（`downloadAssetBuffer` 3 参、`searchSidebarAssets`、`wecomModelPort` 真实适配器、注入 `groupHealthService` 至 `createWecomNurtureRoutineTrigger`）、`apps/api/src/modules/wecom/{index.ts,wecom.routes.ts,wecom-webhook.routes.ts,wecom-hitl-sync.adapter.ts}`、`apps/api/src/modules/agent/agent-hitl.service.ts`（L754 前融合改稿、L841/935 `validatedEditedArgs`、L204/712/862 取消群发）、`apps/api/src/modules/job-control/recovery.routes.ts`（`POST /jobs/recovery/wecom-group-broadcast`，强校验 `ATTACH_MSGID` 非空、案件-对象绑定与 `command` 前置幂等重放，R3-P1-6）、`apps/job-worker/src/handlers/{wecom.handlers.ts,lead-sla-sweep.handler.ts,agent-wait-deadline-sweep.handler.ts}`（注入 `groupHealthService`、`WECOM_GROUP_RECEIPT_POLL` 两路游标 72h 截断、`WECOM_ACTION_JOB_SWEEP` 扫 `FOLLOWUP_REMINDER`、L116 取消过期群发草稿）、`apps/job-worker/src/worker-app.ts` | T-04, T-05 | 完整 HTTP + Worker 真机 PG（含非 superuser `TEST_RLS_DATABASE_URL`）+ Redis 集成测试覆盖 AC-01~AC-12、AND CSRF、`POST /js-sdk/sign` 只读放行、`resolveCookieSecure`、`/auth/authorize` 锁 DB 域名与 952 绑案幂等裁决 |
| **T-07：总管家 `sys_wecom`（L1 起草 + 2 个 L2 工具 + 复用 `listInsights` 截断与 `TRIAL` 降级）、`agent-worker` 补齐 `hits` 与 `groupHealthService`、`packages/ui` 卡片与原语** | `agent-worker`, `agent-runtime`, `ui`, `web-admin` (D-06, D-07, D-08) | 新增：`apps/agent-worker/src/system-packs/sys-wecom-groups.tools.ts`、`packages/ui/src/ai/wecom-group-cards.tsx`、`packages/ui/src/wecom/sidebar-primitives.tsx`<br/>修改：`apps/agent-worker/src/system-packs/{sys-wecom.pack.ts,sys-wecom-nurture.tools.ts}`（`sys_wecom_feedback_summary` 复用 `listInsights` + `.slice(0, 10)` + `TRIAL` 403 降级，R3-P1-4）、`apps/agent-worker/src/worker-app.ts`（L985 保留 `hits: f.hits` R3-P1-3、**L1049 构造并注入 `wecomGroupHealthService` 至 `createWecomNurtureRoutineTrigger` R3-P1-5**、`onApprovalCreatedInTx` 回填 `approval_id` 与取消群发）、`packages/agent-runtime/src/core/system-pack-governance.ts`、`packages/agent-runtime/src/adapters/db-hitl-gate.ts`（`STORE_TARGETED_HITL_TOOLS` + `HitlCustomCardResult`）、`packages/ui/src/ai/{a2ui-business-cards.tsx,wecom-nurture-cards.tsx}`（`WecomFeedbackDigestCard` L249-251 三分支：`KF_BLIND_SPOT → orange` / `SIDEBAR_QA_CANDIDATE → blue` / `LOST_OBJECTION → gray`，R3-P1-4）、`packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts` 及画廊样板 | T-05, T-06 | 覆盖 AC-13（两步起草 + `APPROVED_WITH_EDITS` 融合唯一 980 复检 + 刷新不复活 + `agent-worker` 触发 `WECOM_GROUP_HEALTH_PATROL` 不抛 500 + `WecomFeedbackDigestCard` 三分支）；U4/U5/U7/U8 全绿 |
| **T-08：企微侧边栏 H5（双 `React.lazy` 顶层分流 + 单/群聊 + 提醒页 + 媒体预览页）与 PC `/scrm` 5 Tab（含 `TRIAL` 沙盒预览）前端实现** | `web-merchant` (D-08) | 新增：`apps/web-merchant/src/pages/wecom-sidebar/{SidebarPublicRoot.tsx,WecomSidebarPage.tsx,WecomSidebarReminderPage.tsx,WecomPublicMediaPreviewPage.tsx,SingleChatCopilotView.tsx,GroupChatCopilotView.tsx,SidebarAssetPanel.tsx,SidebarProgressBar.tsx,wecom-sidebar.api.ts,wecom-jssdk.ts}`、`apps/web-merchant/src/pages/scrm/{ScrmGroupsTab.tsx,ScrmGroupBroadcastModal.tsx,ScrmGroupReceiptModal.tsx,ScrmGroupReplaceModal.tsx,ScrmGroupHighIntentModal.tsx,ScrmGroupWelcomeModal.tsx,ScrmSidebarConfigPanel.tsx,ScrmDepartmentAssignModal.tsx,ScrmSidebarPreviewModal.tsx,scrm-groups.api.ts}`<br/>修改：`apps/web-merchant/src/{main.tsx,App.tsx}`、`apps/web-merchant/vite.config.ts`、`apps/web-merchant/src/pages/scrm/{ScrmPage.tsx,ScrmTrialSandbox.tsx,ScrmChannelCodesTab.tsx,ScrmSettingsTab.tsx,ScrmNurtureTab.tsx,ScrmFeedbackPanel.tsx}`（`ScrmTrialSandbox.tsx` 补 340px 侧边栏预览按钮 R3-P2-1；`ScrmFeedbackPanel.tsx` 统一 `blue`「侧边栏推荐」与 `LOST_OBJECTION` 三分支 R3-P1-4）、`apps/web-merchant/src/pages/WorkbenchPage.tsx` | T-06, T-07 | 前端组件单测（含群高意向零调用 `sendChatMessage` 强断言、340px 居中预览含 `TRIAL` 沙盒入口、`DatePicker+TimePicker`、`ComplianceHighlightedText`、`ScrmFeedbackPanel` 三分支、`isTenantOwner` 独占、M1 合规） |
| **T-09：全仓约束门禁、`web-design-guidelines` 离线逐行审计、跨模块真机回归与零残留清理验证** | 全仓治理 | 执行 `pnpm check:constraints`（含 T1–T4/U1–U8/L1/E1/M1/P1/P2/C3）、受影响包 `typecheck`、按 `.agents/skills/web-design-guidelines/references/command.md` 对所有新增/改动前端文件执行离线逐行审计清零 P0/P1；执行 927 全套（含 `TEST_RLS_DATABASE_URL` 非 superuser 实测）+ **930/928/944/946 跨模块真机 PG 16 + Redis 7 回归测试**；在 `afterAll`/`finally` 严格按测试前缀清理全部 **10 张新增表** + 6 张改动表 + 共享关联表测试行（含 `wecom_domain_verifications`、`wecom_action_jobs`、`recovery_cases`、`hitl_approvals`、`proactive_broadcasts`）+ **14 类新增 Redis 键与复用键**（含 `ls:sys:wecom:sidebar-oauth-state:*`、`ls:sys:wecom:public-media-rl:*`、`wecomGroupPatrolBroadcastCooldown`、`externalOperationReceipt`、`wecomNudgeCooldown` 与分布式锁键）；归档 AC-15 真机步骤至 `TEST_PLAN.md` | T-08 | AC-14 零违规清零，927 与 930/928/944/946 真机集成测试（含非 superuser RLS）零残留全绿 |

---

## 业务测试缺口提示（供编排者在复评通过后安排 `my-create-test-plan`）

- 本次新增独立企微侧边栏 OAuth2 免登域（防 CSRF / SSRF / 租户冻结）、双轨身份与事务外离职驱逐、门店隔离 10 分钟胶囊缓存、`LITE` 20 次/月先扣次后扣分并发零资损与双轨 PLG 触达、30 天 HMAC 公开素材代理实时拉黑失效、944 幂等与 5 分钟防乱序撤回、928 审批锁内二次剔除 `WON` 与 930/928 `is_friend` 回归、客户群活码原码续命、日 1 唯一索引并发撞锁、952 三态裁决与真实外网企微真机验收（AC-15），建议在复评通过后由编排者安排 `my-create-test-plan` 生成完整 `TEST_PLAN.md`。
