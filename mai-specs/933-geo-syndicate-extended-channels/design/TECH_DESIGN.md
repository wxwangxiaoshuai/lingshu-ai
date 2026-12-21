# 933 其余内容渠道桌面端自动发布扩展与全行业 GEO 增长闭环 技术方案（R3 定稿版）

> Feature：933-geo-syndicate-extended-channels | 风险分级：**L4** | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-21 评审锁死版） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@a4d8541` | 状态：R3 复评闭环（已闭环首轮 7 P0 + P1-1~P1-7 + R2 复评 2 新 P0 + 6 新 P1）

[返回需求简报](../BRIEF.md) · [查看代码设计附录（CODE_DESIGN.md）](CODE_DESIGN.md) · [查看首轮评审报告](../review/design_review.md)

---

## 需求依据与验收

本技术方案严格以 [PRD.md](../spec/PRD.md) 为唯一需求与验收真源，完整承接 `FR-01` ~ `FR-11`、`FR-C01` ~ `FR-C04`、`UI-01` ~ `UI-05`、`BR-01` ~ `BR-07` 与 `NFR-01` ~ `NFR-05`，覆盖全部 7 项验收标准（`AC-01` ~ `AC-07`）。

### 首轮评审拍板结论汇总（2026-12-21 已确认）

1. **第三方依赖**：已确认引入 `@resvg/resvg-js`；配套引入官方未裁剪 `HarmonyOS_Sans_SC_Regular.ttf` / `HarmonyOS_Sans_SC_Bold.ttf` 离线字体至 `packages/core-domains/assets/fonts/`（P0-1）。
2. **`PRO`/`ENTERPRISE` 多词批量与竞品跟写（BR-01 / P1-6）**：本期在 `batch-generate` 一并扩展 `keywordIds[]`（最多 5 词且总变体 ≤ 20）与可选 `competitorCitationContext`（限 `PRO`/`ENTERPRISE`）。
3. **小红书/抖音审核中桌面端二次回查（FR-10 / P0-6）**：本期新增 `xiaohongshu.backfill_url` 与 `douyin.backfill_url` 两个 0 积分桌面端回查驱动及 BullMQ 定时回查任务（发布后 15min / 2h / 6h 自动回查作品列表，超 24h 停止轮询并保留人工补填入口）。
4. **「企业设置」行业区宿主页与权限（UI-01 / P1-1, P1-3）**：新增独立路由 `/settings/company` 承载「企业设置」行业区，`PATCH /api/v1/merchant/tenant/profile` 严格限定 `tenant_owner` 可修改，且保存后立即失效公开 SSR Redis 缓存。

### L4 风险不变量与保证矩阵（风险评审契约）

| 不变量 ID | 不可破坏条件（对应 PRD） | 代码级保证机制 | 失败后状态与恢复动作 | 验证入口与反例 |
|---|---|---|---|---|
| **INV-01** | **逾额预检最前置、套餐梯度与 0 扣分执行**（BR-01, AC-02） | `batchGenerateVariants` 最前置校验订阅活跃与积分账户未冻结，按真实 `ModelTarget` 单次最大 Hold × 1.3（含 L3 修复冗余）× 待跑变体数做只读预检（402 `BILLING_INSUFFICIENT_CREDITS`）；各渠道经 `modelRuntime.chat.invoke(..., { outputSchema })` 独立 `Hold/Commit/Release`；`TRIAL` 限 1 词 × 1 渠并走 `lockOrCreateTenantState` 校验/占位 `trialDraftUsed`（全失败回滚）；`batchDispatch` 最前置校验 `allowAutoPublish` 拦截 `TRIAL`；6 个新桌面端驱动（4 发布 + 2 回查）不配 `meterKey`（0 积分，不调 `estimateAndHold`）；`GEO_PLAN_UPGRADE_REQUIRED` 注册至 `PORTAL_FORBIDDEN_KEEP_CODES` | 预检失败：0 扣费、不落草稿、不弹审批卡；单渠道模型超时：释放该渠道 `Hold`，同批已成功渠道保留落库，允许幂等重放仅补跑失败项 | 真机 PG+Redis 集成测试（紧余额并发 402 + `TRIAL` 限额/403 + 单渠道异常容错） |
| **INV-02** | **行业合规 + 小红书/抖音反导流硬闸门**（BR-02, AC-03） | 反导流规则引擎下沉至 `packages/compliance/src/domain/anti-diversion.ts` 并内聚进 `ComplianceGuardService.checkFields`/`rewriteFields`（当 `channel ∈ {'XIAOHONGSHU', 'DOUYIN'}` 强制触发）；复用 `normalizeWithIndexMap` 保留原文精确 `[start, end]` 并输出标准 `ComplianceHit` 驱动 `ComplianceHighlightedText`；工作台 `ComplianceRewriteCard` 与 `useWorkbenchController.ts` 透传 `channel`/`industry`；934 `generateDraft` 与 933 `batchGenerateVariants` 均对小红书/抖音禁拼 `softAttributionCode`；`batchGenerateVariants` **先过合规再渲染上传 3:4 信息卡至 COS**；`batchDispatch` 服务端全字段（含 `summary`/`infoCardSlides`）二次强检（422） | 命中拦截：稿件保持 `DRAFT` + `complianceState='REJECTED'`，不上传违规信息卡至 COS，工作台单卡 `compliance_rewrite` 原位高亮并复检全绿后方可进入审批/派发 | 单测（微信号变体/插空/座机 400/短链/精确索引映射）+ 工作台二次复检 + 绕过前端直调派发 422 集成测试 |
| **INV-03** | **两级行业 SSOT 与存量零破坏**（BR-03, AC-01） | 保留 `TENANT_INDUSTRIES`（8 大类）与 `tenants.industry` 不变；新增可空 `tenants.sub_industry`（19 细分赛道：7 精调 + 12 大类兜底）并校验父子归属（错配 422）；废弃 `GEO_INDUSTRY_LABELS`（同步改造 4 处引用）；`0052` 迁移按统一映射（含 `pet_service → retail/mom_baby_pet`、`fitness → culture_tourism/sports_fitness`）用临时表 `GROUP BY` 重建图谱并清洗 `draft_snapshot_json._route.industryCode`；打通 `Playbook.schemaOrgType → renderPublicAnchorHtml` | 存量无 `subIndustry` 租户自动回落一级大类方案；`PATCH /api/v1/merchant/tenant/profile`（仅 `tenant_owner`）更新行业元数据并立即失效 SSR Redis 缓存，绝不覆盖门店地址/电话/FAQ 事实字段 | 单测（8 大类/19 赛道/非法组合 422）+ 迁移幂等与冲突合并测试 + `/directory` 零英文裸枚举断言 |
| **INV-04** | **桌面端幂等防重发、场景隔离与临时文件零残留**（BR-04, AC-04） | `batchGenerateVariants` 最前置按 `idempotencyKey` 前缀查库并校验参数指纹（同键异参 409）；`batchDispatch` 事务行锁 `FOR UPDATE` + CAS + 错峰 `schedule_nonce` + 过期扫表补偿；离线按 `allowOfflineQueue` 真实对接 `desktopRepository.enqueueOfflineExecution`；`slot-manager.ts` 集中实现 `idempotencyKey` 本地去重（内存 + `userDataDir` 24h 持久化）与顶层 `finally` 无条件 `fs.rm(execTempDir, { recursive: true, force: true })`；入库与设备下载均校验 `mediaFileIds` 属于白名单场景防跨场景越权 | 派发异常单渠道隔离不阻断同批其他渠道；`onSyndicateExecutionSettled` 放行 `['DISPATCHING', 'NEED_HUMAN']`；连续 2 次风控（`DESKTOP_HUMAN_TAKEOVER_TIMEOUT`/`PLATFORM_RISK_BLOCKED`）自动提示 `COPY-07` 降级 | `apps/desktop-agent` 驱动与 `slot-manager` 单测（重放/超时/`NEED_HUMAN`/`finally` 清零）+ 设备越权 403 集成测试 |
| **INV-05** | **多租户严格隔离与信源图谱零泄密**（BR-05, AC-06） | 新增字段与查询全部走 `createTenantScope(tx, tenantId)` / 显式必填 `tenantId: TenantId` + `FORCE RLS`；`geo/adapters.ts` 透传真实 `ctx.role`/`ctx.storeId` 禁止伪造 `tenant_owner`；`extractCanonicalContentKey` 精准区分百家号 `?id=`、公众号 `?__biz=&mid=&idx=`/`/s/<slug>`、头条 `m.toutiao.com/is/<id>`，杜绝全域碰撞；探针结算在当前 `tenantId` 内幂等重算赋值；`geo_source_authority_graph` 物理无 `tenant_id`，游标流式聚合（过滤已删除租户），查询强制显式传 `subIndustryCode` 并提供 `AnyDbTx` 只读脱敏入口 | 跨租户 SQL 触发运行时 `TenantIsolationViolationError` 熔断；图谱重建失败保留上一次有效快照，不清空旧权重 | 多租户 PG 集成测试（租户 B 同域/百家号/公众号文章不误标租户 A + 管理端响应零 `tenantId`/URL 断言） |

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心闭环**：打通「**两级行业体系（8 大类 + 19 细分赛道）→ 声明式行业增长方案 → 信源驱动选渠与真实模型一稿多态（支持 PRO 多词批量与竞品跟写）→ 先合规反导流后 3:4 干货信息卡离线渲染 → 工作台 `HITL_DECISION` 强事务审批与日频错峰护栏 → 935 四渠道双模式发布 + 二次回查驱动 → 探针等价回链幂等命中标与管理端两级图谱下钻**」。
- **复用优先（零平行逻辑）**：
  - 复用 `packages/shared` 的 `TENANT_INDUSTRIES`、A2UI 五类动作契约与 `LiquidSurfaceFrame`；
  - 复用 `packages/core-domains/src/geo/` 的 934 寄生分发状态机、托管名片 SSR 渲染与探针结算队列；
  - 复用 `packages/compliance`（980）的 `ComplianceGuardService`、`normalizeWithIndexMap` 与 `compliance_rewrite` 单卡；
  - 复用 `packages/model-runtime` 的 `chat.invoke(..., { outputSchema })` 与 `Hold/Commit/Release` 计量；
  - 复用 `apps/desktop-agent`（935）的 `DesktopActionDriver` 规范、993 凭证截图闭环与 `enqueueOfflineExecution` 24h 离线待领队列；
  - 复用 `packages/core-domains/src/file/` 的 `FileScenePolicyRegistry`、`FileQueryPort` 与 `fileService.ingestServerStream`。
- **明确不做**：管理端行业模板可视化配置后台、独立商家视觉素材库、短视频剪辑与视频号/抖音视频发布、934 历史遗留重构。
- **UI 门禁**：严格对齐 [灵枢 AI V4 设计稿](../../../docs/design/lingshu-design-v4.html) 与 [lingshu-ui-ux](../../../.agents/skills/lingshu-ui-ux/SKILL.md)（零紫色、`#0073EB`、业务层零原生表单控件、工作台零 `Drawer`、五类动作契约 U7/U8、新增 `@lingshu/ui` 组件登记画廊 U5、前端严禁暴露 Schema.org 英文 `@type` 与裸内部 ID），任务分解中纳入 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Client["前端与执行端"]
        WM["web-merchant<br/>注册 · /settings/company 企业设置<br/>工作台 geo_multi_syndicate + 居中精修 Modal<br/>/growth/geo 内容分发 DataTable · /settings/desktop"]
        WA["web-admin<br/>GEO 治理 · 信源图谱两级下钻"]
        DA["desktop-agent (935)<br/>4 发布驱动 + 2 回查驱动<br/>slot-manager 本地去重 & finally 临时目录清零"]
    end

    subgraph Shared["packages/shared (SSOT)"]
        SH["TENANT_SUB_INDUSTRIES · desktop.ts(DESKTOP_PLATFORMS)<br/>GEO_SYNDICATE_CHANNELS(7+1) · AUTO_DRAFT · SCHEDULED<br/>GeoMultiSyndicateCardPropsSchema · GEO_PLAN_UPGRADE_REQUIRED"]
    end

    subgraph Core["apps/api & packages/core-domains & apps/job-worker & apps/agent-worker"]
        REG["GeoIndustryPlaybookRegistry<br/>8大类+7精调/12兜底 · 三级回退链 · SSR @type"]
        SYN["GeoSyndicateService<br/>幂等重放 → 余额/TRIAL 预检 → model-runtime 并发改写<br/>→ 先 980+反导流合规 → 后干货信息卡渲染 → 日频/错峰/离线"]
        CMP["980 ComplianceGuardService<br/>内聚反导流双路扫描 + normalizeWithIndexMap 精确索引"]
        INF["ResvgInfoCardRenderer Adapter<br/>HarmonyOS_Sans_SC_*.ttf 离线渲染 3:4 PNG → COS"]
        PRB["ProbeSettler & Backfill & SourceGraphRebuild<br/>全平台内容ID归一化幂等重算 + 名片引用统计 + 游标流式图谱"]
        HITL["geo-approvals.ts (L2_INLINE_CONFIRM)<br/>geo_batch_syndicate_dispatch 真实 approvalId 闭环"]
    end

    subgraph Infra["基础设施（全环境真实中间件）"]
        PG["PostgreSQL 16 (Migration 0052 + FORCE RLS)"]
        RD["Redis 7 (在线态/SSR缓存) + BullMQ (错峰/补偿/回查/结算)"]
        COS["腾讯云 COS (geo/infocards & geo/syndicate_media & 993 存证)"]
    end

    WM --> SYN & HITL
    WA --> PRB
    SYN --> REG & CMP & INF & RD & PG
    INF --> COS
    SYN -.->|"WSS 派发 / enqueueOfflineExecution"| DA
    DA -.->|"设备白名单短效下载 / 993 存证上传"| COS
    DA -.->|"终态回调 / 二次回查 → BullMQ"| PRB
    PRB --> PG
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D1：两级行业 SSOT 与图谱非空复合键** | 保留 `tenants.industry`（8 大类），新增可空 `tenants.sub_industry`（19 细分赛道：7 精调 + 12 大类兜底）；`geo_source_authority_graph.sub_industry_code` 用 `NOT NULL DEFAULT ''`；`0052` 用临时表 `GROUP BY` 聚合重建冲突行并清洗 `_route.industryCode`；新增 `/settings/company`（仅 `tenant_owner` 可改）并失效 SSR 缓存 | 同步更新 4 处 `GEO_INDUSTRY_LABELS` 引用（含 `AdminGeoGovernancePage.tsx`）与注册链路 | **已确认**（P1-1, P1-3） | [§2.1.1](#211-数据结构设计) / [CODE_DESIGN §1](CODE_DESIGN.md#1-共享契约错误码与-a2ui-协议packagesshared) |
| **D2：3:4 干货信息卡离线字体与分层渲染** | **已获准引入 `@resvg/resvg-js`**；配套引入未裁剪官方 `HarmonyOS_Sans_SC_Regular.ttf` + `HarmonyOS_Sans_SC_Bold.ttf` 至 `packages/core-domains/assets/fonts/`（`import.meta.url` 解析，绝不使用 `.woff2`）；纯函数 `geo-infocard-layout.ts` 实现中英文视觉宽折行（`<tspan>`），`@resvg/resvg-js` 下沉至 Infra Adapter `ResvgInfoCardRenderer` | 资产包增加约 16MB 离线 `.ttf`（与 `docs/design/fonts/*.woff2` 前端网页字体物理隔离，互不影响） | **依赖已确认**（P0-1 已闭环） | [§2.3.3](#233-34-干货信息卡无图兜底渲染引擎) / [CODE_DESIGN §2.4](CODE_DESIGN.md#24-34-干货信息卡纯函数排版--infra-渲染适配器p0-1) |
| **D3：一稿多态真实模型改写（含多词批量/竞品跟写）与积分防线** | 对接真实 `modelRuntime.chat.invoke(..., { target, outputSchema, maxOutputTokens })`；扩展 `keywordIds[]`（PRO/ENTERPRISE 最多 5 词、总变体 ≤ 20）与 `competitorCitationContext`；最前置按 `maxHold × 1.3 × pendingPairs` 动态预检余额并校验账户未冻结/订阅活跃；`TRIAL` 限 1 词 × 1 渠并走 `lockOrCreateTenantState` 占位 `trialDraftUsed`；最前置按 `idempotencyKey` 查库重放（同键异参 409） | 相比固定 10 点估算略保守，但彻底杜绝 3 路并发紧余额第 3 路 402 穿透；保留 `GEO_REWRITE_MOCK=true` 仅作无密钥单测 | **已确认**（P0-3, P0-5, P1-6） | [§2.3.2](#232-一稿多态真实模型改写多词批量与积分结算) / [CODE_DESIGN §3.1](CODE_DESIGN.md#31-一稿多态真实模型改写支持多词批量与竞品跟写p0-2-p0-3-p0-5-p1-6) |
| **D4：文件场景策略、设备安全下载与桌面端真实驱动契约** | 注册 `geo/infocards`（`SERVER_ONLY`）与 `geo/syndicate_media`（`CLIENT_PRESIGN`）；新增 `packages/shared/src/desktop.ts` 统一小写 `DESKTOP_PLATFORMS`；设备端路由 `/api/v1/public/desktop/executions/:executionId/files/:fileId/presign-download` 复用 `assertExecutionOwnedByDevice` + 场景白名单 + `fileQueryPort.getSignedReadUrl(tenantId, fileId, 120)`；`slot-manager.ts` 集中做 `idempotencyKey` 去重与顶层 `finally` 清空 `execTempDir`；4 发布 + 2 回查驱动严格对齐 `DesktopActionDriver`（不配 `meterKey` 0 积分） | 需在 `api` 与 `job-worker` 均注册新文件场景策略；彻底消除同租户跨场景越权读取风险 | **P0-4/P0-5/P1-4/P1-5 已闭环** | [§2.3.5](#235-935-桌面端四渠道驱动二次回查与安全临时文件闭环) / [CODE_DESIGN §4](CODE_DESIGN.md#4-桌面端安全下载本地去重与驱动骨架appsdesktop-agent--appsapi) |
| **D5：工作台 `HITL_DECISION` 事务链与错峰补偿** | 在 `geo-approvals.ts` 注册 `geo_batch_syndicate_dispatch`（`L2_INLINE_CONFIRM`）与 `HitlCustomCardBuilder`；「确认派发」「全部存草稿」「错峰排队」统一收敛为 `HITL_DECISION`（经 `editedArgs` 传递模式与可选 `scheduleAt`），移除 `geo.schedule_delayed_dispatch` 的 `DIRECT_API` 键；错峰带 `schedule_nonce` 防误消费 + 5 分钟扫表补偿 + 取消统一回退 `PENDING_APPROVAL` | 审批单与业务执行状态强一致，杜绝刷新后按钮复活 | **P0-5/P0-7/P2-2 已闭环** | [§2.3.6](#236-安全日频软护栏与错峰延迟排队) / [CODE_DESIGN §3.2~3.3](CODE_DESIGN.md#32-批量派发日频护栏错峰-nonce-防误消费与离线入队p0-2-p0-3-p0-5-p1-3) |
| **D6：全平台内容 ID 归一化、幂等重算与审核中二次回查** | `extractCanonicalContentKey` 补全 `baijiahao:<id>`、`wxmp:<__biz>:<mid>:<idx>`/`wxmp:s:<slug>`、`m.toutiao.com/is/<id>`；探针结算与 30 天补标改为基于本租户 `SUCCEEDED` 探针结果幂等重算赋值；补齐名片页引用统计；新增小红书/抖音 `backfill_url` 驱动与 15min/2h/6h 定时回查任务 | 新增 2 个只读回查驱动（静默执行不打扰商家），彻底闭环 `FR-10` | **已确认**（P0-6） | [§2.3.7](#237-探针引用等价回链命中二次回查与两级信源图谱) / [CODE_DESIGN §2.2](CODE_DESIGN.md#22-平台级内容-id-等价归一化与域名校验p0-6) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增单一迁移文件 `packages/db/migrations/0052_geo_extended_channels_and_sub_industry.sql`（严格逻辑外键，零 `FOREIGN KEY` / `REFERENCES`，全表全字段带中文 `COMMENT`）：

1. **`tenants` 表增量（1 列）**
   - `sub_industry TEXT`（可空，中文注释：`二级细分赛道编码，须归属于 industry 大类，NULL 表示使用一级大类通用方案`）。
   - 索引：`idx_tenants_industry_sub (industry, sub_industry)`。
2. **`geo_anchor_pages` 表增量（3 列 + 存量迁移）**
   - `sub_industry_code TEXT`（可空，中文注释：`二级细分赛道编码，与 tenants.sub_industry 同步`）；
   - `ai_cited_count INTEGER NOT NULL DEFAULT 0`（中文注释：`品牌名片页被 AI 探针直接引用的累计命中次数`，承接 `FR-10`）；
   - `last_cited_at TIMESTAMPTZ`（中文注释：`品牌名片页最近一次被 AI 探针引用的时间`）。
   - 索引：更新 `idx_geo_anchor_pages_directory (index_state, city, industry_code, sub_industry_code, updated_at) WHERE deleted_at IS NULL`。
   - 存量幂等迁移 SQL（与 `CODE_DESIGN.md §1.1` 100% 一致）：
     - `catering → local_food / NULL`、`dental → beauty_health / dental`、`medical_beauty → beauty_health / medical_beauty`、`home_decor → home_service / home_decor`、`auto_service → home_service / home_maintenance`、`pet_service → retail / mom_baby_pet`、`fitness → culture_tourism / sports_fitness`、`b2b_saas → b2b_service / b2b_saas`、`legal|finance → b2b_service / legal_finance`；
     - 同步清洗 `draft_snapshot_json` 与 `published_snapshot_json` 中的 `_route.industryCode`（P1-1）。
3. **`geo_syndicate_contents` 表增量（15 列，全部有明确访问路径）**
   - `batch_group_id TEXT`：一稿多态批次号；
   - `batch_idempotency_key TEXT`：批次级幂等键（精确等值索引查询，替代 `LIKE` 前缀查）；
   - `batch_fingerprint TEXT`：排序归一化后的请求参数指纹（用于同键异参返回 409，P0-5）；
   - `tags_json JSONB NOT NULL DEFAULT '[]'::jsonb`：平台话题标签数组；
   - `media_file_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb`：配图/3:4 信息卡 COS `fileId` 有序数组（1~9 张）；
   - `media_source TEXT NOT NULL DEFAULT 'NONE'`：配图来源（`NONE` / `STORE_PHOTO` / `UPLOADED` / `INFOCARD_AUTO` / `AI_GENERATED`）；
   - `info_card_slides_json JSONB NOT NULL DEFAULT '[]'::jsonb`：干货信息卡结构化文案（用于 `batchDispatch` 二次合规强检与重绘，P0-2）；
   - `target_slot_id TEXT`：拟派发/已派发桌面端槽位 ID；
   - `dispatched_at TIMESTAMPTZ`：实际进入派发/发布的时间（用于东八区今日已发频次统计，修正原 `created_at` 错位，P1-3）；
   - `scheduled_at TIMESTAMPTZ`：错峰排队计划派发时间（状态为 `SCHEDULED` 时非空）；
   - `schedule_nonce TEXT`：错峰排队防误消费令牌（取消重排后旧延迟任务凭 nonce 幂等跳过，P0-5）；
   - `canonical_content_key TEXT`：平台级等价内容标识（如 `xhs:66a1b2...`、`baijiahao:12345...`、`wxmp:...`）；
   - `ai_cited_count INTEGER NOT NULL DEFAULT 0`：被 AI 引擎引用命中次数（幂等重算赋值）；
   - `cited_engines_json JSONB NOT NULL DEFAULT '[]'::jsonb`：命中该内容回链的 AI 引擎集合；
   - `last_cited_at TIMESTAMPTZ`：最近一次被探针确认引用的时间；
   - `consecutive_risk_failures INTEGER NOT NULL DEFAULT 0`：连续风控/验证失败次数（≥ 2 触发前端 `COPY-07`）。
   - 索引（P1-3 对齐）：
     - `idx_geo_syndicate_contents_tenant_batch (tenant_id, batch_group_id) WHERE deleted_at IS NULL AND batch_group_id IS NOT NULL`
     - `idx_geo_syndicate_contents_tenant_slot_dispatched (tenant_id, target_slot_id, dispatched_at) WHERE deleted_at IS NULL AND publish_status IN ('DISPATCHING', 'PUBLISHED')`
     - `idx_geo_syndicate_contents_tenant_slot_scheduled (tenant_id, target_slot_id, scheduled_at) WHERE deleted_at IS NULL AND publish_status = 'SCHEDULED'`
     - `idx_geo_syndicate_contents_scheduled_due (scheduled_at) WHERE deleted_at IS NULL AND publish_status = 'SCHEDULED'`（供 5 分钟错峰扫表补偿使用）
     - `idx_geo_syndicate_contents_tenant_canonical (tenant_id, canonical_content_key) WHERE deleted_at IS NULL AND canonical_content_key IS NOT NULL`
4. **`geo_probe_results` 索引增量（P1-2）**
   - `idx_geo_probe_results_tenant_succeeded_created (tenant_id, created_at DESC) WHERE status = 'SUCCEEDED'`（加速 30 天历史补标）；
   - `idx_geo_probe_results_succeeded_created (created_at DESC) WHERE status = 'SUCCEEDED'`（加速跨租户 90 天游标流式图谱重建）。
5. **`geo_source_authority_graph` 表增量（物理无 `tenant_id`，严格脱敏，P1-1 & P1-2）**
   - `sub_industry_code TEXT NOT NULL DEFAULT ''`（`''` 表示一级大类聚合行）；
   - 迁移 SQL 采用**临时表 `GROUP BY` 聚合合并**归一化后的冲突行（如 `legal` + `finance` 合并至 `b2b_service / legal_finance`），再重建唯一索引 `uq_geo_source_graph_key (industry_code, sub_industry_code, engine, cited_domain, content_form_tag, window_days)` 与排序索引 `idx_geo_source_graph_rank`，杜绝直接 `UPDATE` 撞 23505 唯一约束。

#### 2.1.2 数据流设计

**主链路：一稿多态生成（含多词/竞品）→ 先合规反导流 → 后 3:4 干货信息卡 → `HITL_DECISION` 强事务审批 → 935 执行 / 错峰 / 离线 → 二次回查与探针命中**

```mermaid
sequenceDiagram
    actor M as 商家 (web-merchant)
    participant API as apps/api / agent-worker
    participant MR as model-runtime (chat.invoke)
    participant CG as 980 Compliance + 内聚反导流
    participant IC as ResvgInfoCardRenderer (TTF)
    participant BQ as BullMQ / 935 Desktop Gateway
    participant DA as desktop-agent (slot-manager + 驱动)
    participant COS as 腾讯云 COS

    M->>API: POST /api/v1/merchant/geo/syndicate/batch-generate (keywordIds[], channels[], competitorCtx?)
    API->>API: 1. 套餐/多门店/配图场景校验 + 幂等重放检查 + 最前置动态余额预检 / TRIAL 占位
    alt 余额不足 / 账户冻结 / 套餐越权
        API-->>M: 402 BILLING_INSUFFICIENT_CREDITS (0扣费) / 403 GEO_PLAN_UPGRADE_REQUIRED
    end
    par 有界并发 (concurrency=3) 改写待跑变体
        API->>MR: chat.invoke(ctx, { target, outputSchema, maxOutputTokens })
        MR-->>API: 渠道原生变体 (title, summary, body, tags, infoCardSlides)
    end
    API->>CG: checkFields(industry, channel, 全字段 + 反导流双路扫描)
    CG-->>API: complianceState (PASS / REJECTED + 精确 [start,end] hits)
    opt 合规 PASS 且小红书/抖音无实拍图
        API->>IC: renderSlidePng (HarmonyOS_Sans_SC_*.ttf, 自动折行 3:4 PNG)
        IC->>COS: ingestServerStream (geo/infocards) 落盘 3~4 张 PNG
        COS-->>API: mediaFileIds[]
    end
    API->>API: 创建 hitl_approvals (geo_batch_syndicate_dispatch) 并返回 geo_multi_syndicate 卡

    M->>API: HITL_DECISION (approvalId, editedArgs: items[], mode, scheduleAt?, allowOfflineQueue?)
    API->>API: allowAutoPublish 校验 + 单渠道隔离循环 + 二次全字段合规强检 (422)
    alt 错峰排队 (scheduleAt)
        API->>BQ: 状态置 SCHEDULED + schedule_nonce + 入队延迟任务 (含 5min 扫表补偿)
    else 立即派发 (在线槽位)
        API->>BQ: CAS 置 DISPATCHING + dispatched_at + WSS 派发
        DA->>DA: slot-manager 本地 idempotencyKey 去重 + 建 execTempDir
        DA->>API: POST /api/v1/public/desktop/executions/:id/files/:fileId/presign-download
        DA->>COS: 下载图集至 execTempDir (120s 短效 URL)
        DA->>DA: 拟人发布/存草稿 (风控触发 NEED_HUMAN) + 993 凭证截图上传 + finally 清空 execTempDir
        DA-->>BQ: 上报终态 → geo.desktop-exec-settled (放行 DISPATCHING/NEED_HUMAN)
        opt 小红书/抖音已发布但审核中未出直链
            BQ->>DA: 15min/2h/6h 延迟派发 backfill_url 驱动回查作品列表 → 写 publishedUrl + 30天补标
        end
    else 桌面端离线且 allowOfflineQueue=true
        API->>BQ: desktopRepository.enqueueOfflineExecution (QUEUED_OFFLINE, 24h)
    end
```

**状态机补充（`GeoSyndicatePublishStatus`）**：
- 保持精确 10 态：`DRAFT`、`PENDING_APPROVAL`、`SCHEDULED`、`APPROVED`、`DISPATCHING`、`NEED_HUMAN`、`PUBLISHED`、`DRAFT_SAVED`、`FAILED`、`CANCELLED`（移除首版未定义状态 `PUBLISH_REVIEWING`；小红书/抖音审核中未出直链表示为 `publishStatus = 'PUBLISHED'` + `publishedUrl = null`，由定时回查补填）。
- **取消错峰状态统一（P2-2）**：取消 `SCHEDULED` 任务统一回退为 `PENDING_APPROVAL`（清空 `scheduled_at` 与 `schedule_nonce`），便于商家重新选择时间派发；旧延迟任务消费时比对 `schedule_nonce` 不匹配即幂等跳过。

#### 2.1.3 接口设计（全线对齐真实网关前缀 `/api/v1/*`，P0-4）

严格遵守「管理端与商家端接口入口完全隔离」铁律：

| 端 | 方法与路径 | 权限 / 鉴权 | 核心输入与输出 | 幂等与错误语义 |
|---|---|---|---|---|
| 商家端 | `GET /api/v1/merchant/tenant/profile` | 登录商家 | 返回租户档案（`industry`、`subIndustry`、当前激活行业方案中文摘要，零 Schema.org 英文） | 只读 |
| 商家端 | `PATCH /api/v1/merchant/tenant/profile` | **仅限 `tenant_owner`**（拍板 3） | 入参 `{ industry, subIndustry?: string \| null }`；校验父子归属（422）；事务内更新 `tenants` 并平滑同步 `geo_anchor_pages` 行业字段（保留门店事实），**立即失效公开 SSR Redis 缓存** | 幂等覆盖；非老板返回 403 |
| 商家端 | `GET /api/v1/merchant/geo/industry-playbooks` | 登录商家 | 返回 8 大类与 19 细分赛道目录及中文方案摘要 | 只读 |
| 商家端 | `POST /api/v1/merchant/geo/syndicate/batch-generate` | `content.generate`（老板/店长/运营） | 入参 `{ keywordIds: GeoKeywordId[]`（兼容 `keywordId`）`, channels[], storeId?, mediaFileIds?, competitorCitationContext?, idempotencyKey }`；返回 `{ batchGroupId, effectiveWeightTier, items[], failedChannels[], rateLimitWarnings }` | 最前置幂等重放（同键异参 409）；余额不足 402（0 扣费）；套餐越权 403 `GEO_PLAN_UPGRADE_REQUIRED` |
| 商家端 | `PATCH /api/v1/merchant/geo/syndicate/:contentId` | `content.generate` | 精修弹窗保存（`title`, `summary`, `bodyMarkdown`, `tags`, `mediaFileIds`, `mediaSource`, `expectedUpdatedAt`）；校验 `mediaFileIds` 场景白名单并强制重跑 980 + 反导流合规 | 乐观锁冲突 409；跨场景文件 403 |
| 商家端 | `POST /api/v1/merchant/geo/syndicate/:contentId/regenerate-infocards` | `content.generate` | 先过反导流/行业合规，再重绘 3~4 张 3:4 干货信息卡并转存 COS，更新 `mediaFileIds` | 违规 422；限流保护 |
| 商家端 | `POST /api/v1/merchant/geo/syndicate/batch-dispatch` | `PUBLISH` 需 `content.publish`（老板/店长）；`AUTO_DRAFT` 允许 `content.generate`（含 `store_operator`，P1-3） | 入参 `{ items: [{ contentId, publishMode, targetSlotId, scheduleAt?, allowOfflineQueue?, forceOverDailyLimit? }], idempotencyKey }`；最前置 `allowAutoPublish` 拦截 `TRIAL`；单渠道隔离执行二次全字段合规强检（422）与派发/错峰/离线入队 | 按 `contentId` 行锁 CAS + `idempotencyKey` 幂等；返回 `{ dispatched, scheduled, queuedOffline, failed }` |
| 商家端 | `POST /api/v1/merchant/geo/syndicate/:contentId/cancel-schedule` | `content.publish` | 取消尚未到点的 `SCHEDULED` 错峰任务，统一回退 `PENDING_APPROVAL` 并清空 `schedule_nonce` | 非 `SCHEDULED` 返回 409 |
| 商家端 | `GET /api/v1/merchant/geo/syndicate/channel-metrics` | 登录商家 | 入参 `{ storeId?, windowDays: 7 \| 30 \| 90 }`；返回 7 大渠道聚合矩阵（已发篇数、草稿数、AI 引用命中篇数/命中率、944 关联线索数） | 只读 |
| 桌面端（设备态） | `POST /api/v1/public/desktop/executions/:executionId/files/:fileId/presign-download` | 设备 Token（`authenticateDeviceHeader`） | 复用 `assertExecutionOwnedByDevice`（兼容 `aldg_*`/`dexec_*`，放行 `DISPATCHING`/`RUNNING`/`NEED_HUMAN`），校验 `fileId` 在 `argsJson` 白名单且 `fileQueryPort.getConfirmedFile` 属内容配图场景，签发 120s 短效 URL | 越权/非白名单/非配图场景返回 403 |
| 管理端 | `GET /api/v1/admin/geo/source-graph`（变更） | `platform_admin` | 新增 `subIndustryCode?: string`（大类聚合显式传 `''`）；返回 `{ effectiveTier, sampleCount, items[] }`（断言零 `tenantId`/品牌名/完整 URL） | 只读 |
| 公开 SSR | `GET /directory`（变更） | 公开只读 | 升级 `?industry=&subIndustry=` 筛选，彻底替换为 `TENANT_INDUSTRIES` + `TENANT_SUB_INDUSTRIES` 中文标签 | 只读 + Redis 缓存 |

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `GEO_REWRITE_MOCK` | `apps/api` / `packages/core-domains` 本地无模型密钥单测开关 | `false`（默认调用 `@lingshu/model-runtime` 真实模型） | 进程启动读取 |
| `GEO_INFOCARD_FONT_DIR` | 干货信息卡离线 `.ttf` 字体目录覆盖路径 | 默认经 `import.meta.url` 解析 `packages/core-domains/assets/fonts/`（含 `HarmonyOS_Sans_SC_Regular.ttf` 与 `HarmonyOS_Sans_SC_Bold.ttf`）；缺失时初始化阶段直接抛 `GEO_INFOCARD_FONT_MISSING` 阻断，严禁外链拉取或回退系统字体 | 服务初始化校验并缓存路径 |

### 2.3 分模块详细设计

#### 2.3.1 两级行业体系、声明式 `GeoIndustryPlaybookRegistry` 与企业设置页（P1-1, P1-3）

- **共享契约（`packages/shared/src/enums.ts`）**：保留 `TENANT_INDUSTRIES`（8 项），新增 `TENANT_SUB_INDUSTRIES_BY_PARENT`（19 个二级细分赛道：其中 `medical_beauty`、`dental`、`beauty_salon`、`home_decor`、`home_maintenance`、`b2b_saas`、`legal_finance` 7 个具备精调 Playbook，其余 12 个走所属一级大类通用 Playbook 兜底）。
- **废弃 `GEO_INDUSTRY_LABELS`**：同步更新仓库全部 4 处引用（`packages/shared/src/geo.ts`、`apps/api/src/modules/geo/public-ssr.routes.ts`、`apps/web-merchant/src/pages/growth/GeoAnchor.tsx`、`apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx`）。
- **打通 `Playbook → SSR @type`**：升级 `renderPublicAnchorHtml` 与 `GeoAnchor.tsx`，移除旧 3 项 `GEO_TEMPLATE_CODES` 硬编码绑定，由 `getGeoIndustryPlaybook(industry, subIndustry)` 驱动服务端 JSON-LD `@type` 渲染与前端中文模板名展示。
- **注册链路与 `/settings/company`**：注册 API（`POST /api/v1/auth/register` 等）新增可选 `subIndustry` 并校验归属；在 `apps/web-merchant/src/router/routes.tsx` 的 `MERCHANT_SETTINGS_ROUTES` 新增独立路由 `/settings/company`（「企业设置」），承载两级行业联选与方案摘要条（仅 `tenant_owner` 可保存，保存后调用 `geoPublicCache.invalidateAnchorSlug` + `bumpIndexVersion` 失效公开 SSR 缓存）。

#### 2.3.2 一稿多态真实模型改写、多词批量与积分结算（P0-3, P0-5, P1-6）

- **真实模型调用与 `TRIAL` 豁免**：`GeoContentRewriterPort` 适配器调用 `modelRuntime.chat.invoke(ctx, { target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT }, idempotencyKey, maxOutputTokens: 2048, outputSchema: GeoChannelVariantOutputSchema, messages })`；并在 `packages/model-runtime/src/types.ts` 扩展 `SubCallBillingContext` 支持 `{ mode: 'PLATFORM_WAIVED'; reason: string }`（`runtime-pipeline.ts:412` 置 `isCandidateCostOnly = true`，仅记租户级 COGS、跳过用户 Hold），供 `TRIAL` 免费试写配额内合法免扣分。
- **多词批量与竞品跟写（拍板 1）**：`batchGenerateVariants` 接收 `keywordIds[]`（`TRIAL` 限 1 词 × 1 渠；`LITE` 限 1 词 × 1~7 渠；`PRO`/`ENTERPRISE` 最多 5 词且总变体 ≤ 20）与可选 `competitorCitationContext`（限 `PRO`/`ENTERPRISE`，注入 Prompt 指导在事实完备度与结构上反超竞品引用点）。
- **最前置预检与幂等重放**：
  1. 先校验订阅活跃、套餐梯度、多门店归属（`assertMerchantStoreWritable`）与 `mediaFileIds` 场景白名单；
  2. 按 `batch_idempotency_key` 精确索引查库校验排序后的 `batch_fingerprint`（同键异参 409），已落库变体直接复用原 `batchGroupId`，仅对缺失的 `(keywordId, channel)` 补跑；
  3. `TRIAL` 走 `lockOrCreateTenantState` 校验并占位 `trialDraftUsed`（若全失败回滚 `trialDraftUsed`）；正式版升级 `GeoCreditPrecheckPort.assertSufficientPoints(ctx, requiredPoints)` 内部调用 `creditQueryPort.getSpendableSummary(ctx)`（同时拦截积分账户 `FROZEN` 与退款暂停桶），按 `Math.ceil(pendingPairs.length * maxHoldPerVariant * 1.3)` 执行只读预检（402 零扣费）；
  4. 有界并发 `3` 调用模型 → **先跑 980 行业 + 反导流合规** → 仅对合规通过且无实拍图的小红书/抖音变体渲染并上传 3:4 信息卡。

#### 2.3.3 3:4 干货信息卡无图兜底渲染引擎（P0-1）

- **纯函数排版（`packages/core-domains/src/geo/domain/geo-infocard-layout.ts`）**：零 I/O，按中英文视觉宽度（CJK 1.0em / ASCII 0.56em）实现多行折行（`<tspan>`）与长句字号自适应（26px/30px），严格 XML 转义，零外部 `<image href>`（防 SSRF），显式声明 `font-family="HarmonyOS Sans SC"`。
- **Infra 渲染适配器（`packages/core-domains/src/geo/infra/resvg-infocard-renderer.adapter.ts`）**：封装 `@resvg/resvg-js`，经 `import.meta.url`（或 `GEO_INFOCARD_FONT_DIR`）加载官方未裁剪 `HarmonyOS_Sans_SC_Regular.ttf` 与 `HarmonyOS_Sans_SC_Bold.ttf`（`loadSystemFonts: false`、`defaultFontFamily: 'HarmonyOS Sans SC'`），输出 900×1200 PNG Buffer，经 `fileService.ingestServerStream` 落盘 `geo/infocards` 场景。

#### 2.3.4 980 行业合规与内聚反导流硬闸门（P0-2, P1-5）

- **内聚至 `packages/compliance`**：新增 `packages/compliance/src/domain/anti-diversion.ts`，并将 `scanAntiDiversionHits(channel, text)` 汇入 `ComplianceGuardService` 的 `scanSingleField(snapshot, channel, fieldPath, text)`（同时覆盖 `checkFields` 与 `rewriteFields`/`rewriteSingleText` 二次复检）：
  - **路径 A（保长半角）**：拦截 `http(s)://`/`www.`/短链与域名（含 `p.lingshu.ai`/`bit.ly`/`b23.tv`/`.top`/`.me`/`.cc`）、带横杠/空格手机号、座机与 `400`/`800` 电话、`微信号`/`加我微信`/`加我微`/`v信`/`vx`/`wx` 等常规导流；
  - **路径 B（`normalizeWithIndexMap` 紧凑去干扰符）**：拦截 `微*信abc12345`、`138*1234*5678` 等插空变体，经 `normToOrigStart`/`normToOrigEnd` 精确回溯原文 `[start, end]`，产出完整 `ComplianceHit`（含 `wordId: 'cword_anti_diversion_*'`、`normalizedWord`、`matchedText`、`layer: 'PLATFORM_CHANNEL'`、`suggestedReplacement: null`）驱动 `ComplianceHighlightedText` 精准标红。
- **端到端闭环**：
  - `GeoComplianceCheckPort.checkFields(ctx, fields, options?: { industry?: TenantIndustry; channel?: GeoSyndicateChannel })` 保持兼容可选，并同步升级 `geo-anchor.service.ts`、`geo-async.handlers.ts` 与 `geo-syndicate.service.ts` 全量传入；
  - 在 `packages/shared/src/a2ui-catalog.ts:492` 为 `compliance_rewrite` `.strict()` Schema 增加可选 `channel`/`industry`；升级 `ComplianceRewriteCard`（按接口返回真实 `decision`/`annotations` 更新字段态，不再写死 `'PASS'`）与 `useWorkbenchController.ts` 透传 `channel` 与 `industry`；
  - 同步改造 934 `generateDraft` 与 `GeoContent.tsx` 对小红书/抖音禁拼 `softAttributionCode`。

#### 2.3.5 935 桌面端四渠道驱动、二次回查与安全临时文件闭环（P0-4, P0-5, P1-4, P1-5）

- **文件场景策略注册**：在 `packages/core-domains/src/file/file-scene-policy.registry.ts` 新增 `registerGeoFileScenePolicies(registry)` 并在 `apps/api` 与 `apps/job-worker` 启动期调用：
  - `geo/infocards`：`SERVER_ONLY`，`['image/png']`，上限 2MB，私有读；
  - `geo/syndicate_media`：`CLIENT_PRESIGN`，`['image/png', 'image/jpeg', 'image/webp']`，上限 10MB，`requiredPermissions: ['content.generate', 'content.publish']`。
- **平台枚举统一与权限透传**：新增 `packages/shared/src/desktop.ts` 导出小写 `DESKTOP_PLATFORMS`，同步更新 `public-desktop.routes.ts`（补全 `baijiahao`/`toutiao`/`sohu`，`assertExecutionOwnedByDevice` 增加返回 `argsJson`，`PublicDesktopRoutesDeps` 与 `app.ts` 注入 `fileQueryPort`）与 `geo/adapters.ts`（升级 `GeoDesktopDispatchPort` 接收 `ctx: TenantContext`，透传真实角色/门店，后台错峰/回查任务使用创建者受控上下文快照，严禁硬编码 `tenant_owner`）。
- **离线队列与 `NEED_HUMAN` 结算**：`GeoDesktopDispatchPort.dispatchSyndicatePublish` 新增 `allowOfflineQueue?: boolean` 与 `targetSlotId?: DesktopSlotId`，设备离线且 `allowOfflineQueue: true` 时真实对接 `desktopRepository.enqueueOfflineExecution`（写入 `ledgerEntryId = executionId`，`QUEUED_OFFLINE`，24h 有效）；`GeoDesktopSettledEnqueuePayload` 透传 `actionCode`、`contentId`、`backfillAttempt` 与 `errorCode`；`onSyndicateExecutionSettled` 放行 `['DISPATCHING', 'NEED_HUMAN']` 并依据 `errorCode`（`DESKTOP_HUMAN_TAKEOVER_TIMEOUT` / `PLATFORM_RISK_BLOCKED`）累加 `consecutive_risk_failures`。
- **同步本地去重与 `runPromise` `finally` 清零**：`apps/desktop-agent/src/main/slot-manager.ts` 初始化同步加载 `userDataDir/idempotency-cache.json` 至内存 Map（写入异步落盘），保持 `acceptDispatch` 同步签名（命中 `inFlightKeys` 返回 `{ accepted: false, errorCode: 'DESKTOP_EXECUTION_DUPLICATE_IN_FLIGHT' }` 不 `throw`；命中已完成缓存返回 `{ accepted: true }` 并微任务补发原终态；`*.backfill_url` 不写 24h 缓存），并在 `runPromise` 的 `finally` 块强制 `fs.rm(execTempDir, { recursive: true, force: true })`。
- **6 个新 `DesktopActionDriver`（均不配 `meterKey`，天然 0 积分不调 `estimateAndHold`）**：
  - 4 个发布驱动：`toutiao.article`、`sohu.article`、`xiaohongshu.note`、`douyin.imagetext`（均 `scope: 'BROWSER_SLOT'`、两参数 `execute(ctx, args)`、`PUBLISH`/`DRAFT` 双模式、`NEED_HUMAN` 接管、993 凭证截图直传 COS）；
  - 2 个审核中二次回查驱动（拍板 2）：`xiaohongshu.backfill_url`、`douyin.backfill_url`（后台静默打开创作者作品管理页，按标题匹配提取审核通过直链并截图存证；遇登录过期直接静默跳过不弹窗打扰商家）。

#### 2.3.6 安全日频软护栏与错峰延迟排队（P0-5, P1-3）

- **精准日频统计**：按东八区当日 `00:00:00+08:00` 统计同一 `target_slot_id` 下「今日已派发/已发（`publish_status IN ('DISPATCHING', 'PUBLISHED')` 且 `dispatched_at >= shanghaiDayStart`）」+「排期落在目标日（`publish_status = 'SCHEDULED'` 且 `scheduled_at` 落在目标自然日）」的篇数，对比 `GEO_CHANNEL_DAILY_SOFT_LIMITS`。
- **错峰延迟与双保险补偿**：
  - 在 `packages/shared/src/jobs.ts` 新增 `GEO_SYNDICATE_DELAYED_DISPATCH = 'geo.syndicate-delayed-dispatch'`、`GEO_SYNDICATE_SCHEDULE_SWEEP = 'geo.syndicate-schedule-sweep'` 与 `GEO_SYNDICATE_BACKFILL_URL = 'geo.syndicate-backfill-url'`；
  - 错峰入库写入 `schedule_nonce` 与 `scheduled_at`；消费端先事务锁行原子 CAS（校验 `publishStatus === 'SCHEDULED'` 且 `scheduleNonce` 匹配 → 切 `DISPATCHING`）再派发 935（离线自动 `allowOfflineQueue: true`）；
  - 5 分钟定时扫表任务 `geo.syndicate-schedule-sweep` 扫描 `publish_status = 'SCHEDULED' AND scheduled_at <= NOW() - INTERVAL '1 minute'` 的漏网记录并补派，彻底消除 PG 提交与 Redis 入队之间的非原子双写卡死风险。

#### 2.3.7 探针引用等价回链命中、二次回查与两级信源图谱（P0-6, P1-2, P1-6）

- **全平台内容 ID 等价归一化（`geo-citation-matcher.ts`）**：覆盖小红书 `xhs:<id>`、头条 `toutiao:<id>`（含 `m.toutiao.com/is/<id>`）、抖音 `douyin:<id>`、搜狐 `sohu:<id>`、知乎 `zhihu:p:<id>`/`zhihu:a:<a>`、**百家号 `baijiahao:<id>`**、**公众号 `wxmp:<__biz>:<mid>:<idx>` / `wxmp:s:<slug>`**；`submitBacklink` 强校验 URL 域名归属目标 `channel`。
- **幂等重算防重复计数 & 名片页引用统计**：
  - 探针结算（与 `markProbeResultTerminal` 同事务）及 `submitBacklink`/二次回查触发 30 天补标时，均对本租户 `SUCCEEDED` 探针结果按 `canonical_content_key` 去重后做**幂等重算赋值**（`ai_cited_count = COUNT(DISTINCT probe_result_id)`、`cited_engines_json` 为去重引擎集合），彻底消除重复累加；
  - 若探针引用链接命中本租户 `geo_anchor_pages` 公开 URL，同步幂等更新 `geo_anchor_pages.ai_cited_count` 与 `last_cited_at`（闭环 `FR-10`）。
- **审核中二次回查闭环（拍板 2 & R2-P0-B 闭环）**：
  - `onSyndicateExecutionSettled` 收到小红书/抖音 `PUBLISHED` 但 `publishedUrl === null` 时，自动入队第 1 档 `geo.syndicate-backfill-url`（`attempt = 1`，延迟 15min，独立 `idempotencyKey = geo_backfill:${contentId}:attempt_1`）；
  - 消费端派发前前置短路：若 `content.publishedUrl !== null` 或 `now - dispatchedAt > 24h` 直接幂等跳过；**禁用 `allowOfflineQueue`**（设备离线或槽位忙时静默推进下一档，绝不占用离线队列或阻塞正式发布）；
  - `desktop-wss-handlers.ts` 在 `GeoDesktopSettledEnqueuePayload` 透传 `actionCode`、`contentId`、`backfillAttempt` 与 `errorCode`，`geo-async.handlers.ts` 按 `actionCode` 独立路由至 `syndicateService.onBackfillUrlSettled`：若命中直链且原稿件仍为 `PUBLISHED && !publishedUrl`，回写 `publishedUrl` + `canonical_content_key` 并触发 30 天探针补标；若未命中且 `attempt < 3` 且距 `dispatchedAt < 24h`，由该方法推进下一档延迟（`attempt 2: 2h` → `attempt 3: 6h`）；回查驱动遇登录过期正常返回 `{ found: false, skippedReason: 'LOGIN_EXPIRED' }` 不报 `FAILED`（不致槽位卡 `BUSY`）。
- **两级信源图谱流式重建（P1-2）**：
  - `sourceGraphRebuild` 改为按 `(created_at, id)` 游标分页（每页 2000 条）流式增量归并内存 `Map`（严禁全量样本 `push` 进数组防 OOM），并 `INNER JOIN tenants ON deleted_at IS NULL` 过滤已删除租户；
  - 图谱查询方法强制显式传 `subIndustryCode`（大类聚合传 `''`），并提供接受 `AnyDbTx` 的只读脱敏查询供商家侧在 `TenantTx` 内无冲突读取；
  - `channel-metrics` 944 线索归因口径：按 `leadAttributionQuery` 关联 `sourceChannel = 'GEO_CONTENT'` + `sourceObjectId` 聚合到对应渠道（禁口令渠道如小红书/抖音无软归因线索时准确返回 `0`，绝不编造）。

#### 2.3.8 工作台 `HITL_DECISION`、数字员工与前端 UI/UX 升级（P0-7, P1-7）

- **`HITL_DECISION` 完整事务链**：在 `apps/agent-worker/src/system-packs/geo-approvals.ts` 注册 `geo_batch_syndicate_dispatch`（`L2_INLINE_CONFIRM`）与 `HitlCustomCardBuilder`；「确认派发」「全部存草稿」「错峰排队」全部走 `HITL_DECISION`（经 `editedArgs` 传递最终渠道选择、模式与可选 `scheduleAt`），彻底移除 `geo.schedule_delayed_dispatch` 的 `DIRECT_API` 键；`geo.save_variant_edit` / `geo.regenerate_infocards` 完成后由 `useWorkbenchController.ts` 原地 `patchSurfaceCardProps` 并 `refreshSessionDetail` 同步卡片标题/图集/合规态。
- **前端改造补齐（P1-7）**：
  - `apps/web-merchant`：注册页 + 新增 `/settings/company` 独立企业设置页（`UI-01`）；工作台 `geo_multi_syndicate` 业务卡与居中精修 `Modal`（`UI-02`，零 `Drawer`）；`/growth/geo`「内容分发」Tab 升级为 7 渠道横排胶囊条 + `DataTable`（操作列 `sticky: 'right'`）与 AI 引用命中标（`UI-03`）；`/settings/desktop` 与 `desktop-overview.ts` `PLATFORM_LABELS` 补齐 `baijiahao`/`toutiao`/`sohu`/`xiaohongshu`/`douyin` 中文名与槽位入口（`UI-04`）。
  - `apps/web-admin`：`AdminGeoGovernancePage.tsx` 升级三联筛选与生效层级标签（`UI-05`），组件库新卡登记至 `apps/web-admin/src/gallery/registry.ts`（门禁 U5）。

### 2.4 供评审的代码设计（for review check）

核心类型契约、反导流双路扫描、纯函数信息卡折行排版与 Infra 渲染适配器、一稿多态多词/竞品改写与最前置预检、错峰与单渠道隔离、工作台 `HITL_DECISION` 注册、设备白名单预签名下载、`slot-manager` 本地去重与 `finally` 清零、以及 4 发布 + 2 回查驱动骨架已完整展开至 **[CODE_DESIGN.md](CODE_DESIGN.md)**：

- [CODE_DESIGN §1：共享契约、错误码与 A2UI 协议](CODE_DESIGN.md#1-共享契约错误码与-a2ui-协议packagesshared)
- [CODE_DESIGN §2：领域纯函数、反导流与信息卡渲染](CODE_DESIGN.md#2-领域纯函数与合规引擎零-io)
- [CODE_DESIGN §3：核心应用服务、计费幂等与 HITL 注册](CODE_DESIGN.md#3-核心应用服务与并发幂等计费防线packagescore-domainssrcgeo)
- [CODE_DESIGN §4：桌面端安全下载、本地去重与驱动骨架](CODE_DESIGN.md#4-桌面端安全下载本地去重与驱动骨架appsdesktop-agent--appsapi)

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：平台创作者后台 DOM 改版** | 对应发布或回查驱动定位失败 | 多候选语义选择器（`aria-label`/`placeholder`/`role` 优先）+ 失败即时 993 截图存证 + 连续 2 次风控自动引导 `COPY-07` 降级 | `desktop-agent` 选择器回退单测 + 真机联调 |
| **R2：`@resvg/resvg-js` 跨平台 NAPI 二进制与离线 TTF 字体渲染** | 无系统字体容器下文字空白或体积超限 | 随仓打包官方未裁剪 `HarmonyOS_Sans_SC_{Regular,Bold}.ttf`，`loadSystemFonts: false` + 显式 `font-family="HarmonyOS Sans SC"` | CI（Linux x64）与本地（macOS arm64）无系统字体渲染 PNG 非空像素占比 + 体积/耗时断言 |
| **R3：存量 `geo_source_authority_graph` 合并撞唯一索引 23505** | `0052` 迁移中断 | 迁移 SQL 使用临时表 `GROUP BY` 聚合合并 `legal`+`finance` 等同目标行后再建唯一索引 | 真机 PG 含重复旧编码夹具的迁移回归测试 |
| **R4：设备端预签名下载跨场景越权** | 恶意/低权传入 `kyb/business_license` 的 `fileId` | 入库与设备下载双端校验 `fileQueryPort.getConfirmedFile` 属于 `geo:infocards`/`geo:syndicate_media`/`geo:anchor_photos` 白名单 | API 越权反例集成测试（403） |
| **R5：反导流漏杀或工作台复检假绿标** | 商家小红书/抖音账号限流封号 | 反导流内聚至 `ComplianceGuardService`、双路扫描 + `normalizeWithIndexMap` 精确高亮、`useWorkbenchController` 透传 `channel`/`industry` | 反导流混淆正反例单测 + 工作台二次复检集成测试 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **存量租户与 `geo_anchor_pages` / `geo_source_authority_graph`** | 兼容；`tenants.sub_industry` 可空，`0052` 幂等合并归一化旧 12 项编码并清洗 `_route.industryCode` | 无 breaking change；旧 `/directory` 参数平滑重定向 | 先执行 DB 迁移 `0052`，再发 `api` / `job-worker` / `agent-worker` |
| **旧版 `desktop-agent` 连接新版 `api`** | 兼容；按 `desktop_devices.capabilities` 检查动作码，旧端缺失新驱动时提示升级或降级图文包 | 无崩溃；旧端继续执行知乎/百家号/公众号与探针 | 后端先行，桌面端同步发布 |
| **存量 934 `geo_publish_approval_card` 与 `GeoComplianceCheckPort`** | 兼容；保留既有 `geo_publish_approval_card`；`checkFields` 第 3 参数 `options` 兼容可选 | 历史对话流 100% 正常回放 | 随 `web-merchant` 同步发布 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、错误码、模型豁免与 A2UI 协议** | D1, D3, D4, D5 | 新增 `packages/shared/src/desktop.ts`（由 `index.ts` 导出）；修改 `enums.ts`, `geo.ts`, `ids.ts`（`IdFactory.geoSyndicateBatch`）, `errors.ts`, `jobs.ts`, `a2ui-actions.ts`, `a2ui-catalog.ts`（登记 `geo_multi_syndicate`、`compliance_rewrite` 透传与 6 新动作码）；修改 `packages/model-runtime/src/{types,core/runtime-pipeline}.ts`（扩展 `PLATFORM_WAIVED`）；补单测 | 无 | `TENANT_SUB_INDUSTRIES`、`DESKTOP_PLATFORMS`、`GEO_PLAN_UPGRADE_REQUIRED`、`GeoMultiSyndicateCardPropsSchema`、`PLATFORM_WAIVED` 单测全绿 |
| **T2：DB Schema、0052 迁移与仓储** | D1, D6, P1-1~P1-3 | 新增 `packages/db/migrations/0052_geo_extended_channels_and_sub_industry.sql`；修改 `schema/tenant.ts`, `schema/geo.ts`, `packages/db/src/repositories/geo.repository.ts`, `geo-public.repository.ts`, `tenant.repository.ts` | T1 | 真机 PG 迁移幂等（含 `legal`+`finance` 合并与 `_route` 清洗）、新索引全建、全字段中文 COMMENT、零物理外键、`AnyDbTx` 图谱查询、T1/T2 门禁全绿 |
| **T3：反导流内聚、声明式行业与内容 ID 归一化** | D1, D6, P0-2, P0-6 | 新增 `packages/compliance/src/domain/anti-diversion.ts`；修改 `packages/compliance/src/guard.service.ts`；新增 `packages/core-domains/src/geo/domain/{geo-industry-playbook,geo-citation-matcher}.ts`；修改 `geo-anchor-ssr.ts`, `geo-downgrade.ts`, `adapters.ts`, `ports.ts` | T1, T2 | 反导流双路扫描 + 精确 `[start,end]` 索引单测全绿；全平台内容 ID（含百家号/公众号/头条短链）单测全绿；`Playbook → SSR @type` 打通 |
| **T4：离线 TTF 字体与 3:4 干货信息卡渲染** | D2, P0-1, NFR-01 | 引入 `packages/core-domains/assets/fonts/HarmonyOS_Sans_SC_{Regular,Bold}.ttf`；新增 `domain/geo-infocard-layout.ts`、`infra/resvg-infocard-renderer.adapter.ts`；修改 `packages/core-domains/package.json`（引入 `@resvg/resvg-js`）与 `file-scene-policy.registry.ts`（注册 `geo/infocards` & `geo/syndicate_media`） | T1 | 无系统字体环境下 3~4 张 PNG 非空像素占比断言通过、中英文多行折行零溢出、单张 ≤ 800KB、P95 < 3s |
| **T5：一稿多态（多词/竞品）、错峰补偿、回查与图谱流式重建** | D3, D5, D6, P0-3/5/6, P1-2/3/6 | 修改 `packages/core-domains/src/geo/services/{geo-syndicate,geo-probe,geo-anchor}.service.ts`、`apps/job-worker/src/handlers/geo/{geo-async,geo-maintenance}.handlers.ts` | T2, T3, T4 | 真机 PG+Redis 集成测试覆盖：真实 `model-runtime` 紧余额 402、`TRIAL` 限额/403、多词批量/竞品跟写、同键异参 409、单渠道失败隔离、错峰取消重排、离线待领、二次回查与补标幂等重算 |
| **T6：API 路由、设备白名单下载、HITL 注册与 Skill 升级** | D1, D4, D5, P0-4/7 | 新增 `apps/api/src/modules/tenant/merchant-tenant.routes.ts`；修改 `auth` 注册路由、`merchant-geo.routes.ts`, `admin-geo.routes.ts`, `public-ssr.routes.ts`, `desktop.service.ts`（`assertExecutionOwnedByDevice` 返 `argsJson`）, `desktop-wss-handlers.ts`（透传 `actionCode/contentId/backfillAttempt/errorCode`）, `public-desktop.routes.ts`（注 `fileQueryPort`）, `apps/api/src/app.ts`, `apps/agent-worker/src/system-packs/{sys-geo.pack,geo-approvals}.ts`, `packages/db/src/seeds/agent-skills.seed.ts` | T5 | `/api/v1/*` 路由契约、设备端跨场景越权 403、`tenant_owner` 行业修改+SSR 缓存失效、`HITL_DECISION` 与二次回查回调闭环测试全绿 |
| **T7：935 桌面端 4 发布 + 2 回查驱动与 `slot-manager` 升级** | D4, P0-4/5/6, P1-4 | 新增 `apps/desktop-agent/src/drivers/{toutiao-article,sohu-article,xiaohongshu-note,douyin-imagetext,xiaohongshu-backfill-url,douyin-backfill-url}.driver.ts`；修改 `registry.ts`, `main/slot-manager.ts` | T1, T6 | 6 驱动与 `slot-manager` 单测覆盖双模式/`NEED_HUMAN`/本地 `idempotencyKey` 去重/顶层 `finally` 临时目录清零 |
| **T8：UI 组件库、工作台、`/settings/company` 与看板升级** | UI-01~05, P0-2/7, P1-7 | 新增 `packages/ui/src/ai/geo-multi-syndicate-card.tsx`、`apps/web-merchant/src/pages/settings/SettingsCompanyPage.tsx`；修改 `packages/ui/src/ai/{a2ui-business-cards,compliance-rewrite-card}.tsx`、`apps/web-admin/src/gallery/registry.ts`、`AdminGeoGovernancePage.tsx`、`apps/web-merchant/src/router/routes.tsx`、`useWorkbenchController.ts`、`desktop-overview.ts`（`PLATFORM_LABELS`）、`MerchantRegisterPage.tsx`、`SettingsDesktopPage.tsx`、`GeoContent.tsx`（`DataTable` `sticky: 'right'`）、`GeoAnchor.tsx`、`geo-api.ts` | T1, T6 | `pnpm check:constraints`（U1–U8, T1–T4）全绿 + `web-design-guidelines` 离线逐行审计 0 P0/P1 缺陷 |
| **T9：L4 专项业务测试计划与端到端真机回归** | AC-01 ~ AC-07, P1-7 | 补齐专项业务测试计划并执行全链路真机 PG+Redis 回归（零测试数据残留） | T1 ~ T8 | AC-01 ~ AC-07 全通过，覆盖离线字体非空像素、紧余额并发 402、反导流复检、设备越权 403、错峰取消重排、二次回查与补标幂等重放 |
