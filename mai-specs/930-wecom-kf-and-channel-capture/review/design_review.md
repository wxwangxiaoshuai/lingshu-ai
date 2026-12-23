# 930 技术方案复评 · v1.4

**结论：设计增量通过，实施验证待完成。** 2026-12-23，基线 `7958738`。三位独立评审者在方案完成后分别核查故障恢复与计费、身份和权限边界、产品验收与原型。合并重复的互斥校验发现后，1 项 P0、7 项 P1 已完成设计修订及定向复核。此结论不覆盖未来实现和真实企微联调。

范围包含 [PRD v1.4](../spec/PRD.md) 的 BR-09/10、AC-09/10 及相关存量路径，[技术方案](../design/TECH_DESIGN.md) 第 2.3.7 节、[代码设计](../design/CODE_DESIGN.md) 增量、[交互原型](../spec/prototype/index.html#tags)。下列行号指本轮修订后位置。

| 编号 | 触发与影响 | 修订与复核依据 |
|---|---|---|
| R3-01 · P0 | 仅按会话入队，余额并发和重放可能重复推理、重复计费 | TECH_DESIGN.md:362、CODE_DESIGN.md:435–436,809。按轮次登记 ENRICH，非透支冻结、结果复用、未知对账。 |
| R3-02 · P1 | 慢回复占满并发，优先级不能抢占，欢迎语超窗 | TECH_DESIGN.md:31,263,358。独立欢迎队列和扫描，过期不发，入池独立继续。 |
| R3-03 · P1 | 好友先到或身份合并导致补打丢失 | TECH_DESIGN.md:363、CODE_DESIGN.md:810。双向检查、补扫、按关系派生唯一任务。 |
| R3-04 · P1 | 换绑企业或多跟进人误用单值身份 | TECH_DESIGN.md:119–125,363。连接复合键、实时核实成员关系，不确定即跳过。 |
| R3-05 · P1 | 福利或来源缺失造成残句，失效入口误发活动 | TECH_DESIGN.md:343–344、CODE_DESIGN.md:774–781。共用渲染、缺值删句、预审兜底与不可变回执。 |
| R3-06 · P1 | 多选改互斥、直接写规则绕开前端 | TECH_DESIGN.md:353–355、CODE_DESIGN.md:808。两种写入都检查有效范围，跨条件冲突运行时跳过。 |
| R3-07 · P1 | 多店店长能修改企业模板或关键词，本店福利反而不可编辑 | PRD.md:175,195，TECH_DESIGN.md:245–246，rules.js:24–30,60–61。区分企业设置与本店权限，修正原型插值后复核。 |
| R3-08 · P1 | 试测首个命中即返回，和生产匹配定义不一致 | TECH_DESIGN.md:348、rules.js:68–71。统一规范化、系统优先、列出全部匹配。 |

### 验证证据与边界

- Chrome 离线验证授权与多选、互斥冲突、撤销、福利修改与清空、历史回执、关键词试测及店长只读；1440、1024、390 像素下检查页面宽度。HTML 审阅页核对新增章节、导航锚点。仓库 `pnpm check:constraints` 通过。
- 保留一张持久任务表承接快照与重放，避免以缓存作为唯一凭据。试测无需新增服务或接口。首期打标只追加，已有互斥标签冲突交人工核对。
- 实施阶段由后端与测试负责人按 AC-05/06/09/10 运行真实 PG、Redis 并发与故障注入，检查冻结释放、任务恢复、跨店拒绝和数据清理。企微联调验证回调截止时间、成员可见性及标签写入。前端按双 UI 门禁另做实现级审计。没有在本轮将设计检查当成真机验收。

---

## 历史记录 · 以下结论仅适用于 v1.2.1

### Feature 930 技术方案评审报告（L4）

> **Feature**：930（企微官方接入、活码归因与微信客服 7×24 AI 自动承接）  
> **评审阶段**：技术方案评审（`my-review-design`）  
> **评审对象**：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)  
> **有效需求来源**：[PRD v1.2.1](../spec/PRD.md)（已通过二轮独立复评，并按 P0-8 方案 A 同步微调 CHG-05/UI-02）  
> **代码基线**：`main @ 7958738`  
> **风险分级**：**L4**（触发项：四档套餐配额与 `-50` 点应急透支计费边界、免登录企微官方回调验签与多租户路由隔离、微信客服 `service_state` 与 `sync_msg` 状态机、跨 944/946/980/976/932 联动及独立一级页面 `/scrm`）  
> **评审日期**：2026-12-23（首轮 + 二轮复评）  
> **总体结论**：**通过（可进入实施）** — 首轮检出的 **8 项 P0** 与 **8 项 P1** 已全部清零并通过 L4 三方独立复评；二轮复评新检出的 **3 项实施契约 P1**（`R2-P1-1 ~ R2-P1-3`）与 **5 项 P2** 已同步合入 `TECH_DESIGN.md` / `CODE_DESIGN.md` 闭合，当前 **0 P0 / 0 P1**。

---

## 1. 评审组织与覆盖矩阵（L4 三位独立评审者）

按 `.agents/rules/sdd-governance.md` 与 `risk-review.md` 契约，本次 L4 方案评审并行派发 3 位只读独立 `architecture-review` 评审者，随后由主审逐项复核源码证据并收敛裁决：

| 评审角色 | 实际执行者（会话 ID） | 核心审查职责 | 局部结论 |
|---|---|---|---|
| **独立评审者 A** | `architecture-review` (`a5bb831c-f92d-4e56-be09-ab43c48134e8`) | 业务契约一致性（PRD FR/CHG/BR/AC/INV）、跨域端口边界、双 UI 门禁（`lingshu-ui-ux` + `a2ui-patterns`） | 需要修改 |
| **独立评审者 B** | `architecture-review` (`94b4c1e6-7e84-461e-82c9-f5bcccdd06a5`) | 多租户隔离、免登录回调安全、并发竞态（防抖/游标/静音）、状态机与故障恢复 | 需要修改 |
| **独立评审者 C** | `architecture-review` (`af360863-0a09-4232-b279-50f87a7eebef`) | `-50` 应急透支计费闭环、底座复用真实性（Monorepo 依赖/969/956/946/932）、性能与规模、MVP 减法与测试可信度 | 需要修改 |
| **主审汇总裁决** | 主 Agent（本次会话） | 交叉核验 `credit-commit.service.ts`、`metering.service.ts`、`guard.service.ts`、`capability-hub/package.json`、`schema/lead.ts`、`lead-attribution-rule-sync.service.ts` 等真实源码并归并定级 | **需要修改** |

**本次肯定项（保持现状）**：
- 整体架构复用思路正确（不另建独立进程、复用 944 端口体系与 980 合规底座、零外挂合规双轨）。
- `/scrm` 三 Tab 轻工作台、居中 `Modal`（零 `Drawer`）、零紫色 Token、可读昵称主行（零裸 ID）、`TRIAL` 3 步交互沙箱及 `COPY-01~COPY-06` 文案整体符合 `lingshu-ui-ux` V4 规范。
- 9 张表零物理外键与激活 `corpId` 部分唯一索引的整体方向正确（需补齐 P1-5 中的单租户单活索引与部分查询索引）。

---

## 2. 关键发现与可执行修改清单

### 2.1 P0 阻断问题（必须修改并复评，否则禁止进入编码）

| 编号 | 来源 | 问题描述与源码证据 | 触发条件 / 反例与影响 | 最小可执行修正建议 |
|---|---|---|---|---|
| **P0-1** | A / B / C（主审已核验） | **计费 `-50` 尾差封顶击穿第三会计恒等式，且 978 聚合结算未透传 `capOverdraftAtLimit`、Hold 签名错配**<br>• `packages/core-domains/src/credit/credit-commit.service.ts:97-116`：`insertLedger` 写入 `deltaPoints: -input.actualPoints`；`packages/billing/src/domain/buckets.ts:335-338` 强校验 `totalRemainingPoints - overdraftPoints === Σledger.deltaPoints`。<br>• `packages/core-domains/src/catalog-pricing/metering.service.ts:334-348`：`settleAggregatedCommit` 未定义也未透传 `capOverdraftAtLimit`。<br>• `packages/core-domains/src/credit/credit-hold.service.ts:51-55`：方法名为 `holdCredits`（非 `tryHold`），必填 `meterKey`，余额不足抛 `AppError`；`CommitHoldInput` 在 `domain/credit.types.ts:194-200` 且必填 `costCnyMicros`。 | ① 余额 `-46` 预估 4 点、实耗 10 点，仅截断 `finalOverdraftDelta=4` 而 `deltaPoints` 仍写 `-10` → 账本永久差 6 点，每日 `credit.reconciliation` 持续报 `HIGH` 异常；② 978 未透传导致封顶失效直接穿仓 `-50`；③ 绕过 `MeteringService.estimateAndHold` 漏掉冻结/非活跃订阅拦截。 | 1. 930 统一走 `MeteringService.estimateAndHold`（登记父 `meterKey: 'wecom.kf_reply'`），`catch` 余额不足/账户冻结/只读冻结走转人工；<br>2. 扩展 `SettleAggregatedCommitInput` 与 `CommitHoldInput` 增加 `capOverdraftAtLimit?: boolean`，在 `metering.service.ts:334` 透传；<br>3. `credit-commit.service.ts` 触发封顶时，令 `chargedPoints = bucketDeductedSum + finalOverdraftDelta`，账本写 `deltaPoints: -chargedPoints`、`overdraftDelta: finalOverdraftDelta`，将 `rawActualPoints` 与 `platformAbsorbedPoints` 写入 `meta`（保持恒等式严格守恒）。 |
| **P0-2** | C（主审已核验） | **Monorepo 包依赖循环冲突**<br>• `packages/capability-hub/package.json:21` 与 `packages/kb/package.json:21` 均依赖 `@lingshu/core-domains`；<br>• `TECH_DESIGN.md` §1.1 / §2.3.1 / T5 计划在 `packages/core-domains/src/wecom` 内直接引用 969 `credential-cipher.ts`、`@lingshu/kb` 与 `@lingshu/model-runtime`。 | T5/T6 在 `core-domains` 中 `import` `@lingshu/capability-hub` 或 `@lingshu/kb`，pnpm / Turborepo 构建立即报循环依赖失败。 | 1. 将无业务依赖的纯工具 `credential-cipher.ts`（仅依赖 `node:crypto` 与 `@lingshu/shared`）下沉至 `@lingshu/shared`（`packages/capability-hub` 保留 re-export 兼容）；<br>2. 在 `packages/core-domains/src/wecom/ports.ts` 定义窄 Port（`WecomKbSearchPort`、`WecomModelPort`），由 `apps/api` / `apps/job-worker` 装配层注入。 |
| **P0-3** | A / B（主审已核验） | **980 合规 `WARN` 改写复检误用 `rewritten.passed` 致敏感词漏放，且漏判语义复核 `WARN`**<br>• `packages/compliance/src/guard.service.ts:357`：`passed: finalDecision !== 'BLOCK'`（残余 `WARN` 词时 `passed` 仍为 `true`）；<br>• `guard.service.ts:235-255`：`semanticReviewPort` 可将总 `decision` 升为 `WARN` 而 `fields` 全为 `PASS`；非首轮传 `aiDisclosureIncluded: false` 会每次触发 `compliance.check.flagged` 审计落库。<br>• `CODE_DESIGN.md` §4（L519-534）误用 `rewritten.passed` 与仅查 `fields`。 | AI 回复命中 `WARN` 级敏感词，自动改写后仍有 `WARN` 残留，因 `rewritten.passed === true` 被直接发给微信客户，违反 BR-05 / INV-05；同时非首轮正常回复持续写爆合规审计表。 | 1. 改写复检条件收紧为 **`rewritten.decision === 'PASS' && Boolean(rewritten.rewrittenText)`**；<br>2. 仅当 `checkRes.decision === 'WARN' && !hasContentRuleWarn && checkRes.aiDisclosureCheck?.decision === 'WARN' && checkRes.warnCount === 1 && checkRes.blockCount === 0` 时作为纯披露 `WARN` 放行，其余一律改写或转人工；<br>3. 已有 `session.aiDisclosureSent === true` 的后续轮次，`checkFields` 传 `aiDisclosureIncluded: true`。 |
| **P0-4** | B | **`sweepMuteExpiryBatch` 先调外部 `transKfServiceState(1)` 再验乐观锁，并发 `origin=5` 致“两头不接待”状态撕裂**<br>• `CODE_DESIGN.md` §3（L391-409）：扫描到期记录后先调企微 `trans(1)`，再以 `expectedMuteVersion` 更新本地；且 `for` 循环无系统锁与单条 `try/catch` 隔离。 | 扫描读出到期会话后、调 `trans(1)` 前 10ms，员工手机回复 `origin=5` 将静音顺延 2 小时（`muteVersion++`）；随后 `trans(1)` 成功把会话移出员工手机端，本地因版本冲突更新 0 行继续静音 → 客户消息掉黑洞 2 小时，违背 INV-02。 | 1. 扫描外层加系统锁 `withLock({ scope: 'system', resource: 'wecom:mute-expiry-sweep' })` 且单条 `try/catch` 隔离；<br>2. 调外部 `trans(1)` 前对单会话加短锁二次校验 `muteVersion` 与 `mutedUntil <= now`；<br>3. 若外部 `trans(1)` 成功后本地更新命中版本冲突（0 行），立刻查最新态：若仍为 `HUMAN_ACTIVE`/`PENDING_HUMAN`，置 `official_sync_pending = true` 并入队反向补偿切回 `3/2`。 |
| **P0-5** | B | **`handleDebouncedKfReply` 在 LLM 耗时与多条外发期间存在连发双回复、发送中途抢话与重试双发竞态**<br>• `CODE_DESIGN.md` §3（L282-343）与 `TECH_DESIGN.md` §2.1.2 流 B：步骤 2 释锁后 LLM 耗时数秒期间未复核 `debounceSeq`；多条发送未逐条校验 `muteVersion`；未定义 `repliedByDebounceSeq` 落库时机与外发禁重试策略。 | ① LLM 推理期间客户补发新消息，新旧任务对同批消息回复两次；② 发完第 1 条主文本后员工介入，第 2/3 条图/活码继续发出抢话；③ 第 2 条图超时触发 BullMQ 重试导致主文本双发。 | 1. 每条 `kf/send_msg` 前执行短事务复核 `hostState === 'AI_HOSTED' && !isMuted && muteVersion === snapshot.muteVersion`；主文本发前额外复核 Redis `currentSeq === expectedSeq`（不等则放弃外发，算力如实结算）；<br>2. 主文本发出后立即在短事务中落库出站消息、`window_sent_count += 1`、`ai_disclosure_sent = true` 及标记本批 `replied_by_debounce_seq = expectedSeq`，附发图/活码逐条 best-effort 发送；<br>3. `wecom.kf_debounce_reply` 明确 `attempts: 1`（或进入外发阶段后捕获 `UNKNOWN` 不重投）。 |
| **P0-6** | B | **`sync_msg` 锁未开启自动续期、固定 3 次退避抢锁漏拉消息与同批次 `origin=3/4/5` 乱序**<br>• `TECH_DESIGN.md` §2.1.2 失败恢复矩阵（固定 800ms×3 抢锁）；<br>• `packages/redis/src/lease.ts:64-97`：`autoRenew` 默认不开启。 | ① 持锁 Worker 耗时 5s，第 2s 新回调抢锁 2.4s 失败退出，新消息永久滞留；② `has_more=1` 超 30s 锁过期失权写回旧游标；③ 单页同时含 `M1(origin=3)` 与 1 秒后 `M2(origin=5)` 时误触发 AI 防抖。 | 1. `withLock` 显式传 `autoRenew: true, ttlMs: 30_000, maxDurationMs: 120_000`，每页前 `checkpoint('remote')`，游标更新行锁或 CAS `WHERE sync_cursor = oldCursor`；<br>2. 用 Redis 脏标记 `ls:{tenantId}:wecom:kf-sync-dirty:{openKfId}`（存最新 `token`）替代 3 次退避，持锁方循环末尾 `GETDEL` 补拉；<br>3. 单页消息按 `(send_time ASC, wecom_msg_id ASC)` 排序后，先处理 `origin=4` 与 `origin=5` 聚合静音态再决定是否入队防抖。 |
| **P0-7** | A / B（主审已核验） | **仓储目录违背 T1/T2 静态门禁，且 `lead-enrichment.service.ts` 与真实 944 DB Schema / `IdFactory` 错配**<br>• `scripts/constraints/tenant-isolation-rules.mjs:65-85, 204-206`：T1 禁 `@lingshu/db` 之外引 `drizzle-orm`，T2 仅审计 `packages/db/src/repositories/*.repository.ts`；<br>• `packages/db/src/schema/lead.ts:97-111`：`leadActivities` 真实列为 `activityType`、`actorId`（NOT NULL）、`actorName`（NOT NULL）、`summary`（NOT NULL）；`packages/shared/src/ids.ts:365` 为 `IdFactory.leadActivity()`；`LEAD_ACTIVITY_TYPES` 无 `'AI_ENRICHED'`；<br>• `TECH_DESIGN.md` T5 拟建 `packages/core-domains/src/wecom/repositories/*.ts`，`CODE_DESIGN.md` §2 在 `core-domains` 裸写 `tx.select/insert`。 | 直接触发 TypeScript 编译失败、PG `NOT NULL` 违约及 `pnpm check:constraints` T1/T2 门禁阻断。 | 1. 全部 `wecom` 仓储移至 `packages/db/src/repositories/wecom-*.repository.ts`（显式 `tx: TenantTx` + 必填 `tenantId`，跨租户 `*Platform` 强制 `tx: PlatformTx`）；<br>2. `lead-enrichment.service.ts` 接收 `LingShuDb` 并复用 `leadRepository.findByIdForUpdate` / `createActivity`，零引入 `drizzle-orm`；补齐 `actorId`/`actorName`/`summary`，复用 `activityType: 'NOTE'`（或在 T1 显式登记新枚举）。 |
| **P0-8** | A | **`sys_wecom` 写确认卡缺执行入参且无服务端终态持久化，违反 A2UI 防复活硬约束**<br>• `CODE_DESIGN.md` §5（L534-558）：`WecomCodeConfirmCardPropsSchema` 缺 `kfAccountId`/`servicerWecomUserIds`，两张写确认卡仅靠前端内存 `state` 无刷新终态；<br>• `TECH_DESIGN.md` T9 一边走 `DIRECT_API`，一边修改专用于 `HITL_DECISION` 的 `system-pack-governance.ts`；<br>• 违反 `a2ui-patterns.md §5.1/§5.2`（必须覆盖 4 态 + 刷新回放终态防复活）。 | 点击「确认创建活码」因缺必需参数报错；即使补齐参数执行成功，刷新页面后卡片仍回放 `PENDING`，二次点击向企微重复创建活码。 | **已由负责人拍板采用方案 A（2026-12-23）**：<br>• **方案 A（减法复用，已选定）**：3 个写工具统一对齐既有 `system-pack-governance.ts` + `HITL_DECISION`（补 `approvalId`、`canDecide`、`HitlApprovalResolvedStateSchema`），同步微调 PRD `CHG-05` / `UI-02`（移除 `A2UI_DIRECT_API_KEYS` 3 个直调键，改走 `HITL_DECISION`），从 T9 移除 `useWorkbenchController.ts` 的 3 个 `directApiHandlers`。 |

---

### 2.2 P1 重要问题（实施前应同步修正方案）

| 编号 | 来源 | 问题与证据 | 影响 | 最小可执行修正建议 |
|---|---|---|---|---|
| **P1-1** | C | **多模态解析（图片/ASR）排在父 Hold 之前**<br>`CODE_DESIGN.md` §3 先调 956 图片/ASR 再父 Hold；`packages/model-runtime/src/adapters/model-billing.adapter.ts:116-125` 独立调用默认 `allowOverdraft: false`。 | 透支态（如余额 `-10`）收到图片/`.amr` 语音直接报余额不足失败；且拆成多笔流水违背 978 聚合结算与“逾额预校验最前置”铁律。 | 先做纯文本 L0 词拦截与本地 `ffmpeg` 转码 → **首次调 956 模型前**完成父 `estimateAndHold`（按文本/多模态量化估算）→ 所有子调用挂 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }` → 终态单笔 `settleAggregatedCommit`；意向抽取前读 PG 真源 `creditQueryPort.getAccountSummary(ctx).signedNetAvailablePoints > 0`。 |
| **P1-2** | A / B / C | **`wecom.contact_welcome` 20 秒硬窗与重负载共享 5 并发 `async_workload`，且并发 `unionid` 写冲突**<br>`apps/job-worker/src/worker-app.ts:1388` `ASYNC_WORKLOAD` 仅 `concurrency: 5`（承载长耗时 PDF/素材任务）；`CODE_DESIGN.md` §1 `wecom_contact_identities` 缺 `ON CONFLICT` 与外键部分唯一索引。 | PDF 解析占满 5 槽导致 20 秒 `welcome_code` 过期失效；加好友与客服消息并发插同 `unionid` 撞 `23505` 丢欢迎语；`pendingTagSync` 无原子抢占易重复打标。 | 1. 新增独立轻量队列 `wecom_realtime`（`concurrency: 10`，参照 `viral_media_render`）隔离 20s 欢迎语与实时客服；<br>2. 欢迎语链路先按 `state` 查模板发 `send_welcome_msg` 保 20 秒窗，再收敛入池；<br>3. `wecom_contact_identities` 用 `ON CONFLICT DO UPDATE` + 补 `(tenant_id, kf_external_userid)` / `(tenant_id, contact_external_userid)` 部分唯一索引；`pendingTagSync` 用 `UPDATE ... WHERE pending_tag_sync = true RETURNING id` 原子抢占。 |
| **P1-3** | A | **CHG-02 931 追爆绑定 930 暗号触发 409 冲突，且漏改 `packages/shared/src/viral.ts` 与 `viral-publish.service.ts`**<br>`packages/shared/src/viral.ts:411-432` `.strict()` 拒收 `wecomChannelEntryId`；`viral-publish.service.ts:101-120` 重复写入同一暗号会撞 944 `409 ATTRIBUTION_RULE_CONFLICT`。 | 931→930→944 归因闭环断裂；934 `geo-anchor.service.ts` 亦未明确透传与校验 `wecomKfUrl`。 | 在 `UpdateViralDraftBodySchema` 补可选 `wecomChannelEntryId`；`viral-publish.service.ts` 识别绑定 930 规则时校验有效后直接复用不重插；934 显式透传 `wecomChannelEntryId` / `wecomKfUrl` 并校验 `https://work.weixin.qq.com/` 白名单。 |
| **P1-4** | A（主审已核验） | **CHG-04 `lead-attribution-rule-sync.service.ts` 漏改 `WECOM_PRIVATE` 映射与冲突抛错**<br>`lead-attribution-rule-sync.service.ts:12-56` 未处理 `WECOM_PRIVATE`，会错标 `GEO_SYNDICATE_CONTENT` / `GEO 归因 · ` 且静默吞掉重复暗号冲突。 | 944 归因数据错类与静默丢归因。 | 补齐 `WECOM_PRIVATE` 分支：`sourceObjectType = 'WECOM_CHANNEL_ENTRY'`、`prefix = '企微私域 · '`、冲突抛 `409 ATTRIBUTION_RULE_CONFLICT` 并透传 `defaultPromisedOffer`。 |
| **P1-5** | B | **`wecom_connections` 缺单租户单活索引、跨租户 `corpId` 未 `withSavepoint` 捕获、解绑未清 Redis Token 缓存**<br>`CODE_DESIGN.md` §1 仅 `corp_id` 唯一；未定义解绑清缓存与 `PlatformTx` 最小列集反查。 | 同租户并发双活连接；跨租户抢占 `corpId` 致 `25P02`；解绑后在途任务仍拿缓存 Token 调企微接口（违背规则 08）。 | 增加 `UNIQUE (tenant_id) WHERE status='ACTIVE' AND deleted_at IS NULL`；绑定在 `withSavepoint` 捕获 `23505` 转 `AppError.conflict`；Webhook 反查效仿 `orderRepository.lookupTxRouteByOutTradeNo` 仅返回最小列集；解绑/换配置主动 `DEL` Token 缓存。 |
| **P1-6** | A | **多店租户下租户级配置与会话写接口门店越权缺口（BR-08）**<br>`TECH_DESIGN.md` §2.1.3 中 `kf-accounts/:id`、`members/:id/bind`、`rules/welcome` 等未限制多店 `store_manager`；`/takeover` 与 `/handback` 未明确校验门店归属；`assertWecomConnectionManagePermission` 未叠加 `assertPermission`。 | 多店店长可篡改全企业客服默认门店/欢迎语截流他店线索；运营可越权操作他店会话。 | 多店租户将所有租户级配置写接口统一收口至 `tenant_owner`（单店放开 `store_manager`）并前置 `assertPermission`；`/takeover`、`/handback` 与 `sys_wecom_prepare_handback` 校验非老板仅限操作本门店会话。 |
| **P1-7** | B / C | **静音扫描索引前导列错位与无分页、`service_state_retry` 补偿竞态、5 条窗口与未回复消息索引缺口**<br>• `wecom_sessions` 索引 `(tenant_id, muted_until)` 对跨租户扫表不友好；`sweepMuteExpiryBatch` 无 `LIMIT` 与有界并发；<br>• `service_state_retry` 按历史入参重试会覆盖已交回 AI 的会话；<br>• 5 条窗口计数缺会话锁；`wecom_messages` 缺未回复部分索引且图片下载无上限。 | 高峰期扫表拖垮 `system_maintenance`；补偿任务反切状态；并发超发第 6 条；大原图拉爆 Worker 内存。 | 索引改为 `(muted_until, id) WHERE muted_until IS NOT NULL` + `LIMIT 100` + 有界并发（5）+ 单请求 ≤5s 超时；补偿任务查当前 `host_state` + `mute_version` 实时推导方向；会话外发加短锁或条件更新 `WHERE window_sent_count < 5`；`wecom_messages` 建部分索引 `(tenant_id, session_id, sent_at ASC) WHERE origin = 3 AND replied_by_debounce_seq IS NULL`（单批最多 10 条），图片下载限 `5MB`。 |
| **P1-8** | C | **底座复用接口名、932 后台无人值守鉴权与 `ffmpeg` 沙箱参数缺口**<br>• 946 真实函数为 `pushLeadBroadcastAlertsInTx`（`lead-broadcast-helper.ts:68`，非 `fanoutBroadcastInTx`）；<br>• `assets/distribution.ts:87,111` 的 `searchAssetsForAgent` 强制 `verifyActor` 校验在职 `userId` 且不含图片流；<br>• `CODE_DESIGN.md` §3 `ffmpeg` 遗漏 `viral-video-render.handler.ts:116-121` 的沙箱参数。 | 后台无真人 `userId` 调 932 直接 403；恶意 `.amr` 缺协议/内存/强杀保护。 | 修正函数名为 `pushLeadBroadcastAlertsInTx`；明确 `job-worker` 调 932 的系统只读检索口（或合法在职 `userId`）及 `assetId → COS → media/upload → kf/send_msg` 链路；`ffmpeg` 补齐 `-protocol_whitelist file -threads 1 -max_alloc 134217728` 与 `killSignal: 'SIGKILL'`。 |

---

### 2.3 P2 建议与 MVP 减法（可随修订顺手完善）

1. **P2-1（SSOT 与深链细节）**：`packages/shared/src/system-capability-pack.ts` 的 `DEFAULT_PAGE_QUERY` 补齐 `scrm_hosting`/`scrm_codes`/`scrm_settings` 默认 `tab`；`WecomPlanEntitlementsSchema` 与 `Geo`/`Viral` 同构定义在 `packages/shared/src/wecom.ts` 并由 `@lingshu/billing` re-export；`WecomDailyBriefCardPropsSchema.deepLinkPath` 改为 `z.string().refine(isAllowedMerchantPath)`。
2. **P2-2（MVP 减法建议，可选）**：`wecom_tag_mappings` 为租户级低频配置（通常 < 20 条），可考虑收敛为 `wecom_connections.tag_mappings_json`，减少 1 张表及对应迁移/RLS/仓储样板（若保留独立表亦可，不阻断）。
3. **P2-3（意向降级边界说明）**：`leads.intentLevel` 默认值为 `'B'`，`lead-enrichment.service.ts` 纯单调递增保护了人工高意向，但也使 AI 无法将默认 `B` 级纯咨询标为 `C`——建议在设计中明确“首期只升不降”或仅在无 `USER` 人工改意向记录时允许 `B→C`。

---

## 3. 待验证假设与业务测试缺口（回传编排者）

### 3.1 编码前/联调期需核实的假设
1. **956 图片入参格式与 SSRF 放行**：核实 `packages/model-runtime` 下游驱动（OpenAI / DashScope / Volcengine）对 `ChatContentPartImage` 传 `data:image/...;base64,...` 还是 COS `signedUrl` 的兼容性与 `ssrf-guard.ts` 行为。
2. **企微 `access_token` 作用域**：确认自建应用是否需同时兼容独立「微信客服 Secret」（`encrypted_credentials` 可选 `kfSecret` 字段）以及 `kf/service_state/trans(1)` 在官方已为 `4` 时的真实错误码映射。

### 3.2 业务测试计划缺口（建议后续在 `my-create-test-plan` 补齐）
在 `TECH_DESIGN.md` 既有测试缺口基础上，L4 评审新增以下 **4 项高危反例**，须纳入真机 PG 16 + Redis 7 集成测试：
1. **尾差封顶 + 会计恒等式对账**：余额 `-46` 预估 4 点、实耗 10 点（`platformAbsorbedPoints = 6`）后，调用 `creditService.reconcileAccount` 断言 `invariantsOk === true`、`overdraftPoints === 50`，再充值 100 点断言可用余额精确为 `50`。
2. **透支态多模态闭环**：余额 `-10` 时客户发送图片 / `.amr` 语音，验证经父 `estimateAndHold` + `AGGREGATE_TO_PARENT` + `settleAggregatedCommit` 完整成功且不误转人工。
3. **静音到期扫描并发撕裂与故障隔离**：模拟扫描期间并发 `origin=5` 顺延静音验证反向补偿切回 `3/2`，并验证超批 `LIMIT 100` 与单条外部失败不阻断同批其他租户。
4. **后台无人值守 932 检索与 980 `WARN` 残留拦截**：验证 `job-worker` 调 932 实拍图无 403 拦截；验证 980 改写后残留 `WARN` 词被严格拦下转人工而非误放。

---

## 4. 变更与处置分类总结

- **本次必须修改（阻断实施）**：P0-1 ~ P0-8（全部 8 项；其中 **P0-8** 已由负责人拍板采用 **方案 A：`HITL_DECISION` + `system-pack-governance.ts`**，修订时同步微调 PRD `CHG-05` / `UI-02`）。
- **建议同步修订（随本轮修改一并合入）**：P1-1 ~ P1-8。
- **可延后或可选减法**：P2-1 ~ P2-3。
- **保持现状**：PRD 业务闭环、`/scrm` 三 Tab 与原型布局、`TRIAL` 沙箱、零物理外键与激活 `corpId` 唯一路由大方向。

---

## 5. 二轮独立复评记录与最终放行结论（2026-12-23）

### 5.1 二轮 L4 三位独立评审者组织与结论

针对首轮全部 8 项 P0、8 项 P1 修订及 `PRD v1.2.1`（P0-8 方案 A 微调），主审再次并行派发 3 位只读独立 `architecture-review` 评审者进行源码级反证复审：

| 评审角色 | 实际执行者（会话 ID） | 核心复审范围 | 局部结论 |
|---|---|---|---|
| **二轮独立评审者 A** | `architecture-review` (`0be45a0f-67ba-4906-8954-d845d77eba5d`) | P0-3、P0-7、P0-8（方案 A）、P1-3、P1-4、P1-6 及双 UI 门禁 | **通过**（0 P0 / 0 P1，2 项 P2） |
| **二轮独立评审者 B** | `architecture-review` (`a88003d3-445d-4802-a85b-6b9b042b7553`) | P0-4、P0-5、P0-6、P1-2、P1-5、P1-7 及并发/租户隔离反证 | **有条件通过**（0 P0，2 项代码示意 P1，1 项 P2） |
| **二轮独立评审者 C** | `architecture-review` (`43577098-86d0-47fa-a3e5-78946d22c71d`) | P0-1、P0-2、P1-1、P1-8 及计费对账/包依赖反证 | **有条件通过**（0 P0，1 项导出边界 P1，2 项 P2） |
| **主审汇总裁决** | 主 Agent（本次会话） | 确认首轮 8 P0 / 8 P1 全部清零，将二轮 3 项实施契约 P1 及 P2 对齐同步落盘至 `TECH_DESIGN.md` 与 `CODE_DESIGN.md` | **通过（0 P0 / 0 P1，放行实施）** |

### 5.2 首轮发现清零复核摘要

- **P0-1 ~ P0-8**：全部 8 项经三位独立评审者对照真实源码复核确认**已清零**（其中 P0-1 经 `buckets.ts:335-338` 与 `credit-commit.service.ts:33-36` 验算第三会计恒等式严格守恒且不破坏幂等重放；P0-8 已按方案 A 全链对齐 `PRD v1.2.1` + `system-pack-governance.ts` `HITL_DECISION` 4 态防刷新复活）。
- **P1-1 ~ P1-8**：全部 8 项经复核确认**已清零**（独立队列 `wecom_realtime(c=10)`、多模态纳入父 Hold、931 `viral-publish.service.ts` 复用规则防 409、944 `WECOM_PRIVATE` 补齐、单租户单活索引与 `withSavepoint`、多店租户级配置权限收口、静音扫表分页/实时态推导、`pushLeadBroadcastAlertsInTx` 与 `ffmpeg` 全沙箱参数）。

### 5.3 二轮新检出实施契约 P1 与即时闭合记录

| 编号 | 来源 | 问题摘要与源码证据 | 闭合状态与落盘位置 |
|---|---|---|---|
| **R2-P1-1** | 评审者 B | `CODE_DESIGN.md` §3 `syncWecomKfMessages` 误将 `withLock` 当布尔返回（真实源码 `packages/redis/src/lock.ts:13-40` 需传 `target` 且抢锁失败直接 `throw 409`），且 `getdel → release` 间存在 Lost Wakeup 竞态。 | **已闭合**：`CODE_DESIGN.md` §3 已改用 `deps.lock.acquire({ target })`，并在 `finally { await lease.release(); }` **释放锁之后**复检 `dirtyKey` 补投任务；`sweepMuteExpiryBatch` 同步开启 `autoRenew: true`。 |
| **R2-P1-2** | 评审者 B | `CODE_DESIGN.md` §3 多处直接将裸 `deps.db` 传入仓储方法，违背 `packages/db/src/client.ts:116-198` 运行时租户守卫与 T2 门禁。 | **已闭合**：`CODE_DESIGN.md` §3 全部 `*Platform` 调用已包裹 `withPlatformAdminTransaction(deps.db, (tx) => ...)`，全部租户调用包裹 `withTenantTransaction(deps.db, tenantId, (tx) => ...)`。 |
| **R2-P1-3** | 评审者 C | `credential-cipher.ts` 下沉至 `@lingshu/shared` 后含 `node:crypto`，若从 `packages/shared/src/index.ts` 导出将污染 `apps/web-merchant` / `apps/web-admin` Vite 浏览器打包。 | **已闭合**：`TECH_DESIGN.md` §1.1 与 T1 明确仅经 `packages/shared/package.json` 独立 subpath `"./credential-cipher"` 导出，严禁从 `index.ts` 导出。 |

> 同步落盘的二轮 P2 对齐项：① `lead-enrichment.service.ts` 直接复用 `leadRepository.updateById`（不新增仓储方法）；② `approvalId` 校验对齐 `z.string().startsWith('hitl_')`，`sys_wecom_prepare_channel_code` 单权限声明 `requiredPermission: 'connector.manage'`；③ `credit-commit.service.ts` 首次返回体 `overdraftDelta` 同步改为 `finalOverdraftDelta`；④ T7 变更清单纳入 `packages/core-domains/src/assets/distribution.ts` 新增 `searchAssetsForSystem` 只读口。

### 5.4 最终结论

**通过**。Feature 930 技术方案（`TECH_DESIGN.md` + `CODE_DESIGN.md` + `TECH_DESIGN.html`）与 `PRD v1.2.1` 契约完全一致，L4 风险级全部 P0 / P1 清零，可进入开发实施（`my-implement-code`）或测试计划编制（`my-create-test-plan`）。
