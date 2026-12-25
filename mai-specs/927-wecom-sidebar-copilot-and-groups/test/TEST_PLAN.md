# 业务测试计划：927 企微聊天侧边栏 AI 销冠副驾驶与客户群轻运营闭环

> Profile：`standard` | 风险分级：`L4` | 模板：[TEST_PLAN.tmpl.md](../../_templates/TEST_PLAN.tmpl.md) | 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-15） | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（v4） | 方案评审：[design_review.md](../review/design_review.md)（第 4 轮有条件通过，0 P0 / 8 P1） | 计划状态：规划完成（尚未进入编码与验收执行）

[返回需求简报](../BRIEF.md)

## 范围与依据

- **需求与验收真源**：[PRD.md](../spec/PRD.md) 的 `FR-01` ~ `FR-14`、6 项跨模块契约变更（`930-CH-01`、`928-CH-01`、`928-CH-02`、`944-CH-01`、`946-CH-01`、`934-CH-01`）、`BR-01` ~ `BR-12`、`NFR-01` ~ `NFR-05` 及全部 15 条验收标准（`AC-01` ~ `AC-15`）。
- **设计评审防复发依据**：[design_review.md](../review/design_review.md) 第 4 轮复评确认必须落地并强断言的全部 **8 项 P1 条件（`R4-P1-1` ~ `R4-P1-8`）**，以及第 1~3 轮已收敛的 L4 安全/隔离/计费/恢复不变量（`INV-01` ~ `INV-08`）。
- **本次待验业务范围**：
  1. 企微聊天侧边栏 H5（`/wecom-sidebar` 单聊/群聊双视角、`/wecom-sidebar/reminder` 到期落地页、`/p/wecom-media/:signedToken` 降级素材预览页）的双轨免登、受限会话隔离、实时离职熔断、三层门店作用域、紧凑/冷启动简报、未入池老好友幂等归档、互斥双模式合规帮回与改写、媒体/品牌名片转传、1-Click 推进与持久化 5 分钟撤回、群聊高意向防社死安全私聊与知识候选沉淀。
  2. 合规客户群轻运营闭环：客户群活码分域配额与原码续命替换、`change_external_chat` 回调成员 diff 归因与未加微隔离、入群欢迎语素材库同步、按群主 `chat_id_list` 精准群发（含日 1 唯一锁、微调二次过 980、72h 截断回执轮询与 952 三态裁决）、946 0 积分社群健康巡检与三类播报落库。
  3. 商家端 PC `/scrm` 5 Tab（含自有子域名 CNAME + `WW_verify_*.txt` 安全托管与 SSRF 体检、部门批量分店冲突处理、成员分店配对、居中 340px 含 `TRIAL` 沙盒预览 Modal、反哺池统一展示与跨门店排行）、总管家 `sys_wecom` 两张 L2 A2UI 确认卡、四档商业化权益与 `PRO → LITE` 降级保底。
  4. 全仓约束门禁、去研发化文案、离线可访问性审计，以及发版前真实外网企业微信真机人工验收（`AC-15`）。
- **本次规划说明**：Feature 927 当前处于 `Phase: draft`（编码前规划阶段），本计划仅完成测试方案与待验用例设计，不启动服务、不执行测试，省略「执行结果」章节。

## 已有测试覆盖

> Feature 927 自身尚未进入编码阶段，仓库内**暂无 927 专属测试代码**。下表核查与 927 复用/联动域（930/928/944/946/952/932/934/976/980/计费/UI）相关的现有测试基线，以及 T-01 ~ T-09 实施阶段必须补齐的开发测试项。

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| 930 企微连接、Webhook 验签解密、身份与活码 | [wecom-webhook.pg.integration.test.ts](../../../apps/api/src/modules/wecom/wecom-webhook.pg.integration.test.ts)、[wecom-t5.pg.integration.test.ts](../../../packages/core-domains/src/wecom/services/wecom-t5.pg.integration.test.ts)、[wecom-t6.pg-redis.integration.test.ts](../../../packages/core-domains/src/wecom/services/wecom-t6.pg-redis.integration.test.ts)、[wecom.repo.pg.integration.test.ts](../../../packages/db/src/repositories/wecom.repo.pg.integration.test.ts)、[wecom.test.ts](../../../packages/shared/src/wecom.test.ts) | 已有基线覆盖 930 连接绑定、`CONTACT_WAY`/`KF_LINK` 活码、Webhook XML 加解密与基础身份入池；**尚未包含 927 代码变更，无当前版本针对 927 的通过结果**。 | 实施需补：多跟进人并集与 `is_friend` 全链路写/删回归、`change_contact` 离职熔断、`change_external_chat` 回调防抖与 dirty 闭环、3 处旧 `contactExternalUserId` 判定收紧（`R4-P1-3`）、`GROUP_JOIN_WAY` 分域计数与原码续命替换、`PATCH /scrm/members/:id/bind` 防提权。 |
| 928 沉默唤醒、合规反哺池与总管家养熟工具 | [wecom-nurture.pg-redis.integration.test.ts](../../../packages/core-domains/src/wecom/services/wecom-nurture.pg-redis.integration.test.ts)、[wecom-resilience-and-billing.pg-redis.integration.test.ts](../../../packages/core-domains/src/wecom/services/wecom-resilience-and-billing.pg-redis.integration.test.ts)、[sys-wecom-nurture.tools.test.ts](../../../apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.test.ts) | 已有基线覆盖 928 沉默唤醒、朋友圈群发、928 零透支预检与 `KF_BLIND_SPOT`/`LOST_OBJECTION` 反哺；**无 927 新增契约通过结果**。 | 实施需补：`decideCampaign` 审批锁内二次剔除 `WON`/`LOST`/`INVALID` 且强制校验 `isFriend`（排除仅入群未加微）、`listFeedbackInsights` 多店过滤 + 超 7 天未审不隐藏 + `LITE` `hitCount=1` 两路并集（`R4-P1-8`）、`sys_wecom_feedback_summary` `.slice(0, 10)` 与 `TRIAL` 降级。 |
| 944 线索池、推进活动与防漏单巡检 | [lead.pg-redis.integration.test.ts](../../../packages/core-domains/src/lead/lead.pg-redis.integration.test.ts)、[lead-domain.test.ts](../../../packages/core-domains/src/lead/domain/lead-domain.test.ts)、[lead-center.http.test.ts](../../../apps/api/test/lead-center.http.test.ts)、[lead.test.ts](../../../packages/shared/src/lead.test.ts) | 已有基线覆盖 PC 端线索建档、状态推进与站内防漏单扫盘；**无 927 侧边栏受控推进与企微到期提醒通过结果**。 | 实施需补：`LeadSidebarPort` 幂等防重累加（`lead_activities.idempotency_key`）、`WECOM_MEMBER` 不污染 `assigneeUserId`、持久化 5 分钟撤回与追加成交冲销、群高意向单次 SQL 查询、`LeadSlaSweepService` Outbox 回调与 `FOLLOWUP_REMINDER` 租约过期恢复（`R4-P1-4`）。 |
| 946 例行巡检与播报扇出 | [proactive-routine.pg-redis.integration.test.ts](../../../packages/core-domains/src/agent-ops/proactive-routine.pg-redis.integration.test.ts)、[proactive-schedule.domain.test.ts](../../../packages/core-domains/src/agent-ops/proactive-schedule.domain.test.ts)、[proactive-cards.test.tsx](../../../packages/ui/src/ai/proactive-cards.test.tsx) | 已有基线覆盖常规巡检调度、冷却去重与播报卡片渲染；**无 927 社群健康 0 积分巡检与三类播报通过结果**。 | 实施需补：`WECOM_GROUP_HEALTH_PATROL` 豁免 50 分门槛、`fanoutBroadcastInTx` 真落库三类播报、三端注入 `groupHealthService` 防 500、解绑/降级自动暂停与 `proactive-routine-labels.ts` 标签覆盖（`R4-P1-7`）。 |
| 952 异常恢复与 BullMQ 任务注册 | [recovery.pg.integration.test.ts](../../../packages/db/src/repositories/recovery.pg.integration.test.ts)、[recovery-scan.job.pg.integration.test.ts](../../../apps/job-worker/src/handlers/recovery-scan.job.pg.integration.test.ts)、[job-handler-coverage.test.ts](../../../apps/job-worker/src/job-handler-coverage.test.ts)、[jobs-compliance-labels.test.ts](../../../packages/shared/src/jobs-compliance-labels.test.ts) | 已有基线覆盖 952 通用恢复状态机与既有 BullMQ Handler/Label 穷举校验；**尚未包含 927 新增 5 个任务与群发异常分支**。 | 实施需补：5 个新增任务接入 `jobs-labels.ts`/`MAINTENANCE_JOB_DEFINITIONS` 与 180 天清理挂载（`R4-P1-5`）；952 `WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN` 核验分支、清洗限长 `evidenceRef`（`R4-P1-7`）、`ATTACH_MSGID` 回填非空 `dispatchedAt` 并经 72h 游标收敛（`R4-P1-2`）。 |
| 932 素材库、934 品牌名片与 980 合规闸门 | [library.pg-redis.integration.test.ts](../../../apps/api/src/modules/assets/library.pg-redis.integration.test.ts)、[geo-anchor-store-isolation.pg.integration.test.ts](../../../packages/core-domains/src/geo/services/geo-anchor-store-isolation.pg.integration.test.ts)、[compliance.pg-redis.integration.test.ts](../../../apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts)、[compliance.test.ts](../../../packages/compliance/src/compliance.test.ts) | 已有基线覆盖 932 素材审核、934 名片门店隔离与 980 敏感词拦截；**无 927 侧边栏三态素材检索、30 天代理与三端 MIME 后缀测试**。 | 实施需补：未分店协作者素材 403 防越权、`searchSidebarAssets` 三态检索、30 天 HMAC 代理实时拉黑/租户冻结/封面回落/禁续期、三端 3 参 `downloadAssetBuffer` 与 PNG 配图上传（`R4-P1-6`）、`ComplianceHit` 兼容适配与 `worker-app` 透传 `hits`。 |
| 976 知识库、计费四档权益与零透支 | [kb-foundation.pg-redis.integration.test.ts](../../../packages/kb/src/kb-foundation.pg-redis.integration.test.ts)、[credit-gate.pg-redis.integration.test.ts](../../../packages/billing/src/credit-gate.pg-redis.integration.test.ts)、[quota.test.ts](../../../packages/billing/src/domain/quota.test.ts)、[usage-metering.test.ts](../../../packages/billing/src/domain/usage-metering.test.ts) | 已有基线覆盖 976 入库、积分预冻结与既有套餐配额；**无 927 新增 8 项权益、3 个计费项与先扣次后扣分测试**。 | 实施需补：四档 `PLAN_CATALOG.wecom` 新增 8 字段单测、3 个 `freeOnFailure: true` 计费项、`LITE` 20 次并发先 PG 原子扣次再不可逆扣分 + commit 失败释冻补偿减次 + 80%/100% 老板 PLG 触达 + `PRO → LITE` 降级保底。 |
| 工作台 HITL、A2UI 卡片、`/scrm` 与侧边栏 H5 UI | [merchant-workbench-approvals.pg-redis.integration.test.ts](../../../apps/api/test/merchant-workbench-approvals.pg-redis.integration.test.ts)、[ScrmPage.test.tsx](../../../apps/web-merchant/src/pages/scrm/ScrmPage.test.tsx)、[wecom-cards.test.tsx](../../../packages/ui/src/ai/wecom-cards.test.tsx)、[workbench.test.tsx](../../../apps/web-merchant/src/pages/workbench/workbench.test.tsx) | 已有基线覆盖 4 Tab `/scrm`、930/928 A2UI 卡片与工作台审批流；**无 927 侧边栏 H5、5 Tab `/scrm` 与新 L2 卡片测试**。 | 实施需补：旧活码工具拒绝 `GROUP_JOIN_WAY`（`R4-P1-1`）、两张新 L2 卡片与 `APPROVED_WITH_EDITS` 唯一 980 复检及 24h 过期扫盘取消、双端反哺卡三分支、群高意向零调 `sendChatMessage`、340px 预览（含 `TRIAL` 沙盒）、`pnpm check:constraints` 与 `web-design-guidelines` 离线审计。 |

## 待验业务用例

> 下列用例覆盖 [PRD.md](../spec/PRD.md) 全部 `AC-01` ~ `AC-15` 以及 [design_review.md](../review/design_review.md) 第 4 轮全部 8 项 P1 条件（`R4-P1-1` ~ `R4-P1-8`）。涉及本地真机 PG 16 + Redis 7 的集成测试须注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`，并在 `afterAll`/`finally` 零残留清理全部测试数据与 Redis Key。

### TC-01：企微侧边栏防 CSRF 双轨免登、受限会话物理隔离与离职/关开关实时熔断

- 关联需求：PRD `AC-01`（`FR-01`、`FR-02`、`BR-01`、`NFR-02`）
- 前提与数据：真机 PG 16 + Redis 7 环境，使用 Mock 企微网关；已激活企微连接并配置合法自有子域名 `sidebarDomain`；在职成员 A 已绑定 `store_manager` 灵枢账号，在职成员 B 未绑定灵枢账号（`isActive=true`），租户开启「企微在职全员即开即用」开关；另准备一个处于欠费只读态（`FROZEN_READONLY`）的对照租户。
- 操作步骤：
  1. 携带伪造或已消费过的 OAuth2 `state`（或跨租户 `corpId`）请求侧边栏免登换取会话。
  2. 使用合法一次性签名 `state` 分别完成成员 A 与成员 B 的静默 OAuth2 免登，并请求 JS-SDK 签名。
  3. 携带成员 B 的侧边栏会话凭据（Cookie 或降级 Token），尝试访问商家 PC 端管理接口（如 `/api/v1/merchant/scrm/connection`）；再携带成员 B 的 Cookie 省略 `Origin` 白名单或 `X-Requested-With` 自定义头调用侧边栏写接口。
  4. 向 Webhook 推送成员 B 的离职事件（`delete_user`）或禁用事件（`update_user` 且显式 `Status !== '1'`），再推送在职成员 A 仅修改姓名（不含 `Status`）的 `update_user` 事件。
  5. 恢复测试成员并由老板关闭「企微在职全员即开即用」开关，验证未绑定成员再次请求侧边栏接口。
  6. 在欠费只读态租户下，依次调用 JS-SDK 签名接口与侧边栏写接口（如 1-Click 推进）。
- 预期结果：
  1. 伪造、重放或跨租户 `state` 均被拒绝（400/403），不签发任何会话。
  2. 成员 A 继承 `store_manager` 角色与门店范围；成员 B 免登成功，`users` 表不新增任何假账号，JS-SDK 签名正常返回（遇 `invalid signature` 触发刷新可自愈重签）。
  3. 成员 B 的侧边栏凭据访问 PC 商家端接口一律 403；Cookie 写请求缺少任一 CSRF 校验要素均被 403 拒绝。
  4. 成员 B 离职/禁用后 Redis 侧边栏会话被即时驱逐，再次访问侧边栏立即返回 403；成员 A 仅改名不触发误踢，会话保持有效。
  5. 关闭全员开关后未绑定成员现有会话被即时驱逐，再次访问返回 403；外部普通浏览器直访侧边栏 URL 显示「请在企业微信聊天侧边栏中打开」引导页。
  6. 欠费只读态租户允许 JS-SDK 签名放行，但拒绝全部侧边栏写操作（403）。
- 验证方式与证据：本地真机 PG 16 + Redis 7 HTTP/服务集成测试，保留请求状态码、数据库 `users` 表零增量查询结果、Redis 会话键驱逐前后快照日志。
- 清理：删除测试租户、连接、成员及关联表数据，清理 `ls:sys:wecom:sidebar-oauth-state:*` 与测试租户侧边栏会话/ticket Redis Key。

### TC-02：多租户 RLS、三层门店作用域、未分店素材防越权与多销售共客边界

- 关联需求：PRD `AC-02`（`FR-01`、`FR-03`、`FR-05`、`FR-07`、`BR-02`）
- 前提与数据：真机 PG 16（含非 superuser `TEST_RLS_DATABASE_URL`）+ Redis 7；构造租户 T1（多店：门店 S1、门店 S2）与租户 T2；T1 下成员 B1 归属 S1，成员 B2 未分店（`storeId=NULL`）；客户 C 同时添加 B1 与 B2 为好友（共客）；S1 有专属素材 M1，S2 有专属素材 M2 与客户群 G2，T1 有租户全局素材 M0；T1 店长 M_S1 尝试通过成员绑定接口修改老板或 S2 成员。
- 操作步骤：
  1. B1 与 B2 分别打开共客 C 的单聊侧边栏简报。
  2. B2 在侧边栏检索素材列表，并尝试直接请求准备发送 S2 专属素材 M2、S2 门店品牌名片（篡改请求体 `storeId=S2`）以及读取 S2 客户群 G2。
  3. B1 尝试读取 S2 客户及 T2 租户数据；使用非 superuser `TEST_RLS_DATABASE_URL` 验证新增 10 张表跨租户隔离与平台管理事务合法放行。
  4. 店长 M_S1 调用 `PATCH /api/v1/merchant/scrm/members/:id/bind` 尝试绑定租户老板账号、或修改原绑定为老板/S2 成员的归属。
- 预期结果：
  1. B1 与 B2 打开共客 C 均正常返回简报，无误报 403。
  2. B2 顶部可见「暂未分配所属门店 · 仅显示通用素材」轻提示，仅能看到全局素材 M0 与本人好友；请求准备 M2、伪造 `storeId=S2` 发他店名片或读取 G2 均被 403 拦截。
  3. B1 跨店/跨租户访问均被拒绝；非 superuser RLS 下 T1 无法读取 T2 任意新表记录，平台管理事务可合法跨租户读取。
  4. 店长越权绑老板或劫持他店/老板成员均返回 403；老板合法调整成员门店与绑定后，受影响成员旧侧边栏会话被即时驱逐。
- 验证方式与证据：真机 PG（含 `TEST_RLS_DATABASE_URL`）+ Redis 集成测试，保留跨租户/跨店 403 断言日志与 RLS 隔离验证结果。
- 清理：删除 T1/T2 全部测试租户、门店、成员、客户、素材、群及对应 Redis 缓存 Key。

### TC-03：单聊 2 行紧凑简报、0 积分冷启动简报与未入池老好友并发幂等归档

- 关联需求：PRD `AC-03`（`FR-03`、`BR-03`、`NFR-01`）
- 前提与数据：真机 PG 16 + Redis 7；多店租户下准备三类好友：① 客户 X 已建档且含 `promisedOffer` 与 930/928 前情记录；② 客户 N 已建档但无任何 930/928 记录（直接加微新客）；③ 老好友 Y 尚未在 944 建档。准备已分店成员 B1 与未分店成员 B2。
- 操作步骤：
  1. 打开客户 X 的单聊侧边栏，记录接口耗时与返回内容。
  2. 打开客户 N 的单聊侧边栏，核对 LLM 调用计数与积分消耗。
  3. 打开未入池老好友 Y 的单聊侧边栏，检查 944 `leads` 表变化；随后模拟 B1 与 B2（选择有效门店 S1）并发触发 Y 的「1 秒入池」或实质业务动作顺带建档。
- 预期结果：
  1. 客户 X 首屏耗时 P95 ≤ 800ms，展示 2 行紧凑简报与暖橙置顶「已承诺福利」条，积分消耗为 0。
  2. 客户 N 0 积分、0 LLM 调用渲染纯规则冷启动简报与默认开场白，无空白异常。
  3. 仅打开 Y 侧边栏时 `leads` 表零新增，顶区展示「该好友暂未归档入线索池 · 1 秒入池」；并发建档时未分店成员 B2 选定 S1 后无 403 死锁，最终仅落库 1 条 `sourceChannel='WECOM_DIRECT'`（`autoHandoff=false`）线索且零唯一键冲突报错，B2 的默认预选门店被记住。
- 验证方式与证据：真机 PG 16 + Redis 7 并发集成测试，记录响应耗时、Mock LLM 调用次数（0 次）、`leads` 表行数与唯一性断言。
- 清理：清理测试客户、线索、活动流水及防重分布式锁/去重 Redis Key。

### TC-04：单聊互斥双模式 AI 帮回/改写查违规、10 分钟三态缓存防误扣与零透支柔和降级

- 关联需求：PRD `AC-04`（`FR-04`、`BR-04`、`BR-05`、`BR-06`）
- 前提与数据：真机 PG 16 + Redis 7；准备 `LITE` 租户（当月已用 19/20 次，可用积分充足）与余额为 0 点的 `PRO` 租户；分别准备售前客户与已成交（`WON`）客户；Mock 合规词库包含广告法违禁词（如“永久根治”）。
- 操作步骤：
  1. 在未绑定一线员工视角打开售前客户与 `WON` 客户单聊侧边栏，确认首屏状态与胶囊内容。
  2. 在 `LITE` 租户（剩 1 次）下，点击「帮我回客户」同一异议胶囊连续请求 2 次；再以不同门店作用域（老板全店 vs 门店 S1 vs 未分店全局）请求同一客户同一胶囊验证缓存隔离。
  3. 在余额充足 `PRO` 租户下切至「改写我的话（查违规）」，输入含违禁词的大白话草稿并提交，随后点击「填入发送框」。
  4. 在 `LITE` 租户发起第 21 次 AI 请求（或并发 2 个请求竞争第 20 次名额），以及在余额 0 点（或余额 1 点 < 2 点）租户发起 AI 请求；并在降级状态下测试客户简报、发素材与 1-Click 推进。
- 预期结果：
  1. 首屏不默认选中任何胶囊、0 自动扣次；售前展示高频异议胶囊，`WON` 客户自动切换为售后/复购胶囊；`LITE` 剩余 ≤ 5 次显示 `本月剩 1 次`。
  2. 同作用域同客户同胶囊 10 分钟内第 2 次点击命中 Redis 缓存，不重复扣次、不扣积分、不调 LLM；跨三态作用域缓存互不串味；若缓存关联配图期间被拉黑，命中返回时自动剔除该配图。
  3. 改写模式精准返回违禁词原文高亮区间与中文法律依据，并生成 2 条过审改写版；每条回复卡附带可点「发这张实拍」；点击填入仅写入发送框绝不静默代发。
  4. 并发竞争第 20 次名额时仅 1 次成功扣次并扣分，另 1 次零扣分零烧次被拦；第 21 次或余额 < 2 点时最前置拦截，**账本余额严禁出现负值（绝不触发 `-50` 应急透支）**；降级态仅 AI 区柔和提示（一线非老板角色绝不出现充值/付费按钮），简报、发素材与 1-Click 100% 正常可用。
- 验证方式与证据：真机 PG 16 + Redis 7 并发与计费账本集成测试 + 前端组件单测，保留账本余额断言、用量表 `used_count` 快照与违禁高亮结构输出。
- 清理：删除测试租户、用量记录、计费账本/Hold 记录、事件记录及 10 分钟胶囊缓存/频控 Redis Key。

### TC-05：企微媒体转传协议（932 合规阻断、60h 缓存、超限 30 天 HMAC 代理 `news` 降级与 934 品牌名片）

- 关联需求：PRD `AC-05`（`FR-05`、`BR-05`、`934-CH-01`）
- 前提与数据：真机 PG 16 + Redis 7 + Mock 企微网关/COS；门店 S1 预置：1MB 已过审图片 A1、`BLOCKED` 图片 A2、3MB 已过审大图 A3、15MB 已过审视频 V1（有封面）与无封面视频 V2、已发布 934 门店品牌名片（另备未发布名片对照门店 S2）。
- 操作步骤：
  1. 在 S1 侧边栏拉取「发素材」列表，检查 A2 是否出现及 S1/S2 品牌名片展示态。
  2. 连续 2 次点击发送 1MB 图片 A1，核对企微 `media/upload` 调用次数与 60h Redis 缓存。
  3. 分别点击发送 3MB 大图 A3、15MB 视频 V1/V2 与 934 品牌名片，检查返回的发送模式与绝对 `https://` URL 载荷。
  4. 访问 V1 降级卡片的预览页 `/meta` 接口与封面代理接口；尝试用 `cover` Token 越权访问 `/meta`；验证 `/meta` 返回的子代理 URL 有效期不续期；随后将 A3 标记拉黑（或将租户冻结），再次访问原代理 URL。
- 预期结果：
  1. `BLOCKED` 素材 A2 100% 屏蔽；S1 置顶展示已发布品牌名片，S2 展示单行轻灰「门店品牌名片未发布」。
  2. A1 首次上传换取 `media_id` 并缓存 60h，第二次直接复用缓存不再重复上传。
  3. A3、V1、V2 均平滑降级为带绝对 `https://` 链接的 30 天 HMAC `news` 图文卡（V2 无封面回落默认静图，绝不 302 到 `.mp4`）；934 名片返回带 `from=wecom_sidebar&member=<id>` 归因参数的 `news` 载荷；全程 0 积分。
  4. `cover` Token 访问 `/meta` 返回 403；`/meta` 返回的子 URL 严格继承原 Token 过期时间禁止续期；A3 拉黑或租户冻结后原 30 天链接即刻返回 404/410。
- 验证方式与证据：真机 PG 16 + Redis 7 集成测试，保留媒体上传调用计数、代理响应状态码/响应头及 0 积分账本证据。
- 清理：删除测试素材、名片、租户数据及 60h `media_id` 缓存与公开代理 IP 频控 Redis Key。

### TC-06：1-Click 推进、持久化 5 分钟撤回（含追加成交冲销）与 928 审批锁内零误唤醒

- 关联需求：PRD `AC-06`（`FR-06`、`BR-07`、`928-CH-02`、`944-CH-01`）
- 前提与数据：真机 PG 16 + Redis 7；客户 X 已进入 928 待审批沉默唤醒方案的 `draftRecipientsJson`；已成交客户 W 历史成交额为 3980.00 元（`398000` 分）；未绑定销售 B 负责跟进 X、W。
- 操作步骤：
  1. 销售 B 在侧边栏点击「标成交」记录客户 X 成交 3980 元；紧接着老板在 `/scrm` 批准该 928 沉默唤醒方案。
  2. 销售 B 对已成交客户 W 点击「加成交」追加 2000 元（并模拟弱网重发同一 `idempotencyKey` 请求 2 次），确认侧边栏已隐藏「标流失」；切换其他客户窗口再切回 W，在 5 分钟内点击「撤回」。
  3. 销售 B 在「档案与标签」手动切换客户意向等级（A/B/C）并增删企业标签；使用「AI 帮记」完成“输入口语 → AI 提炼 → 微调取消一项 → 确认落库”两步流。
- 预期结果：
  1. X 标成交后 `leads.assigneeUserId` 未被污染，活动流水记 `actorType='WECOM_MEMBER'`；老板批准 928 唤醒方案时审批锁内二次复查剔除 X，X 不被下发唤醒（0 误唤醒）。
  2. W 弱网重发同一幂等键不重复累加成交额（总额仍为 5980 元）；跨切窗 5 分钟内持续可见撤回条；撤回追加成交后 W 保持 `WON` 状态且历史 3980 元完好，对应侧边栏助攻事件同步冲销，ROI 事件正常发布。
  3. 意向等级与企业标签增删实时生效；AI 帮记第 1 步仅提炼不写 944，第 2 步 0 积分按用户勾选结果落库。
- 验证方式与证据：真机 PG 16 + Redis 7 跨 944/928 集成测试，保留 928 下发名单（不含 X）、`leads` 与 `lead_activities` 快照及助攻冲销记录。
- 清理：删除测试线索、活动流水、唤醒方案、侧边栏事件及 Redis 锁键。

### TC-07：预约跟进企微到期模板卡落地页闭环与 `FOLLOWUP_REMINDER` 租约过期自动恢复

- 关联需求：PRD `AC-06`、`design_review.md` **`[防复发: R4-P1-4]`**（`FR-06`、`BR-07`、`944-CH-01`）
- 前提与数据：真机 PG 16 + Redis 7 + Mock 企微网关；未绑定销售 B 在侧边栏使用自定义日期时间给客户 K 设置「约跟进」并已到期（即使该租户站内提醒接收人为空）。
- 操作步骤：
  1. 执行 944 防漏单巡检（`LeadSlaSweepService`），检查 `wecom_action_jobs` 是否写入 `kind='FOLLOWUP_REMINDER'` 任务且触发企微模板卡片推送。
  2. **[防复发 R4-P1-4]** 模拟 `WECOM_FOLLOWUP_REMINDER_PUSH` 消费中断：将一条 `kind='FOLLOWUP_REMINDER'` 任务置为 `SENDING` 且 `leaseUntil < now`（租约过期），执行 `WECOM_ACTION_JOB_SWEEP` 扫盘任务，观察是否复位 `READY` 并成功补投；再模拟连续失败 3 次（`attempts >= 3`）核对防毒消息转 `FAILED`。
  3. 销售 B 点击企微模板卡片进入免登提醒落地页，先执行「延后 1 天 / 改期」，再在二次触发时执行「已完成跟进」。
- 预期结果：
  1. 巡检同事务写入 `wecom_action_jobs(kind='FOLLOWUP_REMINDER')` 并向销售 B 推送含客户昵称、预约事项与顾虑摘要的企微模板卡片；即使站内接收人为空也记录已提醒标记不重复扫盘。
  2. 租约过期的 `FOLLOWUP_REMINDER` 任务被 `recoverExpiredLeasesPlatform` 正确复位为 `READY` 并完成补投（不再永久僵尸丢失提醒）；连续失败达到 3 次自动转 `FAILED` 不死循环。
  3. 提醒落地页免登打开正常，提供跳转客户资料入口，执行改期与完成跟进后 944 `nextFollowUpAt` 实时更新闭环。
- 验证方式与证据：真机 PG 16 + Redis 7 集成测试（`job-worker` + `lead-sla-sweep` + `wecom-action-job`），保留任务状态流转日志与模板卡片发送载荷。
- 清理：删除测试线索、`wecom_action_jobs` 测试行与相关 Redis 队列/冷却键。

### TC-08：群聊高意向批量查询、防社死安全转私聊与 976 知识候选防污染（含多店/超 7 天/`LITE` 可见性）

- 关联需求：PRD `AC-07`、`design_review.md` **`[防复发: R4-P1-8]`**（`FR-07`、`BR-06`、`BR-08`、`928-CH-01`、`NFR-01`）
- 前提与数据：真机 PG 16 + Redis 7；构造 200 人客户群，内含 5 名 A/B 高意向客户（3 名已加好友、2 名仅入群未加微）；多店 `PRO` 租户有门店 S1 与 S2，另有 `LITE` 租户（内含 4 条高命中常规反哺条目 `hitCount >= 10` 及 1 条 `hitCount = 1` 的侧边栏待审候选）。
- 操作步骤：
  1. 群成员打开群聊侧边栏加载群健康顶区与高意向名单，测量查询耗时并校验 SQL 次数（无 N+1）。
  2. 点击任意高意向客户打开居中简报弹窗，验证交互按钮行为（前端组件单测监控 `ww.sendChatMessage` 与 `ww.openUserProfile` 调用）。
  3. `PRO` 门店 S1 一线无 `kb.manage` 权限员工在群问答帮回后点击「沉淀为知识候选」，核对 976 正式库与 `wecom_feedback_insights` 表；将该候选时间回拨至 8 天前。
  4. **[防复发 R4-P1-8]** 分别以：① S2 店长（多店非老板）查询默认 7 天反哺列表；② S1 店长查询默认 7 天反哺列表；③ `LITE` 老板查询反哺列表（含 `hitCount=1` 侧边栏待审候选）；④ S1 店长点击审核通过该候选入正式库。
- 预期结果：
  1. 群聊高意向单次 SQL 查询 P95 ≤ 500ms，准确返回 5 人并清晰区分「已加好友」与「待群内加微」。
  2. 高意向弹窗仅允许 `ww.openUserProfile` 转私聊与纯剪贴板复制破冰话术，**零调用 `ww.sendChatMessage`**（彻底杜绝大群社死）。
  3. 员工提交后 976 正式知识库零写入，仅落库 `wecom_feedback_insights`（`kind='SIDEBAR_QA_CANDIDATE'`、`status='PENDING'`）；按钮原地收敛为「已提交待老板确认」；`LITE` 群聊对一线员工不渲染该按钮。
  4. S2 店长看不到 S1 候选（门店隔离生效）；S1 店长在默认 7 天窗口下仍可见 8 天前未审候选（不受 7 天隐藏）；`LITE` 老板在常规 Top 3 之外经两路并集去重仍可见 `hitCount=1` 的待审侧边栏候选（只读引导升级，不被挤出）；双端卡片与 `/scrm` 反哺面板统一按三分支展示「侧边栏推荐」蓝色徽章；审核通过经 980 复检后正式写入 976 知识库。
- 验证方式与证据：真机 PG 16 + Redis 7 集成测试（注入 200 人群）+ 前端组件单测，保留查询耗时、SQL 断言、976 入库前后快照与 `sendChatMessage` 零调用断言。
- 清理：删除 200 人测试群与成员、测试线索、反哺候选、976 正式条目及缓存键。

### TC-09：客户群活码分域配额、原码续命替换、回调成员 diff 归因与未加微成员隔离

- 关联需求：PRD `AC-08`、`design_review.md` **`[防复发: R4-P1-3]`**（`FR-08`、`FR-09`、`BR-09`、`930-CH-01`、`NFR-04`）
- 前提与数据：真机 PG 16 + Redis 7 + Mock 企微网关；`PRO` 租户已用满普通入口配额（`maxChannelCodes`），但客户群活码配额（`maxGroupChannelCodes`）有余；另备 `LITE` 租户验证入群欢迎语 1 套上限。
- 操作步骤：
  1. 在普通入口已满的前提下，创建带 `room_base_name`、`room_base_id`、归因 `state` 及可选 `secretCode` 的客户群活码（`GROUP_JOIN_WAY`），并校验 934 名片 / 931 追爆挂载放行。
  2. 当活码绑定的第 5 群满员时，执行「原码续命替换关联群」，移出满员旧群并换入本门店未满新群。
  3. 推送 `change_external_chat` 回调（含短时重复/乱序推送），Mock `groupchat/get` 返回 1 名扫群活码入群但**未加员工好友**的新成员 U_GROUP，以及退群重入与全员退群（空活跃数组）边界场景。
  4. **[防复发 R4-P1-3]** 模拟该仅入群未加微成员 U_GROUP 随后进入微信客服对话并触发转人工静音/意向标签抽取流程，再触发 928 1v1 沉默唤醒圈人；最后模拟 U_GROUP 真正添加员工为企微好友（`add_external_contact`）。
  5. 分别在 `LITE`（手动 1 套上限）与 `PRO`（AI 起草）下创建入群欢迎语素材库模板并过 980 同步至企微素材库（`notify=1`）。
- 预期结果：
  1. 普通活码与群活码配额完全分域，群活码创建成功且支持挂载至 934 名片与 931 追爆。
  2. 原码续命替换后 `wecomConfigId` 与二维码图片 URL 100% 不变，关联新群即时生效。
  3. 重复/乱序回调幂等无重复线索，成员 diff 准确提取 `member.state` 归因写 944；退群重入清除 `left_at`，空活跃数组不抛 SQL 异常。
  4. U_GROUP 在未加微期间触发微信客服转人工/意向标签时，3 处既有好友判定严格返回 `WAIT_FRIEND`（绝不误发 `READY` `TAG` 导致报错或误标 `DONE` 永久丢标签），且被 928 1v1 沉默唤醒池排除；待真正添加好友置 `is_friend=true` 后，原 `WAIT_FRIEND` 标签任务被正确唤醒执行。
  5. `LITE` 超 1 套被拦截，`PRO` AI 起草与含 932 配图均复核合规后同步素材库，并展示「已通知群主，请群主在群设置启用」指引。
- 验证方式与证据：真机 PG 16 + Redis 7 集成测试，保留活码 `config_id`/二维码不变对比、`wecom_action_jobs` 状态机日志（`WAIT_FRIEND → READY`）与 928 圈人排除断言。
- 清理：删除测试活码、群与成员快照、身份记录、线索、欢迎语模板、动作任务及 `group-dirty` Redis Key。

### TC-10：按群主 `chat_id_list` 精准群发、微调二次过 980、PNG 配图正确后缀、日 1 唯一锁与回执轻催

- 关联需求：PRD `AC-09`、`design_review.md` **`[防复发: R4-P1-6]`**（`FR-10`、`BR-04`、`BR-05`、`BR-09`、`NFR-04`）
- 前提与数据：真机 PG 16 + Redis 7 + Mock 企微网关；`PRO` 租户下群主张三名下有 G1（今日东八区已发）、G2（正常）、G3（未选中）；群主李四名下有 G4（`officialStatus=1` 群主离职）、G5（正常）；门店准备 1 张合规 PNG 实拍配图。
- 操作步骤：
  1. 老板选中 G1/G2/G4/G5 并附带 PNG 实拍配图起草客户群群发，核对前置过滤结果与预计积分/配额预览。
  2. 在审批阶段行内修改文案加入广告法违禁词提交，随后改为合规文案批准。
  3. **[防复发 R4-P1-6]** 分别检查 `/scrm`（`api`）、总管家（`agent-worker`）与异步任务（`job-worker`）上传该 PNG 配图时的 `downloadAssetBuffer` 文件名后缀及网关下发参数；同时模拟并发对同一群 G2 发起第二次当日群发。
  4. 检查刚受理后的主单与批次状态，随后模拟回采 `getGroupmsgTask`/`getGroupmsgSendResult`（含 G2 送达、G5 企微返回当日上限拒收），并对超 4 小时未确认群主发起轻催。
- 预期结果：
  1. 前置自动跳过 G1（今日已发）与 G4（群主异常），清晰呈现「预计触达 2 个客户群，已自动跳过 2 个群」。
  2. 行内微调含违禁词被服务端唯一 980 复检拦截（422 + 高亮依据，保持待审）；改为合规后批准通过。
  3. 下发参数严格按群主拆批并显式携带 `chat_id_list=['G2']` 与 `['G5']`（绝不误发未选中的 G3）；三端上传 PNG 配图均按真实 `mimeType` 推导 `.png` 后缀（绝不写死 `.jpg`）；并发同日双发被 `uq_wecom_gb_targets_daily_cap` 物理拦截。
  4. 网关受理后批次置 `DISPATCHED`、主单落 **`SENT`**（绝不提前转 `COMPLETED`）；回执按 `chat_id` 精确落库（`REJECTED_DAILY_LIMIT` 仍占当日日 1 唯一索引防二次重撞）；超 4 小时轻催受 `allowStaffNudge` 校验且冷却防骚扰。
- 验证方式与证据：真机 PG 16 + Redis 7 集成测试 + 三端 `typecheck` 与 `agent-worker` PNG 配图单测，保留网关入参快照、唯一索引拦截日志与回执状态记录。
- 清理：删除测试群发主单、批次、目标行、素材、群及回执暂存箱/轻催冷却 Redis Key。

### TC-11：群发 `UNKNOWN` 异常的 952 三态裁决、`ATTACH_MSGID` 回填 `dispatchedAt` 后 72h 游标收敛及案件闭环

- 关联需求：PRD `AC-09`、`design_review.md` **`[防复发: R4-P1-2]`**、**`[防复发: R4-P1-7]`**（`FR-10`、`BR-09`、`NFR-04`）
- 前提与数据：真机 PG 16 + Redis 7 + Mock 企微网关；构造两笔客户群群发异常批次：批次 D1 因网关超时无回执停留在 `PENDING` 超 5 分钟转 `UNKNOWN` 并生成 952 案件 C1（`kind='WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN'`）；批次 D2 网关返回明确拒收错误；另备一条超 72 小时未确认的 `DISPATCHED` 批次 D3 验证 72h 截断。
- 操作步骤：
  1. 验证明确拒收批次 D2 立即置 `FAILED` 并释放名下目标群当日唯一索引槽位；验证超时未知批次 D1 保持锁定槽位并进入 952 案件 C1。
  2. 测试非法裁决边界：① 传错 `caseId`/`dispatchId` 不匹配；② `action='ATTACH_MSGID'` 但 `wecomMsgId` 为空；③ 传入超长（>160 字符）或含特殊符号的 `wecomMsgId`；④ 携带同一 `idempotencyKey` 重放裁决。
  3. **[防复发 R4-P1-2 & R4-P1-7]** 管理员携带 `admin.jobs.manage` 权限对 C1 执行 `ATTACH_MSGID` 裁决，核对 D1 的 `dispatchStatus`、`dispatchedAt` 非空与 `evidenceRef` 格式；随后触发 952 恢复扫描任务（`recovery-scan`）与 `WECOM_GROUP_RECEIPT_POLL` 路 2（72h 游标）轮询。
  4. 验证 `WECOM_GROUP_RECEIPT_POLL` 跳过超 72 小时的批次 D3（不消耗企微配额），并校验管理端对 `CONFIRM_FAILED` / `CONFIRM_COMPLETED` 三态写回。
- 预期结果：
  1. D2 立即释槽允许同日重发；D1 保持 `QUEUED` 防重复触达并生成 952 案件 C1。
  2. 案件-对象不匹配返回 409；`ATTACH_MSGID` 空 `wecomMsgId` 被校验拒绝；同一 `idempotencyKey` 幂等重放安全返回不二次改动派发单；超长/特殊字符 `wecomMsgId` 写入 `evidenceRef` 时被规范化清洗截断，完全符合 `/^[\w:.-]{1,160}$/` 校验不报错。
  3. `ATTACH_MSGID`（及路 1 暂存箱恢复、正常派发全部 3 条路径）均回填非空 `dispatchedAt`（数据库 `CHECK` 约束生效）；`recovery-scan` 命中 `WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN` 核验分支将 C1 从 `REVIEW → VERIFIED → CLOSED` 完整闭环；`WECOM_GROUP_RECEIPT_POLL` 路 2 正常扫到 D1 拉回执并将主单从 `SENT` 收敛为 `COMPLETED`。
  4. 超 72 小时的批次 D3 被路 2 游标截断不再轮询，页面提示「已超过企微 72 小时回执窗口，停止自动回采」。
- 验证方式与证据：真机 PG 16 + Redis 7 集成测试（`recovery.routes` + `recovery-scan` + `WECOM_GROUP_RECEIPT_POLL`），保留 952 案件状态机闭环日志、`dispatched_at` 非空断言与 SQL 游标执行证据。
- 清理：删除测试群发记录、`recovery_cases` 及其审计事件与 Redis 键。

### TC-12：真实维度社群雷达与 946 0 积分巡检（含末槽预警、50 分豁免与新增任务调度/180 天清理）

- 关联需求：PRD `AC-10`、`design_review.md` **`[防复发: R4-P1-5]`**、**`[防复发: R4-P1-7]`**（`FR-11`、`BR-09`、`946-CH-01`）
- 前提与数据：真机 PG 16 + Redis 7 + Mock 企微网关；`PRO` 租户当前余额仅 **20 点**（< 946 默认 50 点门槛）；存在：① 活码末槽（第 5 群）人数 185/200；② 连续 7 天无新增无群发的单群；③ 某群主 `groupchat/statistic` 返回 7 天 `chat_has_msg=0`；④ `wecom_sidebar_events` 表预置超过 180 天的历史测试行。
- 操作步骤：
  1. **[防复发 R4-P1-5 & R4-P1-7]** 校验新增 5 个 BullMQ 任务在 `jobs-labels.ts`、`MAINTENANCE_JOB_DEFINITIONS` 及 `job-handler-coverage` 中完整注册，且 `proactive-routine-labels.ts` 正确包含 `WECOM_GROUP_HEALTH_PATROL` 中文标签；分别从 `api`、`job-worker`、`agent-worker` 三端触发 `WECOM_GROUP_HEALTH_PATROL` 验证无漏装配 500。
  2. 在余额 20 点下执行每日 0 积分 `WECOM_GROUP_HEALTH_PATROL` 巡检（含按 `owner_filter` ≤100 批分批拉取），核对 `proactive_broadcasts` 落库结果与账本扣分。
  3. 冷却期内再次触发巡检验证去重；随后解绑企微连接（或换主体 `corpId`），核对巡检任务状态。
  4. 执行每日 04:00 `WECOM_MEMBER_STATUS_RECONCILE` 任务，验证游标翻页对账离职成员以及末尾挂载的 `wecom_sidebar_events` 180 天分批清理。
- 预期结果：
  1. 5 个新增任务编译与覆盖率校验 100% 通过，三端触发巡检零异常。
  2. 余额 20 点豁免 50 分门槛正常执行且 0 积分消耗；同事务真落库「活码末槽紧急换码预警」「沉寂群破冰建议（带 `draft_chat`）」「每周侧边栏助攻战报」播报，绝不误穿透至 928 反哺聚类扣 3 积分。
  3. 冷却期内不重复生成相同播报；解绑或换主体后 `WECOM_GROUP_HEALTH_PATROL` 自动暂停且 `autoGroupHealthEnabled` 置 `false`。
  4. `WECOM_MEMBER_STATUS_RECONCILE` 准确识别离职成员并驱逐会话，同时分批清理超过 180 天的 `wecom_sidebar_events` 历史行（保留 180 天内数据）。
- 验证方式与证据：真机 PG 16 + Redis 7 集成测试 + `job-handler-coverage.test.ts` + `pnpm typecheck`，保留 `proactive_broadcasts` 落库记录、冷却去重结果与 180 天清理前后行数对比。
- 清理：删除测试租户、群统计、巡检配置、播报记录、历史事件行及巡检冷却 Redis Key。

### TC-13：PC 端 `/scrm` 5 Tab、CNAME + `WW_verify_*.txt` 安全托管与 SSRF 体检、部门分店及 340px 预览器

- 关联需求：PRD `AC-11`（`FR-01`、`FR-12`、`BR-10`、`BR-11`）
- 前提与数据：真机 PG 16 + Redis 7；多店租户 T1（老板与单店店长）、租户 T2、`TRIAL` 体验版租户；企微部门树含同时归属 2 个部门（映射至 2 个不同门店）的多部门冲突成员。
- 操作步骤：
  1. 以老板登录 `/scrm`，依次切换 5 个 Tab（`实时托管` / `活码与入口` / `客户群` / `养熟与复盘` / `接入与规则`）；再以单店店长登录「接入与规则」，核对租户级安全配置权限。
  2. 在「接入与规则」依次上传：合法 `WW_verify_Abc12345.txt`、非法路径穿越 `../etc/passwd`、超大文件（>1KB）以及 T2 尝试上传与 T1 同名的校验文件；请求根路径 `GET /WW_verify_Abc12345.txt`；再解绑 T1 企微连接后再次请求该根路径。
  3. 触发「一键体检连通性」，测试指向内网/保留 IP（`127.0.0.1`、`169.254.169.254`、`::1`、`fc00::1`）、返回 3xx 重定向及超 4KB 响应体的目标。
  4. 执行「按企微部门批量分店」两步流（先 `dryRun=true` 观察多部门冲突名单高亮，再人工指定冲突门店提交）；在成员表下拉修改分店与绑定账号。
  5. 分别在正常版「接入与规则」与 `TRIAL` 沙盒页点击「体验企微侧边栏（340px 预览）」，在居中 Modal 内切换单聊/群聊模拟交互。
- 预期结果：
  1. 5 Tab 展示完整且全页零 `Drawer`；域名绑定、校验文件与全员开关严格仅限 `tenant_owner` 可修改，单店店长只读受限；顶部显著提示客户群能力无需侧边栏域名即可立用。
  2. 合法文件根路径返回 `200 text/plain`（绕过 SPA）；路径穿越、超 1KB 均被拒绝；T2 同名覆盖返回 409；T1 解绑/换主体后同事务清理校验文件，根路径立返 404。
  3. SSRF 体检拒绝全部保留网段/3xx 重定向并截断超 4KB 响应，10 秒频控生效。
  4. 部门批量分店不盲目覆盖多部门冲突成员，按人工点选结果准确落库并驱逐受影响成员旧会话。
  5. 正常版与 `TRIAL` 沙盒页均在当前页打开居中固定视口 340px 模拟器 Modal，单/群聊交互流畅。
- 验证方式与证据：真机 PG + Redis 接口测试 + 前端组件单测，保留根路径 HTTP 响应头/状态码、SSRF 拦截断言与组件渲染快照。
- 清理：删除测试租户、`wecom_domain_verifications` 记录及体检频控 Redis Key。

### TC-14：四档商业化权益、`LITE` 80%/100% 老板侧 PLG 战报触达、同步冷却与 `PRO → LITE` 降级保底

- 关联需求：PRD `AC-12`（`FR-14`、`BR-04`、`BR-12`）
- 前提与数据：真机 PG 16 + Redis 7；构造 `TRIAL` / `LITE` / `PRO` / `ENTERPRISE` 四档租户；`PRO` 租户已创建 5 个客户群活码、2 条待审侧边栏问答候选并开启 946 社群巡检。
- 操作步骤：
  1. 逐档验证 8 项新增权益边界（侧边栏启用、月 AI 上限、知识候选权限、群活码上限、欢迎语档位、群发月限、946 巡检、跨门店排行仅 `ENTERPRISE` 老板可见）。
  2. 模拟 `LITE` 租户 AI 用量依次触达第 16 次（80%）与第 20 次（100%），检查老板侧企微战报与 `/scrm` 顶部轻提醒（含 commit 失败时不提前误发 PLG）。
  3. 10 分钟内连续 2 次触发手动全量同步客户群。
  4. 将上述 `PRO` 租户降级为 `LITE` 并触发权益对账，逐项检验既有 5 个群活码、新建第 6 个群活码、946 社群巡检、超时轻催、2 条待审问答候选与 AI 月上限行为。
- 预期结果：
  1. 四档权益 100% 对齐 PRD 8.2 节矩阵；`LITE` 跨多店路由时群活码与普通入口共用单店一致性校验不绕过限制。
  2. 第 16 次与第 20 次扣分提交成功后，各幂等触发 1 次 0 积分老板企微战报与 `/scrm` 顶部提醒；commit 失败不误发 PLG。
  3. 10 分钟内第二次手动同步被冷却拦截，提示剩余等待时间。
  4. 降级后既有 5 个群活码持续有效不断链（仅禁新建）、946 社群巡检自动暂停、超时轻催随 `allowStaffNudge` 关闭、2 条待审候选转只读展示并引导升级、AI 切回租户 20 次/月上限。
- 验证方式与证据：真机 PG 16 + Redis 7 集成测试 + `@lingshu/billing` 单测，保留权益断言、PLG 幂等标记与降级后各能力行为日志。
- 清理：删除四档测试租户、订阅、活码、候选、用量记录及同步冷却 Redis Key。

### TC-15：总管家 `sys_wecom` 两张 L2 A2UI 确认卡契约、行内微调与旧活码工具收窄

- 关联需求：PRD `AC-13`、`design_review.md` **`[防复发: R4-P1-1]`**（`FR-13`、`BR-11`）
- 前提与数据：真机 PG 16 + Redis 7 + `agent-worker` / `api` 审批测试环境；老板已登录 `/workbench`。
- 操作步骤：
  1. **[防复发 R4-P1-1]** 模拟 LLM 尝试调用既有工具 `sys_wecom_prepare_channel_code` 并传入 `entryType='GROUP_JOIN_WAY'`，核对参数校验与拦截结果。
  2. 向总管家发出「帮门店建一个客户群活码」指令，核对 `sys_wecom_create_group_join_way` 生成的 `wecom_group_code_confirm` 卡片（`LiquidSurfaceFrame`、无自动放行、不支持直改），点击确认后核对原地收敛、居中海报检视（`wecom_group_code_poster`）与刷新页面回放。
  3. 向总管家发出「给沉寂客户群起草一条带实拍图的破冰群发」指令，核对两步编排（L1 起草 → L2 `wecom_group_broadcast_confirm` 确认卡，含 932 实拍缩略图可点居中放大）；点击「行内微调文案」验证外层确认栏锁定、改入违禁词触发唯一 980 复检拦截、改为合规词以 `APPROVED_WITH_EDITS` 提交收敛；并验证 24h 审批超时扫盘同步取消关联群发草稿。
- 预期结果：
  1. 既有 `sys_wecom_prepare_channel_code` 严格收窄为 `'CONTACT_WAY' | 'KF_LINK'`，直接拒绝 `GROUP_JOIN_WAY`，强制客户群活码唯一走 `sys_wecom_create_group_join_way`（`isHardRedline: true`）。
  2. 两张卡片均严格包裹 `LiquidSurfaceFrame`、登记组件画廊、零直连网络请求、仅用五类 A2UI 预置动作、审批后原地收敛且刷新不复活按钮。
  3. 群发卡行内微调仅允许改 `contentText`（`broadcastId`/`storeId`/`targetChatIds`/`assetIds` 锁死防篡改），违禁词被 422 高亮拦截，合规提交不重复调 980；24h 过期扫盘后关联 `wecom_group_broadcasts` 同步置 `CANCELLED` 无孤儿草稿。
- 验证方式与证据：真机 PG + Redis 工作台审批集成测试 + `agent-worker` 单测 + `packages/ui` 卡片单测 + `pnpm check:constraints`（U5/U7/U8）。
- 清理：删除测试会话、`hitl_approvals`、群活码、群发草稿与关联 Redis 键。

### TC-16：双 UI 门禁、去研发化文案与离线可访问性清零

- 关联需求：PRD `AC-14`（`NFR-03`、`BR-11`）
- 前提与数据：完成 T-01 ~ T-08 全部前端与 `packages/ui` 编码。
- 操作步骤：
  1. 在仓库根目录执行 `pnpm check:constraints`（覆盖 T1–T4、U1–U8、L1、E1、M1、P1、P2、C3）与受影响工作区 `typecheck`。
  2. 对 `apps/web-merchant/src/pages/wecom-sidebar/*`、`apps/web-merchant/src/pages/scrm/*`、`packages/ui/src/wecom/*`、`packages/ui/src/ai/wecom-group-cards.tsx` 等全部新增/改动前端文件，按 `.agents/skills/web-design-guidelines/references/command.md` 执行离线逐行审计。
  3. 人工/自动化巡检全部面向用户文案，核对是否残留三位需求编号（如 927/928/930/944/980）、裸 ID 或研发黑话，核对零紫粉与零 `Drawer`。
- 预期结果：
  1. `pnpm check:constraints` 与 `typecheck` 全部 0 错误通过；侧边栏 H5 经 `main.tsx` 双 `React.lazy` 彻底分包且无私建 `QueryClient`（M1 通过）；业务代码零原生表单/按钮标签（U4 通过）；新增 `packages/ui` 导出与画廊 1:1 对齐（U5 通过）。
  2. `web-design-guidelines` 离线逐行审计 P0/P1 问题为 0。
  3. 所有面向用户界面彻底去研发化，零紫粉、零 Emoji、零 `Drawer`。
- 验证方式与证据：CLI 命令退出码与完整输出报告 + `web-design-guidelines` 离线逐行审计清单。
- 清理：无副作用，无需清理。

### TC-17：真实外网企业微信双端真机人工验收（发版前人工边界）

- 关联需求：PRD `AC-15`（`FR-01`、`FR-02`、`FR-04`、`FR-05`、`FR-07`、`FR-10`、`BR-06`）
- 前提与数据：预发或公网测试环境已部署 927 全部服务；已备案子域名完成 CNAME 解析与 HTTPS 证书签发；已在 `/scrm` 上传 `WW_verify_*.txt` 并体检通过；已在真实企微管理后台自建应用配置可信域名、聊天工具栏页面 URL 与回调地址；准备 2 台真机（iOS 或 Android 手机企微 + macOS 或 Windows PC 端企微）及真实在职企微测试账号（已绑定店长 1 人 + 未绑定一线销售 1 人）与测试客户微信账号、测试客户群。
- 操作步骤：
  1. 未绑定一线销售分别在手机企微与 PC 企微打开与测试客户的 1v1 聊天窗口，点开右侧聊天工具栏，验证静默免登、2 行紧凑简报、已承诺福利条与 300~380px 窄屏排版。
  2. 在单聊侧边栏测试「帮我回客户」点胶囊生成（验证手写框自动折叠让首屏）、点击「填入发送框」与「发这张实拍」，以及在「发素材」发送 1MB 图、超 10MB 视频（降级图文卡）与 934 品牌名片，确认均经企微官方确认发出。
  3. 测试底部 1-Click「约跟进」触发到期企微模板卡片，点击卡片进入免登落地页跳转资料页并改期；测试「标成交」与 5 分钟内跨切窗撤回。
  4. 在真实客户群聊天窗口打开右侧侧边栏，验证自动切换群聊视角、点击高意向客户经 `ww.openUserProfile` 跳转资料页转私聊且破冰话术仅复制不填入群发送框。
  5. 老板在 `/scrm` 发起客户群精准群发，群主在手机企微 1 秒确认发送，核对仅选中群收到消息且 `/scrm` 回执精确更新。
- 预期结果：
  1. 双端 0 秒免登与单/群聊自动识别 100% 正常，无第三方 Cookie 阻断或误跳 `/login`，窄屏无折行溢出。
  2. 文字准确填入输入框、媒体与名片正常调起企微官方确认发送，降级图文卡封面清晰、免登预览页可正常查看。
  3. 企微到期模板卡片可直达落地页并闭环；高意向转私聊零误填大群社死；群发精准送达目标群且回执准确。
- 验证方式与证据：人工真机验收，保留手机端与 PC 端关键节点录屏/截图与验收签字记录。
- 清理：在测试企业微信内归档或清理测试客户群、测试活码与测试线索数据。

## 待确认与补齐事项

1. **开发阶段必须补齐的自动化测试缺口（交 T-01 ~ T-09 实施流程落实）**：
   - Feature 927 当前无专属测试代码，实施阶段须新增覆盖 `AC-01` ~ `AC-14` 与 `R4-P1-1` ~ `R4-P1-8` 的真机 PG 16（含 `TEST_RLS_DATABASE_URL` 非 superuser）+ Redis 7 集成测试与前端组件单测。
   - 必须同步复跑 930/928/944/946 既有真机集成测试回归，重点防 `is_friend` 与 `follow_wecom_userids_json` 改造破坏 930/928 既有好友同步与唤醒链路。
   - 确认实施阶段顺带采纳 `design_review.md` 第 4 轮 6 项 P2 建议（特别是 `R4-P2-1` 946 试跑返回值、`R4-P2-2` `LITE` 单店跨入口一致性、`R4-P2-5` `client.ts` 顺带注册 928 `wecom-nurture.ts`）。
2. **后续自动化验收所需本地环境前提**：
   - 本地真机 PostgreSQL 16（含 `TEST_DATABASE_URL` 与非 superuser `TEST_RLS_DATABASE_URL`）及 Redis 7（`TEST_REDIS_URL`）正常运行并完成 `0062_wecom_sidebar_and_groups.sql` 迁移。
   - `WECOM_PUBLIC_MEDIA_BASE_URL`、`WECOM_SIDEBAR_CNAME_TARGET`、`WECOM_SIDEBAR_STATE_SECRET`、`WECOM_PUBLIC_MEDIA_SECRET` 环境变量在测试与生产环境配置齐备（生产环境需确保 `WECOM_PUBLIC_MEDIA_BASE_URL` 为非 localhost 的合法 `https://` 域名）。
3. **发版前真实外网真机验收（`AC-15`）前提**：
   - 需提前准备已备案测试子域名（CNAME 指向预发网关）、网关层 `/WW_verify_*.txt` 与 `/api/v1/public/wecom-media/*` 优先反代配置、真实已认证测试企业微信及至少 2 台双端测试机。
4. **需求歧义确认**：
   - 无阻塞性业务歧义（PRD 二审与技术方案第 4 轮评审已全部拍板收敛）。
