# 业务测试计划

[返回需求简报](../BRIEF.md)

## 范围与依据

- **目标 Feature**：`933-geo-syndicate-extended-channels`（其余内容渠道桌面端自动发布扩展与全行业 GEO 增长闭环）
- **风险分级与阶段**：**L4**（Profile：`standard`；当前 Phase：`draft`；代码基线：`main@a4d8541`）。本次任务**仅规划业务测试计划**，不执行测试命令、不启动服务或浏览器、不修改生产代码与上游规格，按模板省略「执行结果」章节。
- **有效需求与设计真源**：
  - 需求与验收真源：[spec/PRD.md](../spec/PRD.md)（`FR-01`~`FR-11`、`FR-C01`~`FR-C04`、`UI-01`~`UI-05`、`BR-01`~`BR-07`、`NFR-01`~`NFR-05`、`AC-01`~`AC-07`）
  - 已通过 R3 复评的技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design/CODE_DESIGN.md](../design/CODE_DESIGN.md)
  - L4 三人独立设计评审与复评记录：[review/design_review.md](../review/design_review.md)
- **L4 核心业务不变量与专项映射**：
  - **INV-01（计费与权限防线）**：最前置动态余额预检、紧余额并发 402、`TRIAL` `PLATFORM_WAIVED` 豁免与配额回滚、`PRO/ENTERPRISE` 多词批量、桌面端 0 积分 → `TC-02`、`TC-03`
  - **INV-02（行业合规与反导流硬闸门）**：离线 TTF 非空像素渲染、小红书/抖音反导流混淆变体硬拦截、先合规后生图、工作台/精修/临发前二次复检 → `TC-01`、`TC-04`
  - **INV-03（两级行业 SSOT 与存量零破坏）**：8 大类 + 19 细分赛道、`0052` 迁移冲突合并、`/settings/company` 仅老板可改与 SSR 缓存即时失效 → `TC-09`
  - **INV-04（桌面端幂等、场景隔离与故障恢复）**：设备跨场景下载 403、错峰取消重排与扫表补偿、审核中二次回查阶梯推进、4 渠道双模式/`NEED_HUMAN`/离线队列/本地去重/`finally` 清零 → `TC-05`、`TC-06`、`TC-07`、`TC-10`
  - **INV-05（多租户隔离与图谱零泄密）**：全平台内容 ID 归一化与探针幂等重算、名片页引用统计、`FORCE RLS` 跨租户隔离、管理端两级图谱零泄密与双 UI 门禁 → `TC-08`、`TC-11`、`TC-12`

## 已有测试覆盖

> 说明：933 当前处于实施前阶段（`main@a4d8541`），下表引用的均为仓库中 **934/935/980/基础底座的已有旧基线测试**，仅证明历史底座存在回归入口，**不代表 933 新增能力已实现或已通过**。所有 933 增量测试均须在实施阶段（T1~T9）补齐并在真实 PG 16 + Redis 7 环境下验证。

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分（933 开发补测与业务验收缺口） |
|---|---|---|---|
| GEO 三明治主链路与 934 寄生分发（`AC-01`~`AC-06` 基线） | [apps/api/src/modules/geo/geo-sandwich.pg-redis.integration.test.ts](../../../apps/api/src/modules/geo/geo-sandwich.pg-redis.integration.test.ts) | 已有旧基线集成测试（未在本次规划执行）：覆盖 934 首诊、980 基础合规、名片上线并发、SSR/301/410 缓存失效、单槽位接力与 `sys_geo` 剪枝 | 缺 933 全部新链路：一稿多态 `batch-generate`、紧余额并发 402、`TRIAL` `PLATFORM_WAIVED`、多词批量与竞品跟写、`batch-dispatch` 单渠道隔离、错峰取消重排、二次回查与探针幂等重算（见 `TC-02`~`TC-09`） |
| GEO 领域纯函数与共享契约（`FR-01`、`FR-02`、`FR-10`、`FR-C01`） | [packages/core-domains/src/geo/domain/geo-domain.test.ts](../../../packages/core-domains/src/geo/domain/geo-domain.test.ts)、[packages/shared/src/geo.test.ts](../../../packages/shared/src/geo.test.ts)、[packages/db/src/geo-schema.test.ts](../../../packages/db/src/geo-schema.test.ts) | 已有旧基线单测（未执行）：覆盖 934 索引策略、XSS 转义、slug、A2UI 3 张旧卡 Schema 及 9 张租户表 RLS 注册 | 缺 `TENANT_SUB_INDUSTRIES` 父子校验与旧码归一化、`GeoIndustryPlaybookRegistry` 三级回退链、`extractCanonicalContentKey`（含百家号/公众号/头条短链）、`geo-infocard-layout` 折行、`GeoMultiSyndicateCardPropsSchema` 及 `0052` 迁移冲突合并测试（见 `TC-01`、`TC-08`、`TC-09`） |
| `@lingshu/model-runtime` 计费管线与 Hold/Commit/Release（`BR-01`） | [packages/model-runtime/src/core/runtime-pipeline.test.ts](../../../packages/model-runtime/src/core/runtime-pipeline.test.ts) | 已有旧基线单测（未执行）：覆盖主备切换 `forceCancel`、JSON L3 二次纠错累加 Token、备模型 `BILLING_INSUFFICIENT_CREDITS` 终止及 `tn_platform` `COST_ONLY` | 缺 933 新增 `SubCallBillingContext.mode === 'PLATFORM_WAIVED'` 豁免路径单测，以及与 `GeoSyndicateService` 联动的真实 `model-runtime` 紧余额并发 402 真机集成测试（见 `TC-02`、`TC-03`） |
| 980 合规检查、归一化与二次改写（`FR-07`、`BR-02`） | [packages/compliance/src/compliance.test.ts](../../../packages/compliance/src/compliance.test.ts)、[apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts](../../../apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts) | 已有旧基线单测/集成测试（未执行）：覆盖 `normalizeWithIndexMap` 插空/零宽/全角 DFA、重叠区间归并与 Tier 1/Tier 2 改写复检 | 缺 `packages/compliance/src/domain/anti-diversion.ts` 反导流双路扫描单测（谐音/拆字/插空/全角/座机 400/短链/精确 `[start, end]`）、`ComplianceGuardService` 内聚触发测试，以及工作台 `compliance_rewrite` 透传 `channel`/`industry` 二次复检测试（见 `TC-04`） |
| 文件场景策略与设备端预签名下载（`FR-04`、`BR-04`） | [packages/core-domains/src/file/file-scene-policy.test.ts](../../../packages/core-domains/src/file/file-scene-policy.test.ts)、[apps/api/src/modules/desktop/desktop.pg-redis.integration.test.ts](../../../apps/api/src/modules/desktop/desktop.pg-redis.integration.test.ts) | 已有旧基线单测/集成测试（未执行）：覆盖 `SERVER_ONLY`/`requiredPermissions` 校验、桌面端配对/槽位配额/跨实例派发与解绑强踢 | 缺 `geo/infocards`（`SERVER_ONLY`）与 `geo/syndicate_media`（`CLIENT_PRESIGN`）策略注册单测，以及 `/api/v1/public/desktop/executions/:id/files/:fileId/presign-download` 跨设备/跨租户/跨场景 403 真机集成测试（见 `TC-05`） |
| 935 桌面端驱动、离线与过期清理（`FR-05`、`FR-06`、`FR-08`、`BR-04`） | [apps/desktop-agent/src/drivers/geo-drivers.test.ts](../../../apps/desktop-agent/src/drivers/geo-drivers.test.ts)、[apps/job-worker/src/handlers/desktop-sweeper.pg-redis.integration.test.ts](../../../apps/job-worker/src/handlers/desktop-sweeper.pg-redis.integration.test.ts) | 已有旧基线单测/集成测试（未执行）：覆盖 934 的 5 个旧驱动（含公众号 `NEED_HUMAN`）及桌面端任务扫表基础逻辑 | 缺 933 的 4 个发布驱动 + 2 个 `backfill_url` 回查驱动单测、`slot-manager` 同步 `acceptDispatch` 本地 24h 去重与 `runPromise` `finally` 清空 `execTempDir` 单测、以及 `geo.syndicate-schedule-sweep` 错峰扫表补偿集成测试（见 `TC-06`、`TC-07`、`TC-10`） |
| 前端 UI 规范、工作台 A2UI 与管理端图谱（`UI-01`~`UI-05`、`AC-07`） | `pnpm check:constraints`（全仓静态门禁）；暂无 933 专属前端组件测试 | 静态门禁覆盖 U1–U8 / T1–T4 规则，但尚未针对 933 新路由与新卡片执行 | 需补 `geo_multi_syndicate` `HITL_DECISION` 交互验证、`/settings/company`、`/growth/geo` `DataTable` 7 渠道看板、管理端两级图谱下钻，以及 `web-design-guidelines` 离线逐行审计（见 `TC-12`） |

## 待验业务用例

### TC-01：[专项 1] 无图 3:4 干货信息卡离线 TTF 渲染、非空像素断言与字体缺失边界

- **关联需求**：`FR-04`、`NFR-01`、`AC-03`；[TECH_DESIGN §2.3.3](../design/TECH_DESIGN.md#233-34-干货信息卡无图兜底渲染引擎p0-1)、[CODE_DESIGN §2.4](../design/CODE_DESIGN.md#24-34-干货信息卡纯函数排版--infra-渲染适配器p0-1)
- **前提与数据**：
  - 环境：真实 Node 24 + `@resvg/resvg-js` 运行环境（须在**无宿主机中文字体**的 Linux CI 容器或 `loadSystemFonts: false` 隔离环境下验证，且断网/无外网出口防 SSRF）；
  - 资产：`packages/core-domains/assets/fonts/` 存在官方未裁剪 `HarmonyOS_Sans_SC_Regular.ttf` 与 `HarmonyOS_Sans_SC_Bold.ttf`；
  - 输入夹具：包含中英文混排、标点、数字、XML 特殊字符（`<>&"'`）与超长卖点（> 40 字）的 3~4 页 `InfoCardSlide` 结构化事实；另准备一组指向空目录的 `GEO_INFOCARD_FONT_DIR` 负例。
- **操作步骤**：
  1. **正常渲染**：通过 `createResvgInfoCardRenderer()`（默认 `import.meta.url` 解析）渲染 3~4 张 `InfoCardSlide` 为 PNG Buffer，并经 `fileService.ingestServerStream` 落盘至 `geo/infocards` 场景。
  2. **像素与布局断言**：使用无损 PNG 解码读取每张输出图的宽高、字节数、文字区（标题 `y∈[72,204]` 与要点卡片区 `y∈[220,1080]`）非背景色像素占比，并与同等卡片结构但清空文字的基线图做像素差值比对；同时检查长句折行后文字未超出卡片右边界 `x=828`。
  3. **性能边界**：连续渲染 10 组 4 张图集统计耗时 P95。
  4. **失败边界**：将 `GEO_INFOCARD_FONT_DIR` 指向不存在 `.ttf`（或仅含 `.woff2`）的目录，重新初始化渲染器。
  5. **安全边界**：在 `InfoCardSlide` 文本中注入 `<image href="http://169.254.169.254/latest/meta-data/"/>` 与 `<script>` 字符串，执行渲染。
- **预期结果**：
  1. 输出 3~4 张合法 PNG（魔数 `89 50 4E 47`），严格为 `900×1200`（3:4），单张体积 `≤ 800KB`，4 张整组渲染耗时 `P95 ≤ 3s`（`NFR-01`）；成功入库 `geo/infocards`（`SERVER_ONLY`）并返回有序 `mediaFileIds`。
  2. 文字区域与无文字基线图存在显著非背景深色像素（`#0F172A` 等文本色像素占比达到合理阈值，且渲染相同字数 ASCII 与中文样本均非全白/非重复固定矩形豆腐块）；超长卖点自动降字号至 `26px` 并通过 `<tspan>` 多行折行，无右边界溢出。
  3. 字体目录缺失 `.ttf` 或仅有 `.woff2` 时，初始化阶段直接抛出 `GEO_INFOCARD_FONT_MISSING` 错误阻断，严禁静默回退系统字体或发起外网下载。
  4. XML 注入文本被 `escapeXml` 原样转义为普通字符渲染，SVG 中零 `<image href>` 外链节点，无任何外部网络请求。
- **验证方式与证据**：`packages/core-domains` 自动化单测 + 真机 COS/Mock 存储集成测试；保留渲染耗时统计、单张 PNG 体积、像素差值断言日志及 1 组人工抽检预览图（确认中文清晰无豆腐块）。
- **清理**：`afterAll` 删除测试租户在 `files` 表中的记录及对应 `geo/infocards` 存储对象，恢复环境变量 `GEO_INFOCARD_FONT_DIR`。

---

### TC-02：[专项 2A] 正式套餐最前置动态余额预检、紧余额并发 402 防穿仓与幂等重放

- **关联需求**：`FR-03`、`BR-01`、`NFR-02`、`AC-02`；[TECH_DESIGN §2.3.2](../design/TECH_DESIGN.md#232-一稿多态真实模型改写多词批量与积分结算p0-3-p0-5-p1-6)、[CODE_DESIGN §3.1](../design/CODE_DESIGN.md#31-一稿多态真实模型改写支持多词批量与竞品跟写p0-2-p0-3-p0-5-p1-6)
- **前提与数据**：
  - 环境：真实 PG 16 + Redis 7 + 真实 `@lingshu/model-runtime` 计费管线（禁用 `GEO_REWRITE_MOCK`，仅在 Provider HTTP 层可控桩返回固定 Token 用量或模拟超时）；
  - 账号与租户：`LITE` 套餐活跃租户 `T_LITE`（老板 `tenant_owner`），预设 1 个已确认意图词 `kw_1`，目标 3 渠道 `['ZHIHU', 'XIAOHONGSHU', 'TOUTIAO']`；
  - 积分账户夹具：
    - 场景 A（充足）：可用积分 = `maxHoldPerVariant × 10`；
    - 场景 B（不足）：可用积分 = `Math.ceil(3 × maxHoldPerVariant × 1.3) - 1`；
    - 场景 C（紧余额并发）：可用积分刚好够 1 次 3 渠道批次（`Math.ceil(3 × maxHoldPerVariant × 1.3)`），不足 2 次批次；
    - 场景 D（冻结/暂停桶）：积分余额充足但账户状态为 `FROZEN` 或挂起订阅 `SUSPENDED`。
- **操作步骤**：
  1. **不足快速拦截（场景 B）**：调用 `POST /api/v1/merchant/geo/syndicate/batch-generate`，传入 `idempotencyKey = 'idem_b'`。
  2. **冻结/停服拦截（场景 D）**：分别在积分账户 `FROZEN` 与订阅 `SUSPENDED` 下调用 `batch-generate`。
  3. **紧余额并发防穿仓（场景 C）**：使用两个不同 `idempotencyKey`（`idem_c1`、`idem_c2`）并发发起两次 3 渠道 `batch-generate` 请求。
  4. **单渠道超时容错与幂等补跑（场景 A）**：配置 `TOUTIAO` 渠道模型调用超时失败，其余 2 渠道成功，以 `idempotencyKey = 'idem_a'` 调用 `batch-generate`；随后恢复 `TOUTIAO` 正常，以**相同 `idem_a` 和相同参数（渠道顺序打乱）**重放；再以**相同 `idem_a` 但追加 `SOHU` 渠道（同键异参）**重放。
- **预期结果**：
  1. 场景 B：最前置只读预检立即返回 `402 BILLING_INSUFFICIENT_CREDITS`（文案对齐 `COPY-02`）；**0 次模型调用、0 条 Hold/Commit 账本、0 条 `geo_syndicate_contents` 草稿、不创建 `hitl_approvals`**。
  2. 场景 D：积分账户 `FROZEN` 返回 `402`/冻结错误且 0 扣费；订阅 `SUSPENDED` 返回 `403 SUBSCRIPTION_NOT_ACTIVE`。
  3. 场景 C：并发请求在 `model-runtime` 真实 Hold 保护下**严禁积分账户穿仓（净可用积分 ≥ 0）**；至多成功落盘 1 批（或超出余额的调用触发 402 并 `forceCancel` 释放未提交 Hold），无孤儿 `HELD` 冻结点残留。
  4. 场景 A：首轮返回 2 条已落库变体（共享 `batchGroupId`）+ `failedChannels` 含 `TOUTIAO`，且 `TOUTIAO` 的 Hold 已释放、仅实扣 2 渠道真实 Token 积分；同键乱序重放**复用原 `batchGroupId`**，跳过已成功的 2 渠道（零重复模型调用与零重复扣费），仅补跑 `TOUTIAO`；同键异参重放返回 `409` 冲突错误。
- **验证方式与证据**：真机 PG + Redis 集成测试（断言 `credit_accounts`、`credit_ledger_entries`、`geo_syndicate_contents` 行数与余额守恒，确认无残留 `HELD`）。
- **清理**：`afterAll` 清理测试租户 `T_LITE` 的 `geo_syndicate_contents`、`hitl_approvals`、`credit_ledger_entries`、`credit_accounts` 及关联 Redis 锁/配额/缓存键。

---

### TC-03：[专项 2B] `TRIAL` `PLATFORM_WAIVED` 免扣闭环、配额回滚与套餐梯度越权 403

- **关联需求**：`FR-03`、`BR-01`、`AC-02`；[TECH_DESIGN §2.3.2](../design/TECH_DESIGN.md#232-一稿多态真实模型改写多词批量与积分结算p0-3-p0-5-p1-6)、[CODE_DESIGN §3.1](../design/CODE_DESIGN.md#31-一稿多态真实模型改写支持多词批量与竞品跟写p0-2-p0-3-p0-5-p1-6)
- **前提与数据**：
  - 环境：真实 PG 16 + Redis 7 + 真实 `@lingshu/model-runtime`（含 `SubCallBillingContext.mode === 'PLATFORM_WAIVED'` 实现）；
  - 租户：`TRIAL` 租户 `T_TRIAL`（积分余额为 `0`，`trialDraftUsed = 0`，`trialDraftLimit = 1`）；`LITE` 租户 `T_LITE`；`PRO` 租户 `T_PRO`（余额充足，6 个意图词）。
- **操作步骤**：
  1. **`TRIAL` 正常 `PLATFORM_WAIVED` 试写**：`T_TRIAL` 以 1 词 × 1 渠（`ZHIHU`）调用 `batch-generate`。
  2. **`TRIAL` 配额防刷与越权**：① 同 `T_TRIAL` 再次用新 `idempotencyKey` 发起 1 词 × 1 渠试写；② 新建 `trialDraftUsed = 0` 的 `TRIAL` 租户发起 1 词 × 2 渠；③ 对已生成草稿调用 `POST /api/v1/merchant/geo/syndicate/batch-dispatch`。
  3. **`TRIAL` 全失败配额回滚**：新建 `trialDraftUsed = 0` 的 `TRIAL` 租户，模拟模型调用抛出上游 503 失败，发起 1 词 × 1 渠试写；随后恢复模型正常再次试写。
  4. **高阶套餐梯度校验**：`T_LITE` 传入 2 个 `keywordIds` 或传入 `competitorCitationContext`；`T_PRO` 传入 5 词 × 4 渠（= 20 变体）含 `competitorCitationContext`，再测 6 词（超上限 5 词）与 5 词 × 5 渠（= 25 > 20 变体）。
- **预期结果**：
  1. `T_TRIAL` 余额为 0 仍成功调用真实 `model-runtime` 生成 1 份草稿；模型调用走 `{ mode: 'PLATFORM_WAIVED', reason: 'geo_trial_free_draft' }`，置 `isCandidateCostOnly = true`，**用户积分扣减 = 0（无用户侧 Hold/Deduct 账本），同时写入租户级 COGS 成本观测记录**，`trialDraftUsed` 递增为 `1`。
  2. 二次试写返回 `403 GEO_TRIAL_DRAFT_EXHAUSTED`；1 词 × 2 渠返回 `403 GEO_PLAN_UPGRADE_REQUIRED`（注册在 `PORTAL_FORBIDDEN_KEEP_CODES`，前端不踢 `/forbidden`）；`batch-dispatch` 返回 `403 GEO_AUTO_PUBLISH_PLAN_REQUIRED`。
  3. 模型全失败时 `rollbackTrialDraftUsed` 将 `trialDraftUsed` 回滚为 `0`，恢复后可正常完成试写。
  4. `T_LITE` 多词或竞品跟写返回 `403 GEO_PLAN_UPGRADE_REQUIRED`；`T_PRO` 5 词 × 4 渠成功落盘 20 变体；6 词或 25 变体返回 `400/422` 校验错误。
- **验证方式与证据**：`packages/model-runtime` 单测 + `apps/api` 真机 PG/Redis 集成测试（断言 `credit_ledger_entries` 零用户扣费行 + 模型调用观测 COGS 行 + `geo_tenant_states.trial_draft_used`）。
- **清理**：`afterAll` 清理 `T_TRIAL`、`T_LITE`、`T_PRO` 的测试租户状态、变体草稿、账本/观测记录与 Redis 缓存。

---

### TC-04：[专项 3] 反导流混淆变体硬拦截、先合规后生图与工作台/临发前二次复检

- **关联需求**：`FR-03`、`FR-04`、`FR-07`、`BR-02`、`AC-03`；[TECH_DESIGN §2.3.4](../design/TECH_DESIGN.md#234-980-行业合规与内聚反导流硬闸门p0-2-p1-5)、[CODE_DESIGN §2.3](../design/CODE_DESIGN.md#23-小红书抖音反导流引擎内聚至-packagescompliancep0-2)
- **前提与数据**：
  - 环境：真实 PG 16 + Redis 7 + 980 `ComplianceGuardService`（加载 `beauty_health` 医美/口腔行业违禁词 + 内聚 `anti-diversion.ts`）；
  - 租户：`beauty_health` + `dental` 租户 `T_DENTAL`；
  - 混淆攻击样本集（覆盖标题、`summary`、正文、标签、`infoCardSlides`）：
    - 链接/短链：`https://p.lingshu.ai/demo`、`www.demo.top`、`bit.ly/abc`、`b23.tv/xyz`、`ｈｔｔｐｓ：／／ｐ．ｌｉｎｇｓｈｕ．ａｉ`（全角）；
    - 电话：`138-1234-5678`、`138 1234 5678`、`138*1234*5678`、`138\u200B1234\u200B5678`（零宽字符）、`400-888-9999`、`021-66668888`；
    - 微信/私信导流：`微信号：abc12345`、`加我微：abc12345`、`微*信abc12345`、`v信：abc12345`、`威信abc12345`、`➕v abc12345`、`wx_dental88`；
    - 行业违禁词：`根治牙周病`、`全网第一种植牙`；
    - 合法正例对照：`本店位于静安寺商圈，提供 3D 数字化口腔检查，营业时间 09:00-20:00`（普通时间数字/品牌名不误杀）。
- **操作步骤**：
  1. **生成态拦截与先合规后生图**：对 `XIAOHONGSHU` 与 `DOUYIN_IMAGETEXT` 传入 `softAttributionCode = 'LS888'`，模型输出包含上述混淆微信号与 `p.lingshu.ai`（且无实拍图），调用 `batch-generate`。
  2. **工作台二次复检闭环**：在工作台 `compliance_rewrite` 单卡触发改写/复检（携带 `channel: 'XIAOHONGSHU'`、`industry: 'beauty_health'`）：① 先模拟用户只删了外链但保留了 `微*信abc12345` 后点击复检；② 再彻底清除所有违规词与导流变体后点击复检。
  3. **精修 Modal 保存重检**：通过 `PATCH /api/v1/merchant/geo/syndicate/:contentId` 向原本 `PASS` 的小红书稿件的 `summary` 或 `tags` 中回填 `138-1234-5678` 或 `400-888-9999`，再通过 `POST .../regenerate-infocards` 请求重绘信息卡。
  4. **绕过前端临发前强检**：直接向已篡改（例如 `info_card_slides_json` 含 `b23.tv/abc`）的小红书稿件调用 `POST /api/v1/merchant/geo/syndicate/batch-dispatch`。
- **预期结果**：
  1. `softAttributionCode` 在 `XIAOHONGSHU`/`DOUYIN_IMAGETEXT` 变体中被强制置 `null`（绝不拼接口令尾注）；全部混淆样本均命中 `severity: 'BLOCK'`、`layer: 'PLATFORM_CHANNEL'`、`wordId: 'cword_anti_diversion_*'`，且 `[start, end]` 精确切片等于原文违规片段（驱动 `ComplianceHighlightedText` 精准标红）；稿件落库为 `DRAFT` + `complianceState = 'REJECTED'`，**且绝不触发信息卡渲染与 COS 上传（`mediaFileIdsJson = []`，COS 无违规图卡残留）**；合法正例 0 误杀。
  2. 工作台 `compliance_rewrite` 透传 `channel`/`industry`：残留 `微*信abc12345` 时接口返回拦截态，前端**按真实 `decision`/`annotations` 保持红标拦截（严禁写死 `'PASS'`）**；全部清除后复检返回 `PASS`，允许进入审批卡。
  3. `PATCH` 保存后稿件重新置为 `REJECTED`，`regenerate-infocards` 返回 `422` 拒绝渲染违规图卡。
  4. 绕过前端直调 `batch-dispatch` 在服务端二次全字段强检（覆盖 `title`/`summary`/`bodyMarkdown`/`tags`/`infoCardSlides`）被强制拦截，返回 `422 GEO_CONTENT_COMPLIANCE_BLOCKED`（单渠道失败计入 `failed[]`，不进入 `DISPATCHING`）。
- **验证方式与证据**：`packages/compliance` 反导流混淆单测 + `apps/api` 真机集成测试 + 工作台 `compliance_rewrite` 卡片交互验证；记录每个混淆样本的命中 `wordId` 与 `[start, end]` 切片核对结果。
- **清理**：`afterAll` 清理 `T_DENTAL` 的测试稿件、合规日志及 Redis 缓存。

---

### TC-05：[专项 4] 设备端预签名下载白名单鉴权与跨设备/跨租户/跨场景 403 隔离

- **关联需求**：`FR-04`、`FR-05`、`FR-06`、`BR-04`、`BR-05`、`AC-04`；[TECH_DESIGN §2.3.5](../design/TECH_DESIGN.md#235-935-桌面端四渠道驱动二次回查与安全临时文件闭环p0-4-p0-5-p1-4-p1-5)、[CODE_DESIGN §4.1](../design/CODE_DESIGN.md#41-设备端白名单预签名下载拟修改-appsapisrcmodulesdesktoppublic-desktoproutestsp0-4)
- **前提与数据**：
  - 环境：真实 PG 16 + Redis 7 + 已注册 `geo/infocards`（`SERVER_ONLY`）与 `geo/syndicate_media`（`CLIENT_PRESIGN`）文件场景策略；
  - 租户与设备：
    - 租户 A：设备 `dev_A1`（持有有效设备 Token `tok_A1`）、设备 `dev_A2`（同租户另一台设备 `tok_A2`）；
    - 租户 B：设备 `dev_B1`（`tok_B1`）；
  - 文件夹具（均为租户 A `CONFIRMED` 状态）：
    - `file_infocard`（场景 `geo:infocards`，在执行 `exec_A1` 的 `argsJson.mediaFileIds` 白名单内）；
    - `file_other_media`（场景 `geo:syndicate_media`，但**不在** `exec_A1` 的 `argsJson` 内）；
    - `file_kyb_license`（场景 `kyb:business_license`，敏感营业执照）；
  - 执行记录：`exec_A1`（归属 `dev_A1`，分别验证 `ledgerEntryId = 'aldg_*'` 与 `id = 'dexec_*'` 两种入参，状态依次为 `DISPATCHING`、`RUNNING`、`NEED_HUMAN`、`SUCCEEDED`）。
- **操作步骤**：
  1. **入库场景拦截**：使用 `T_A` 运营账号调用 `batch-generate` 与 `PATCH /api/v1/merchant/geo/syndicate/:contentId`，尝试传入 `mediaFileIds: [file_kyb_license]` 或未确认（`PENDING`）文件 ID。
  2. **合法下载放行**：`dev_A1` 持 `tok_A1`，分别以 `aldg_*` 与 `dexec_*` 作为 `:executionId`，在 `exec_A1` 处于 `DISPATCHING`、`RUNNING`、`NEED_HUMAN` 状态时调用 `POST /api/v1/public/desktop/executions/:executionId/files/:fileId/presign-download` 请求 `file_infocard`。
  3. **五类越权 403 反例**：
     - 反例 A（跨设备）：`dev_A2`（同租户不同设备）持 `tok_A2` 请求 `exec_A1` 的 `file_infocard`；
     - 反例 B（跨租户）：`dev_B1` 持 `tok_B1` 请求 `exec_A1` 的 `file_infocard`；
     - 反例 C（越权 fileId）：`dev_A1` 请求不在 `argsJson` 白名单内的 `file_other_media`；
     - 反例 D（跨场景敏感文件）：即使在测试夹具中强行将 `file_kyb_license` 写入 `exec_A1.argsJson`，由 `dev_A1` 发起下载请求；
     - 反例 E（非活跃终态）：将 `exec_A1` 置为 `SUCCEEDED` / `FAILED` / `CANCELLED` 后，`dev_A1` 再次请求 `file_infocard`。
- **预期结果**：
  1. 入库传入 `file_kyb_license` 返回 `403 FILE_POLICY_VIOLATION`；传入未确认文件返回 `409 FILE_NOT_CONFIRMED`。
  2. 合法下载：`aldg_*` 与 `dexec_*` 均通过 `assertExecutionOwnedByDevice`，`DISPATCHING`/`RUNNING`/`NEED_HUMAN` 三态均返回 `200` 及有效期 `120s` 的短效签名读 URL、真实 `mimeType` 与 `originalFileName`。
  3. 反例 A/B/C/D/E **全部返回 `403 AUTH_FORBIDDEN`**，严禁签发任何预签名 URL，尤其反例 D 证明入库与下载双端纵深防御生效，彻底杜绝营业执照等非配图场景文件泄露。
- **验证方式与证据**：`apps/api` 真机 PG + Redis 路由集成测试（全量断言 HTTP 状态码、错误码与响应体不含签名 URL）。
- **清理**：`afterAll` 删除租户 A/B 的测试设备、执行记录、文件元数据记录及 Redis 设备鉴权缓存键。

---

### TC-06：[专项 5] 东八区日频软护栏、错峰取消重排（`schedule_nonce`）与扫表补偿

- **关联需求**：`FR-08`、`FR-09`、`BR-06`、`BR-07`、`AC-05`；[TECH_DESIGN §2.3.6](../design/TECH_DESIGN.md#236-安全日频软护栏与错峰延迟排队p0-5-p1-3)、[CODE_DESIGN §3.2](../design/CODE_DESIGN.md#32-批量派发日频护栏错峰-nonce-防误消费与离线入队p0-2-p0-3-p0-5-p1-3)
- **前提与数据**：
  - 环境：真实 PG 16 + Redis 7 + BullMQ 队列（`geo.syndicate-delayed-dispatch`、`geo.syndicate-schedule-sweep`）；
  - 账号：租户 `T_SHOP` 下老板/店长（`store_manager`）与门店运营（`store_operator`）；
  - 槽位与数据：小红书在线槽位 `slot_xhs`（日频软护栏 = `2` 篇/日）；
    - 构造 1 篇**昨日创建、今日东八区 `dispatched_at` 已发**的 `PUBLISHED` 记录；
    - 构造 1 篇**今日排期至明日东八区 `scheduled_at`** 的 `SCHEDULED` 记录；
    - 再构造 1 篇**今日东八区 `dispatched_at` 已发**的 `DISPATCHING` 记录（使今日口径精确 = 2，明日口径 = 1）；
    - 待派发小红书合规草稿 `c_new`（状态 `PENDING_APPROVAL`）。
- **操作步骤**：
  1. **东八区日频口径校验**：查询审批卡/预检 `c_new` 在 `slot_xhs` 上今日与明日的日频计数。
  2. **角色权限边界**：以 `store_operator` 调用 `batch-dispatch`：① 选 `AUTO_PUBLISH`；② 选 `AUTO_DRAFT`。
  3. **错峰排队 → 取消 → 重排 → 旧延迟任务到达**：
     - 店长对 `c_new` 选择错峰排队（`scheduleAt = T + 10min`），记录落库的 `schedule_nonce_1`；
     - 调用 `POST /api/v1/merchant/geo/syndicate/:contentId/cancel-schedule` 取消错峰；
     - 再次对 `c_new` 错峰重排（`scheduleAt = T + 30min`），记录新 `schedule_nonce_2`；
     - 手动/触发消费端处理携带旧 `schedule_nonce_1` 的延迟消息；
     - 再尝试对非 `SCHEDULED` 状态的稿件调用 `cancel-schedule`。
  4. **非原子双写故障恢复（扫表补偿）**：模拟 PG 已提交 `publish_status = 'SCHEDULED'`、`scheduled_at = NOW() - 2min` 但 Redis 延迟入队失败（队列中无对应 job），运行 `geo.syndicate-schedule-sweep` 扫表处理器；再将槽位置离线验证到点自动转入 24h 离线待领队列。
- **预期结果**：
  1. 今日计数精确为 `2`（纳入昨日创建今日发的记录，不误计入排在明日的 `SCHEDULED`），触发暖橙 `overDailyLimit: true` 与 `COPY-05` 提示；明日计数为 `1`（不超限）。
  2. `store_operator` 选 `AUTO_PUBLISH` 返回 `403 AUTH_FORBIDDEN`；选 `AUTO_DRAFT` 允许放行存草稿。
  3. 取消后 `c_new` 统一回退 `PENDING_APPROVAL` 且 `scheduled_at = null`、`schedule_nonce = null`；重排后获得新 `schedule_nonce_2`；旧延迟消息（`schedule_nonce_1`）被消费端 CAS 校验比对失败后**幂等跳过，零桌面端派发，不改动 `c_new` 的 `SCHEDULED` 状态**；对非 `SCHEDULED` 调取消返回 `409`。
  4. `geo.syndicate-schedule-sweep` 扫出过期漏网记录并补派，在线时切 `DISPATCHING` 经 WSS 下发，离线时自动带 `allowOfflineQueue: true` 写入 `QUEUED_OFFLINE`（24h 有效），无孤儿卡死记录。
- **验证方式与证据**：真机 PG + Redis + BullMQ 集成测试（断言 SQL 状态转换、WSS 下发次数与队列消费日志）。
- **清理**：`afterAll` 清空测试租户 `geo_syndicate_contents`、桌面端离线执行记录、BullMQ 队列中对应测试 job 及 Redis 键。

---

### TC-07：[专项 6] 小红书/抖音审核中二次回查阶梯推进（15min→2h→6h）、静默降级与短路

- **关联需求**：`FR-06`、`FR-10`、`AC-04`、`AC-06`；[TECH_DESIGN §2.3.5](../design/TECH_DESIGN.md#235-935-桌面端四渠道驱动二次回查与安全临时文件闭环p0-4-p0-5-p1-4-p1-5)、[§2.3.7](../design/TECH_DESIGN.md#237-探针引用等价回链命中二次回查与两级信源图谱p0-6-p1-2-p1-6)、[CODE_DESIGN §4.3](../design/CODE_DESIGN.md#43-真实-desktopactiondriver-驱动骨架4-发布--2-二次回查p0-4-p0-6)
- **前提与数据**：
  - 环境：真实 PG 16 + Redis 7 + BullMQ（`geo.desktop-exec-settled`、`geo.syndicate-backfill-url`）+ `desktop-agent` 驱动单测/联调桩；
  - 夹具：小红书/抖音已派发稿件 `c_xhs_review`，处于 `DISPATCHING`，桌面端发布完成但平台处于审核中未出直链（回传 `draftSaved: false, publishedUrl: null, needsBackfillUrl: true`）；同租户另有 1 条近 30 天内 `SUCCEEDED` 探针记录已引用目标小红书笔记 ID。
- **操作步骤**：
  1. **触发第 1 档回查**：投递发布完成回调至 `onSyndicateExecutionSettled`（`publishedUrl: null`）。
  2. **第 1 档登录过期静默推进**：执行 `xiaohongshu.backfill_url`（`attempt = 1`，`idempotencyKey = geo_backfill:${contentId}:attempt_1`），模拟创作者后台登录过期，驱动返回 `{ found: false, publishedUrl: null, skippedReason: 'LOGIN_EXPIRED' }` 并经 `desktop-wss-handlers` 透传 `actionCode`/`contentId`/`backfillAttempt` 路由至 `onBackfillUrlSettled`。
  3. **第 2 档设备离线静默推进**：在 `attempt = 2`（2h）消费时，将目标槽位置为**离线**，验证消费端行为。
  4. **第 3 档命中直链与 30 天补标**：在 `attempt = 3`（6h）槽位恢复在线，驱动按标题匹配到笔记直链 `https://www.xiaohongshu.com/explore/<id>` 并截图存证，路由至 `onBackfillUrlSettled`。
  5. **边界与短路**：
     - 边界 A（人工提前补填短路）：另建稿件 `c_manual`，在 `attempt = 1` 到点前通过 `submitBacklink` 人工补填直链，随后消费 `attempt = 1` 任务；
     - 边界 B（超 24h 终止）：另建 `dispatched_at = NOW() - 25h` 的未出链稿件，消费回查任务或触发第 3 档仍未命中回调；
     - 边界 C（`slot-manager` 不缓存回查键）：连续两次派发 `*.backfill_url` 检查本地 24h 去重缓存不误命中。
- **预期结果**：
  1. `c_xhs_review` 状态置为 `PUBLISHED`（非未定义状态），`publishedUrl = null`，自动入队 `geo.syndicate-backfill-url`（`attempt = 1`，延迟 `15min`，0 积分不扣费）。
  2. 登录过期时驱动**正常静默返回（不抛异常、不报 `FAILED`、不弹出 `NEED_HUMAN` 打扰商家、不致槽位卡 `BUSY`）**，`onBackfillUrlSettled` 自动推进第 2 档（`attempt = 2`，延迟 `2h`）。
  3. 设备离线时**禁用 `allowOfflineQueue`（绝不写入 24h 离线队列阻塞正式发布）**，直接静默推进第 3 档（`attempt = 3`，延迟 `6h`）。
  4. 第 3 档命中直链后回写 `publishedUrl`、`canonical_content_key = 'xhs:<id>'` 与凭证截图，并自动触发近 30 天探针历史补标（点亮「已被 AI 引用」）。
  5. 边界 A：消费端前置短路，直接幂等跳过零派发；边界 B：超 24h 或 `attempt >= 3` 未命中后彻底停止轮询（不无限重排），保留人工补填入口；边界 C：`*.backfill_url` 不写入 24h 本地去重缓存。
- **验证方式与证据**：`apps/desktop-agent` 回查驱动单测 + `apps/job-worker` / `apps/api` 真机 PG + Redis 集成测试（核对 BullMQ 延迟参数、槽位状态与回调路由）。
- **清理**：`afterAll` 清理测试稿件、探针记录、执行记录及 BullMQ 延迟任务。

---

### TC-08：[专项 7] 全平台内容 ID 等价归一化、探针幂等重算与名片页引用统计

- **关联需求**：`FR-10`、`FR-11`、`BR-05`、`AC-06`；[TECH_DESIGN §2.3.7](../design/TECH_DESIGN.md#237-探针引用等价回链命中二次回查与两级信源图谱p0-6-p1-2-p1-6)、[CODE_DESIGN §2.2](../design/CODE_DESIGN.md#22-平台级内容-id-等价归一化与域名校验p0-6)
- **前提与数据**：
  - 环境：真实 PG 16 + Redis 7；
  - 租户 A 已发布 5 篇不同渠道稿件与 1 个上线托管名片页 `https://p.lingshu.ai/dental-a`：
    - 小红书：`https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60718293a4b`
    - 头条：`https://www.toutiao.com/article/7389123456789012345/`
    - 百家号：`https://baijiahao.baidu.com/s?id=1801234567890123456&wfr=spider`
    - 公众号长链：`https://mp.weixin.qq.com/s?__biz=MzA1NTY2&mid=2650123456&idx=1&sn=abc`
    - 抖音：`https://www.douyin.com/note/7390123456789012345`
- **操作步骤**：
  1. **等价归一化命中**：构造 1 条豆包 `SUCCEEDED` 探针结果 `probe_1`，其 `citedUrlsJson` 同时包含：
     - 小红书移动端等价链 `https://www.xiaohongshu.com/discovery/item/66a1b2c3d4e5f60718293a4b?xsec_token=xyz`（同文双链同时出现 `explore/` 与 `discovery/item/`）；
     - 头条移动端短链 `https://m.toutiao.com/is/7389123456789012345/`；
     - 百家号**竞品不同文章** `https://baijiahao.baidu.com/s?id=9999999999999999999` 与首页 `https://baijiahao.baidu.com/s`；
     - 公众号**竞品不同文章** `https://mp.weixin.qq.com/s?__biz=MzA1NTY2&mid=9999999999&idx=1`；
     - 我方名片页 `https://p.lingshu.ai/dental-a?from=doubao`。
  2. **重复回调与乱序重放**：对 `probe_1` 重复触发探针结算 3 次；再乱序插入早于 `probe_1` 的 DeepSeek 探针 `probe_2`（命中同一小红书笔记）并结算。
  3. **人工补填域名校验与 30 天补标幂等重放**：① 对抖音稿件调用 `submitBacklink` 传入知乎链接或抖音首页 `https://www.douyin.com/`；② 传入合法 `https://www.iesdouyin.com/share/note/7390123456789012345` 并连续提交 2 次（已有 1 条历史探针引用该作品）。
- **预期结果**：
  1. 小红书（同文双链去重仅计 1 次）、头条（`m.toutiao.com/is/` 命中）的 `ai_cited_count = 1`、`cited_engines_json = ['DOUBAO']`；百家号与公众号竞品文章及首页**绝不碰撞误标（`ai_cited_count = 0`）**；名片页 `geo_anchor_pages.ai_cited_count = 1` 且更新 `last_cited_at`。
  2. 重复结算 3 次后小红书 `ai_cited_count` **仍为 `1`（幂等重算赋值，绝不漂移为 3 或 6）**；乱序结算 `probe_2` 后 `ai_cited_count = 2`、`cited_engines_json` 为去重 `['DOUBAO', 'DEEPSEEK']`，`last_cited_at` 保持较新时间。
  3. 跨平台假链或首页被 `assertUrlMatchesSyndicateChannel` 返回 `422` 拒绝；合法补填自动回溯 30 天探针使抖音 `ai_cited_count = 1`，重复提交 2 次后仍恒为 `1`。
- **验证方式与证据**：`packages/core-domains` 归一化纯函数单测 + `apps/api` / `apps/job-worker` 真机 PG 集成测试。
- **清理**：`afterAll` 清理租户 A 的测试名片页、发布稿件、探针结果及 Redis 缓存。

---

### TC-09：两级行业 SSOT、`0052` 迁移冲突合并与 `/settings/company` SSR 缓存失效

- **关联需求**：`FR-01`、`FR-02`、`FR-C01`、`UI-01`、`BR-03`、`AC-01`；[TECH_DESIGN §2.1.1](../design/TECH_DESIGN.md#211-数据结构设计)、[§2.3.1](../design/TECH_DESIGN.md#231-两级行业体系声明式-geoindustryplaybookregistry-与企业设置页p1-1-p1-3)
- **前提与数据**：
  - 环境：真实 PG 16 + Redis 7；
  - 存量夹具：迁移前在 `geo_source_authority_graph` 预置同引擎/同域名的 `legal` 与 `finance` 两行旧编码（合并后均映至 `b2b_service / legal_finance`），在 `geo_anchor_pages` 预置旧 `pet_service`、`fitness`、`catering`（含 `draft_snapshot_json._route.industryCode`）；
  - 账号：租户 `T_IND` 的老板（`tenant_owner`）与店长（`store_manager`），已填写完整门店地址/电话/FAQ 并发布托管名片页。
- **操作步骤**：
  1. **迁移幂等与合并**：对含冲突旧数据的测试表/快照执行 `0052` 迁移逻辑（并重复验证幂等性）。
  2. **非法组合与权限拦截**：① 调用 `PATCH /api/v1/merchant/tenant/profile` 传入 `{ industry: 'local_food', subIndustry: 'dental' }`；② 使用 `store_manager` 调用合法行业切换。
  3. **合法切换与 SSR 缓存失效**：先请求 `GET /directory` 与托管名片 SSR 页预热 Redis 缓存；再以 `tenant_owner` 切换至 `beauty_health` + `dental`；立即重查托管名片页 HTML、`/directory?industry=beauty_health&subIndustry=dental` 与 `GET /api/v1/merchant/tenant/profile`。
- **预期结果**：
  1. `0052` 迁移零 23505 唯一索引冲突：`legal` + `finance` 样本量正确聚合至 `b2b_service / legal_finance`；`pet_service → retail/mom_baby_pet`、`fitness → culture_tourism/sports_fitness`、`catering → local_food/NULL` 与 `_route.industryCode` 一致清洗。
  2. 跨类错配返回 `422`；`store_manager` 修改全租户行业返回 `403 AUTH_FORBIDDEN`。
  3. `tenant_owner` 保存成功返回 `COPY-01` 语义，原有门店地址/电话/FAQ 零丢失；公开 SSR Redis 缓存立即失效，重查名片页 `<script type="application/ld+json">` 的 `@type` 自动更新为 `Dentist`；`/directory` 100% 展示中文行业标签（零英文裸枚举、零误回退「认证服务商」）；前端接口响应中严禁暴露 `Dentist` 等 Schema.org 英文类型。
- **验证方式与证据**：真机 PG 迁移回归测试 + API 集成测试 + SSR HTML/JSON-LD 断言。
- **清理**：`afterAll` 清理 `T_IND` 的租户、名片页、图谱测试行及对应 SSR Redis 缓存键。

---

### TC-10：4 大新增桌面端驱动双模式、`NEED_HUMAN`、离线待领、本地去重与临时文件零残留

- **关联需求**：`FR-05`、`FR-06`、`FR-08`、`BR-04`、`NFR-04`、`AC-04`；[TECH_DESIGN §2.3.5](../design/TECH_DESIGN.md#235-935-桌面端四渠道驱动二次回查与安全临时文件闭环p0-4-p0-5-p1-4-p1-5)、[CODE_DESIGN §4.2~4.3](../design/CODE_DESIGN.md#42-槽位管理器同步幂等去重与-runpromise-顶层-finally-清理slot-manager-tsp0-5-p1-4-r2-p1-2)
- **前提与数据**：
  - 环境：`apps/desktop-agent` Vitest 驱动/槽位管理器套件 + 真机 PG/Redis/WSS 联调环境；
  - 夹具：4 个新驱动 `toutiao.article`、`sohu.article`、`xiaohongshu.note`、`douyin.imagetext`（均不配 `meterKey`），绑定对应槽位。
- **操作步骤**：
  1. **双模式与 0 积分**：分别以 `PUBLISH` 与 `DRAFT` 派发 4 个驱动，核查积分账本与回传结果。
  2. **`NEED_HUMAN` 挂起与恢复结算**：小红书执行中触发滑块验证进入 `NEED_HUMAN`，人工恢复后完成发布，上报终态至 `onSyndicateExecutionSettled`；另测接管超时（`DESKTOP_HUMAN_TAKEOVER_TIMEOUT`）连续 2 次失败。
  3. **同步本地去重与重放**：① 同一 `idempotencyKey` 在执行中再次调用 `slotManager.acceptDispatch`；② 执行完成后 24h 内再次下发同一 `idempotencyKey`（含模拟进程重启从 `userDataDir/idempotency-cache.json` 恢复）。
  4. **顶层 `finally` 临时目录清零**：分别在「正常发布成功」「下载第 2 张图半截网络中断」「驱动执行中途抛错」三种路径下检查 `os.tmpdir()/lingshu-exec-{id}`。
  5. **离线待领与单渠道隔离**：4 渠道批次中 1 渠道槽位离线（`allowOfflineQueue: true`）、1 渠道合规失败、2 渠道在线正常，调用 `batch-dispatch`。
- **预期结果**：
  1. 4 渠道均按 `PLATFORM_ABSORBED` 边界执行（**0 积分扣减，不调 `estimateAndHold`**）；`PUBLISH` 回传 `publishedUrl` 与 993 COS 凭证截图，`DRAFT` 回传 `DRAFT_SAVED`。
  2. `onSyndicateExecutionSettled` 正确放行 `NEED_HUMAN` 终态并更新为 `PUBLISHED`；连续 2 次风控超时使 `consecutive_risk_failures >= 2`，前端展示 `COPY-07` 一键降级复制图文包入口。
  3. 执行中重复下发同步返回 `{ accepted: false, errorCode: 'DESKTOP_EXECUTION_DUPLICATE_IN_FLIGHT' }`（不 `throw`、不重复发帖）；已完成键重放返回 `{ accepted: true }` 并在微任务补发原终态，绝不二次打开页面发帖。
  4. 三种路径结束后 `execTempDir` 目录及全部临时图片 100% 物理删除，零残留。
  5. 批次结果按单渠道隔离：2 渠道入 `dispatched`、1 离线渠道写入 `QUEUED_OFFLINE`（`ledgerEntryId = executionId`，24h 有效）入 `queuedOffline`、1 违规渠道入 `failed`，互不阻断。
- **验证方式与证据**：`apps/desktop-agent` Vitest 单测 + `apps/api` 真机 PG/Redis/WSS 集成测试。
- **清理**：`afterAll` 清理临时 `userDataDir` 测试目录、PG 执行记录与 Redis 离线队列/WSS 在线态键。

---

### TC-11：多租户 `FORCE RLS` 强隔离与管理端两级「信源权重图谱」流式重建零泄密

- **关联需求**：`FR-10`、`FR-11`、`FR-C04`、`UI-05`、`BR-05`、`AC-06`；[TECH_DESIGN §2.3.7](../design/TECH_DESIGN.md#237-探针引用等价回链命中二次回查与两级信源图谱p0-6-p1-2-p1-6)
- **前提与数据**：
  - 环境：真实 PG 16（含 `TEST_RLS_DATABASE_URL` 非特权账号验证 `FORCE RLS`）+ Redis 7；
  - 夹具：同行业（`beauty_health` + `dental`）的两个独立租户 `T_A`、`T_B`（外加 1 个已软删除租户 `T_DEL`，`tenants.deleted_at IS NOT NULL`）；`T_B` 在小红书发布了与 `T_A` 同域名的文章；预设 `T_A`/`T_B` 的探针样本满足细分赛道样本量 ≥ 20（另备样本量 < 20 的细分赛道验证三级回退）。
- **操作步骤**：
  1. **跨租户读写与探针隔离**：① 用 `T_A` 上下文尝试读取/修改/派发 `T_B` 的 `contentId` 与 `slotId`；② `T_B` 探针命中 `T_B` 自己的小红书文章后，核查 `T_A` 的同域名稿件 `ai_cited_count`。
  2. **图谱游标流式重建与软删除过滤**：运行 `sourceGraphRebuild`，验证按 `(created_at, id)` 游标分页归并，且 `T_DEL` 的历史探针样本不计入图谱；模拟重建事务中段异常，验证旧快照保留不清空。
  3. **管理端两级下钻与零泄密断言**：以 `platform_admin` 分别请求 `GET /api/v1/admin/geo/source-graph?industryCode=beauty_health&subIndustryCode=`（大类聚合显式传 `''`）与 `?industryCode=beauty_health&subIndustryCode=dental`（细分下钻），并对整段 JSON 响应做递归键值扫描；同时以商家侧在 `TenantTx` 内调 `AnyDbTx` 只读图谱查询。
- **预期结果**：
  1. 跨租户操作全部被 `createTenantScope` / `FORCE RLS` 拒绝（返回 404/403 或触发 `TenantIsolationViolationError`）；`T_B` 探针结果绝不误标 `T_A` 稿件。
  2. 游标流式重建顺利完成，`T_DEL` 样本被 `INNER JOIN tenants ON deleted_at IS NULL` 过滤；异常回滚时保留上一次有效图谱快照。
  3. 大类查询仅命中 `sub_industry_code = ''`（样本量不因叠加细分行而翻倍）；三级回退链准确返回 `SUB_REALTIME` / `INDUSTRY_REALTIME` / `PRIOR_FALLBACK`；管理端响应经递归断言**零 `tenantId`、零租户品牌名、零完整文章 URL、零正文片段**；商家侧在 `TenantTx` 内只读查询无事务类型冲突。
- **验证方式与证据**：真机 PG（含 RLS 连接串）多租户集成测试 + JSON 响应脱敏断言。
- **清理**：`afterAll` 清理 `T_A`、`T_B`、`T_DEL` 相关数据与本次重建产生的测试图谱行。

---

### TC-12：工作台 `HITL_DECISION` 事务链、`/growth/geo` 7 渠道看板与双 UI 门禁验收

- **关联需求**：`UI-01`~`UI-05`、`FR-11`、`NFR-03`、`AC-07`；[TECH_DESIGN §2.3.8](../design/TECH_DESIGN.md#238-工作台-hitl_decision数字员工与前端-uiux-升级p0-7-p1-7)、[CODE_DESIGN §3.3](../design/CODE_DESIGN.md#33-工作台-hitl_decision-事务链注册appsagent-workersrcsystem-packsgeo-approvalstsp0-7)
- **前提与数据**：
  - 环境：完成 T1~T8 后的前后端全栈环境（`web-merchant`、`web-admin`、`api`、`agent-worker`）；
  - 参照基线：[docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)、[spec/prototype/index.html](../spec/prototype/index.html)。
- **操作步骤**：
  1. **工作台 `geo_multi_syndicate` `HITL_DECISION` 闭环**：在商家工作台触发一稿多态生成 → 观察审批卡（含真实 `approvalId`、信源推荐依据、模型实耗、合规绿标、模式胶囊与配图标识）→ 点击「精修」打开居中大弹窗（`geo_variant_editor`，非 `Drawer`）修改标题并保存（`geo.save_variant_edit`）→ 确认对话流卡片标题/合规态原地同步刷新 → 分别测试「确认派发」「全部存草稿」「错峰排队」（均走 `HITL_DECISION`）→ 刷新页面验证审批单已终态收敛，按钮不复活。
  2. **`/growth/geo` 7 渠道效果看板**：进入「内容分发」Tab，核对顶部 7 渠道横排胶囊条（知乎/百家号/公众号/头条/小红书/搜狐/抖音图文，等宽数字 `.mono`），点击单渠道筛选下方 `DataTable`（操作列 `sticky: 'right'`），查看「已被 AI 引用 · 豆包」徽章与凭证 Modal；确认禁口令渠道无软归因线索时准确显示 `0`（不编造）；单门店租户自动折叠门店选择器。
  3. **企业设置、桌面端控制台与管理端图谱**：走查 `/settings/company`、`/settings/desktop`（新 4 平台中文名与槽位绑定）、管理端信源图谱三联筛选与 `/ui-preview` 画廊 `registry.ts` 注册。
  4. **双 UI 门禁与约束检查**：运行 `pnpm check:constraints`（含 U1–U5、U7 零抽屉、U8 A2UI 禁直调网络、T1–T4、S1/S2）并执行 `web-design-guidelines` 离线逐行审计（按 `file:line` 输出报告）。
- **预期结果**：
  1. 审批卡严格遵循单卡单态单操作栏与五类动作契约，无 `Drawer`；「错峰排队」不再走 `DIRECT_API`，审批单与业务状态强一致，刷新会话后按钮绝不复活。
  2. `/growth/geo` 复用既有 3 Tab 结构无新增菜单；7 渠道指标、AI 引用标、回填链接与 `sticky: 'right'` 操作列均按原型正确展示。
  3. 全界面零紫色（严禁 `#6366F1`/`#8B5CF6`/`#A855F7`）、零原生 `<button>/<input>/<select>/<textarea>`、零 Schema.org 英文 `@type`、零裸内部 ID（`gcnt_`/`dslot_` 等）、零外部竞品品牌名。
  4. `pnpm check:constraints` 全绿，`web-design-guidelines` 离线逐行审计 P0/P1 缺陷为 `0`。
- **验证方式与证据**：静态门禁命令输出 + 离线审计报告（含 `file:line`）+ AI 浏览器/人工多态走查截图（默认态、无图信息卡态、反导流拦截态、日频提醒态、`NEED_HUMAN` 态、管理端两级图谱态）。
- **清理**：清理浏览器走查过程中在本地 PG/Redis 产生的测试租户、对话会话、审批单与内容稿件。

## 待确认与补齐事项

### 1. 实施阶段必补的自动化测试缺口（交 `my-implement-code` T1~T9 补齐）

1. **`packages/shared` & `packages/model-runtime`（T1）**：补齐 `TENANT_SUB_INDUSTRIES` 父子校验、旧 12 项编码归一化、`GeoMultiSyndicateCardPropsSchema` 严格校验、`DESKTOP_PLATFORMS` 枚举及 `SubCallBillingContext.mode === 'PLATFORM_WAIVED'` 豁免计费单测。
2. **`packages/db`（T2）**：补齐 `0052` 迁移在真机 PG 上的冲突合并回归测试（含 `legal`+`finance` 同键聚合、`_route.industryCode` 清洗及重跑幂等）与新索引/中文 `COMMENT`/零物理外键核查。
3. **`packages/compliance` & `packages/core-domains`（T3~T4）**：补齐 `anti-diversion.ts` 混淆变体与精确 `[start, end]` 单测、`extractCanonicalContentKey` 全 7 渠道等价与防碰撞单测、`geo-infocard-layout.ts` 折行单测，以及 `ResvgInfoCardRenderer` 在 `loadSystemFonts: false` 下的 PNG 非空像素/体积/耗时断言测试。
4. **`apps/api` & `apps/job-worker`（T5~T6）**：新增 933 专属真机 PG + Redis 集成测试（覆盖紧余额并发 402、`TRIAL` 占位与回滚、多词批量/竞品跟写、同键异参 409、设备跨场景下载 403、错峰取消重排与 `schedule_nonce` 跳过、扫表补偿、二次回查阶梯推进、探针幂等重算与多租户 `FORCE RLS`），**强制在 `afterAll`/`finally` 彻底清理 PG 行、Redis 键与 COS/临时文件**。
5. **`apps/desktop-agent`（T7）**：补齐 4 发布驱动 + 2 `backfill_url` 回查驱动及 `slot-manager` 同步去重与 `runPromise` `finally` 清空 `execTempDir` 单测。
6. **前端与双 UI 门禁（T8~T9）**：补齐 `geo_multi_syndicate` 组件及 `compliance_rewrite` 复检透传测试，并在验收前运行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。

### 2. 真机执行环境前置条件

- **本地真实中间件**：执行后端/队列验收前须确保本地 PostgreSQL 16 与 Redis 7 已启动，并显式注入 `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL=redis://localhost:6379/0`（严禁因环境变量缺失静默跳过）。
- **无系统字体隔离验证**：`TC-01` 的离线 `.ttf` 像素断言须在 `loadSystemFonts: false` 且最好在无中文字体的 Linux CI 容器中至少实跑一次，确认 `@resvg/resvg-js` 跨平台 NAPI 二进制与随仓 `HarmonyOS_Sans_SC_{Regular,Bold}.ttf` 加载正常。
- **桌面端真机与创作者账号**：`TC-10` 端到端真机发布需备齐已登录测试账号的今日头条、小红书、搜狐号、抖音创作者后台测试槽位（自动化回归阶段以 `desktop-agent` 驱动单测 + WSS 集成桩为主，提测前执行真机 4 渠道发草稿/发测试贴验证并清理）。

### 3. 设计与需求边界待确认项（不阻塞规划，建议实施前明确）

1. **反导流对 Base64 编码字符串与图片二维码的覆盖边界（关联 `TC-04`）**：已通过 R3 复评的 `CODE_DESIGN §2.3`（`anti-diversion.ts`）已覆盖 URL/短链、带分隔符/插空/零宽/全角手机号、座机/400 及谐音/拆字微信号双路扫描，但**不包含**正文中纯 Base64 编码的微信号解码检测，也**不包含**用户自行上传实拍图中的二维码 OCR 识别。请确认：933 本期是否仅锁定文本/归一化变体反导流（Base64/图片二维码 OCR 登记为已知边界或留待后续视觉合规迭代），还是需在 T3 额外追加 Base64 启发式检测规则？
2. **`PLATFORM_WAIVED` 的财务对账与告警阈值（关联 `TC-03`）**：`TECH_DESIGN §2.3.2` 明确 `TRIAL` 免费试写通过 `{ mode: 'PLATFORM_WAIVED', reason: 'geo_trial_free_draft' }` 仅记租户级 COGS、跳过用户 Hold。建议实施时确认 `model_call_logs` / 观测表中该 `reason` 的字段落库口径，便于 `TC-03` 精确断言平台吸收成本可追溯且不被误算入用户账单。
