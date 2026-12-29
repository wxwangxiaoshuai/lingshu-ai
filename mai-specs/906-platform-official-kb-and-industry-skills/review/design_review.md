# 906 技术方案评审报告（Design Review）

> Feature：906（平台级官方知识库与八大行业技能体系沉淀） | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 需求真源：[PRD.md](../spec/PRD.md) | 代码基线：`main` @ `254cebcf` | 首评日期：2026-12-29 | 复评日期：2026-12-29

[返回需求简报](../BRIEF.md)

---

## 1. 总体结论

- **复评结论**：**通过**（首轮评审的 **P0-1、P1-1 ~ P1-4** 以及 **P2-1 ~ P2-2** 已全部准确关闭，未引入新的阻断或重要风险，可进入编码实施阶段；仅附 1 条实现期 `PlatformTx` 类型衔接的 P2 提示）。
- **核心依据**：
  - **首轮发现复核全部关闭**（详见第 4 节复核表）：
    - `P0-1` 已删减 `intersectKbSearchScope` 放宽补丁，改为在 `engine-prepare.ts` 并发拉取 `tenantProfile` 并通过 `OFFICIAL_INDUSTRY_KB_ID_MAP[tenantIndustry]` O(1) 内存映射注入 `authorized.platformKbIds`，完整保留 F-02 严苛交集与越权拦截语义。
    - `P1-1` 已补齐管理端 5 处写入口的 `metadataJson` 浅合并打标、`findByIdIncludingDeleted` / `findDocumentByIdIncludingDeleted` 防软删主键冲突，以及 `recalculateStats` 幂等重算。
    - `P1-2` 已改为单条 `INSERT ... ON CONFLICT (tenant_id, kb_id) WHERE deleted_at IS NULL DO NOTHING` 批量幂等挂载，并将 `PATCH /tenant/profile` 行业变更与 `syncOnIndustryChangeInTx` 收口在单次 `TenantTx` 内原子执行。
    - `P1-3` 已补齐 `resolveEffectiveSkills` / `resolveForTenant` / `buildCatalogSummary` 的 `agentCode` 全链路透传，以及 `updatePlatformSkill` 事务内先读 `existing` 再统一校验 `targetAgentCodes`。
    - `P1-4` 已在 `kb-search.service.ts` 事务 1 加上 `!isPlatformCaller` 守卫，排除管理端平台租户沙箱的无效租户查询。
    - `P2-1`（`tokenizer.tokenizeForIndex`）与 `P2-2`（`QA_SET` 显式落盘 `qaQuestion` / `qaSimilarQuestions` / `qaAnswer`）已同步修订。
  - **优点（保持现状）**：
    - 仅 1 份增量迁移（`0069`，当前最新为 `0068_merchant_cockpit_pins.sql`），复用既有 `kb_tenant_mounts` 的部分唯一索引 `uq_kb_tenant_mounts_active (tenant_id, kb_id) WHERE deleted_at IS NULL` 实现 `A → B → A` 切回恢复与手动卸载防回挂，避免新建多余抑制表。
    - 经逐条对照 [agent-presets.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/agent-presets.seed.ts) 真实 `systemPackBindings`，PRD 8.2 清表的 24 条行业技能 `requiredSystemPacks` **100% 落入对应 `targetAgentCodes` 的合法子集**，无须改动 907 权限边界。
    - 核实双 `wecom_cs` 入口（[app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L2321-L2326) 企微侧边栏 AI 帮回与 [worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1568-L1575) 微信客服 24h 自动回复）均已传 `callerSource: 'wecom_cs'`，且 [kb-search.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/kb-search.repository.ts#L60-L63) 已支持 `d.metadata_json @> ...::jsonb`，受众隔离方案可低成本直连落地。
    - RRF + Rerank 双阶段全正向阶梯加权（≥ 1.0）与 `sortScore` / `finalScore` 分离设计有效解决了高分 clamp 打平与冷启动阈值误杀问题。
- **个人偏好记忆**：已通过 `memory recall --scene design-review` 查询，当前项目无已生效个人偏好条目。
- **审查范围与未覆盖项**：本次重点复核了修订后的 `TECH_DESIGN.md` 对照真实代码（`engine-prepare.ts`、`builtin-tools.ts`、`merchant-tenant.routes.ts`、`db-skill-catalog.ts`、`agent-skill.service.ts`、`agent-preset.repo.ts`、`kb-search.service.ts`）；未对 11 个官方库与 24 条行业技能的最终文案内容做审校（属实现阶段资产验收）。

---

## 2. 关键发现与改进建议

| 编号 | 级别 | 主题 | 证据与触发条件 | 影响 | 可执行修正动作 |
|---|---|---|---|---|---|
| **P0-1** | **P0 阻断** | `SCOPED` 员工 `intersectKbSearchScope` 放宽策略存在花名册误拦与越权语义破坏双重缺陷 | 方案 2.3.4 拟在 `effectiveBiz.length === 0` 且未传 `reqIds` 时放宽 `intersectKbSearchScope`（[builtin-tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/builtin-tools.ts#L99-L120)）。<br/>① **花名册误拦**：同行业官方库 `bizScope='general'`，若模型按花名册传 `kbIds: ['kb_official_ind_b2b_service']` + `bizScopes: ['general']`，因该库不在静态 `authorized.platformKbIds` 中，仍被拦截返回 `empty: true`；<br/>② **破坏越权拦截**：若 `legal` 传越权参数 `bizScopes: ['sales_script']`（无 `reqIds`），`effectiveBiz` 为空却不再返回 `empty: true`，破坏 F-02 安全语义并导致既有单测回归失败 | 专项员工按花名册显式检索同行业官方库失败，或越权 `bizScopes` 拦截失效 | **删减该放宽补丁**，改为在 `engine-prepare.ts` 装配 `EffectiveKbSearchScope`（调用 `resolveEffectiveKbSearchScope`）时，直接从已加载的 `tenantProfile.industry` 查表 `OFFICIAL_INDUSTRY_KB_ID_MAP[industry]`（O(1) 内存映射，零 DB 往返）并入 `authorized.platformKbIds`；保持 `intersectKbSearchScope` 既有严苛交集逻辑不变，同时保留 `kb-search.service.ts` 的 `kb.industry === tenantIndustry` 双保险 |
| **P1-1** | **P1 重要** | D3 人工修改 Zero-Overwrite 保护存在 4 处真实仓储/服务漏口，会导致覆盖人工编辑或重跑主键冲突 | 对照 [kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts) 与 [kb.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/kb.repository.ts)：<br/>① 管理端改库方法实为 `updatePlatformKbAdmin`（L1376，入参为 `actor` 非 `ctx`）、改文档元信息为 `updateDocumentMeta`（L832），且两者直接整对象覆写 `metadataJson`，未先读旧行合并会导致 `seedContentHash`/`audience`/`subIndustry` 丢失；<br/>② 管理端调 `updateChunk`（[admin-kb.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/kb/admin-kb.routes.ts#L183)）或 `deleteQaChunk` 时只改切片表、未给所属 `kb_documents` 行打 `manuallyEdited: true`，下次 Seed 升级会覆盖管理员手工修改的切片；<br/>③ `kbRepository.findById`（L105）与 `kbDocumentRepository.findDocumentById`（[kb-document.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/kb-document.repository.ts#L94)）均过滤 `deletedAt IS NULL`，若 Seed 复用它们查确定性 ID，软删记录会被判为“不存在”并 `INSERT` 触发主键 `23505` 冲突；<br/>④ 仓库目前无全量重算 `docCount/chunkCount/storageBytes` 方法，仅增量 `adjustStats` 易在升级路径重复累加 | 违背 FR-08 / BR-08 / AC-01（Zero-Overwrite 失效或重跑 Seed 崩溃、统计数漂移） | ① 在 `updatePlatformKbAdmin`、`updateDocumentMeta`、`overrideDocument` 中先读旧 `metadataJson` 再做 shallow merge 写入 `manuallyEdited: true`；在 `updateChunk` 与 `deleteQaChunk` 中当 `ctx.tenantId === PLATFORM_TENANT_ID && ctx.userId !== SYSTEM_KB_SEED_ACTOR_ID` 时同步给所属 `kb_documents` 合并写入 `manuallyEdited: true`；<br/>② 为 `kbRepository` 与 `kbDocumentRepository` 补 `findByIdIncludingDeleted`（供 Seed 识别软删行并跳过）；<br/>③ 在 `kbRepository` 新增 `recalculateStats(tx, tenantId, kbId)` 幂等重算活跃文档/切片/字节数 |
| **P1-2** | **P1 重要** | `autoMountForTenant` 逐条查插存在并发 `23505` 风险，`syncOnIndustryChange` 拆两事务有半完成态 | 方案片段 3（2.4 节）中：<br/>① `autoMountForTenant` 在循环内逐条调 `kbRepository.mountPlatformKb`（每次先 `SELECT` 再 `INSERT`），既违背批量 I/O 约束，又在并发注册/切行业/补齐时可能撞 `uq_kb_tenant_mounts_active` 抛 `23505`；<br/>② `syncOnIndustryChange` 将“卸旧库”与“挂新库”拆成 2 个独立租户事务，且 `PATCH /tenant/profile`（[merchant-tenant.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/tenant/merchant-tenant.routes.ts#L88-L98)）在 `updateIndustryProfile` 提交后再调同步，未定义同步失败时的事务边界与降级行为 | 并发挂载偶发唯一索引报错；切行业若第二步失败会遗留“旧库已卸、新库未挂”或导致已改行业的请求返回 500 | ① 在 `kbRepository` 新增批量幂等挂载方法 `mountPlatformKbsBatch`，使用单条 `INSERT ... ON CONFLICT (tenant_id, kb_id) WHERE deleted_at IS NULL DO NOTHING`；<br/>② 将 `syncOnIndustryChange` 的卸载旧库、清理员工绑定引用、挂载新库收口到**单次 `withTenantTransaction`** 内原子执行（推荐直接提供可复用 `tx` 版本的 helper，在 `PATCH /tenant/profile` 的同一租户事务内原子完成，或明确 `try/catch` 非阻塞告警语义） |
| **P1-3** | **P1 重要** | `resolveEffectiveSkills` 漏透传 `agentCode`；管理端 `updatePlatformSkill` 缺少前置读行与合法员工编码校验路径 | ① [db-skill-catalog.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-skill-catalog.ts#L79-L110) 的 `resolveEffectiveSkills` 当前无 `agentCode` 参数，且 `buildCatalogSummary(ctx, _agentCode, opts)` 未把参数 `_agentCode` 兜底透传给 `resolveForTenant`，方案 2.3.3 仅写修改 `filterSkillsForAgent` 与 `engine-prepare.ts`，存在链路断点；<br/>② [agent-skill.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/agent-skill.service.ts#L571) 的 `updatePlatformSkill` 未先查 `existing` 行，无法判断 `existing.scope === 'PLATFORM'` 来拦截非空 `targetAgentCodes` | 运行期专项员工拿不到 `agentCode` 导致行业技能换装失效；管理端 `PATCH` 无法按 FR-11 拦截非法 `targetAgentCodes` | ① 同步扩展 `resolveEffectiveSkills` 入参支持 `agentCode?: string` 并透传给 `isSkillVisibleToAgent`，`buildCatalogSummary` 兜底透传 `agentCode: opts?.agentCode ?? agentCode`；<br/>② 在 `createPlatformSkill` 与 `updatePlatformSkill` 复用统一校验 helper（先查 `existing` 确定 `scope`，再查 `agentPresetRepository.listPresetsPlatform` 校验目标编码存在且非受保护/非 `orchestrator`） |
| **P1-4** | **P1 重要** | `kb-search.service.ts` 事务 1 查 `tenantRepository.findById` 未排除管理端平台租户沙箱调用 | [kb-search.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-search.service.ts#L212-L235) 支持 `isPlatformCaller = ctx.tenantId === PLATFORM_TENANT_ID`（[admin-kb.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/kb/admin-kb.routes.ts#L140) 官方库沙箱检索）。方案 2.1.2 B 无条件查 `tenantRepository.findById(tx, ctx.tenantId)` | 管理端沙箱调用产生无效租户查询，或若测试库存在平台租户伪行可能引入非预期 `industry` 加权 | 事务 1 仅在 `!isPlatformCaller` 时调用 `tenantRepository.findById(tx, ctx.tenantId)` 读取 `tenantIndustry` / `tenantSubIndustry` |
| **P2-1** | **P2 建议** | `TokenizerPort` 方法名笔误 | 方案 2.3.1 写 `tokenizer.tokenizeToTsvectorText`，实际 [jieba.tokenizer.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/tokenizer/jieba.tokenizer.ts#L5) 定义为 `tokenizeForIndex(text)` | 仅文档口径偏差，无架构影响 | 方案 2.3.1 统一更正为 `tokenizer.tokenizeForIndex` |
| **P2-2** | **P2 建议** | 官方库 `QA_SET` 入库须显式落盘 `qaQuestion` / `qaSimilarQuestions` / `qaAnswer` 列 | [kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L951) 的 `listQa` / `exportQa` 均直接读取 `kb_parent_chunks.qaQuestion` 与 `qaAnswer`；方案 2.3.1 仅笼统提及构造 `ParentChildDraft[]` | 若只写 `content` 漏写 `qaQuestion/qaAnswer`，商家端「官方行业库预览 → 标准问答」Tab 将展示空白 | 在方案 2.3.1 明确 `QA_SET` 写入 `kb_parent_chunks` 时同步落盘 `chunkType='QA'`、`qaQuestion`、`qaSimilarQuestions`、`qaAnswer` 与 `content` |

---

## 3. 决策收口清单（本次必改 / 删减 / 保持现状）

- **本次必须补齐（进入编码前先更新 `TECH_DESIGN.md`）**：
  1. 关闭 **P0-1**：改为在装配 `EffectiveKbSearchScope` 时把 `OFFICIAL_INDUSTRY_KB_ID_MAP[tenantIndustry]` 并入 `authorized.platformKbIds`，不削弱 `intersectKbSearchScope` 的越权拦截语义。
  2. 关闭 **P1-1 ~ P1-4**：补齐管理端平台库/文档/切片人工编辑打标（含 `metadataJson` 合并与 `updateChunk`/`deleteQaChunk`）、`findByIdIncludingDeleted`、`recalculateStats`、批量 `ON CONFLICT DO NOTHING` 挂载与单事务行业切换、`resolveEffectiveSkills` 的 `agentCode` 透传与 `updatePlatformSkill` 校验、`!isPlatformCaller` 守卫。
- **可以删除或简化**：
  - 删除方案 2.3.4 中对 `intersectKbSearchScope` 放宽 `effectiveBiz.length === 0` 的特判逻辑（已被 P0-1 的更简单方案替代）。
- **保持现状（验证通过）**：
  - D1（直连切片 + 同步分批 Embedding + 无 Key 显式降级）、D2（`mount_source` + `unmount_reason` 复用于 `kb_tenant_mounts`）、D4（全正向阶梯加权 + `sortScore/finalScore` 分离）、D5（`target_agent_codes` + `isSkillVisibleToAgent` 同源纯函数）。
  - 24 条行业技能与 907 `systemPackBindings` 100% 匹配，无需调整 907 权限。
  - 测试规划（T7）已覆盖 AC-01 ~ AC-08 与真机 PG+Redis 集成验证，无独立业务测试计划缺口。

---

## 4. 首轮发现复核与复评结论（2026-12-29）

### 4.1 首轮发现关闭核查

| 编号 | 原级别 | 状态 | 复核依据（对应修订后 `TECH_DESIGN.md` 与真实源码） |
|---|---|---|---|
| **P0-1** | P0 阻断 | **已关闭** | 方案 2.3.4、2.4 片段 4 与 T6 已删除对 `intersectKbSearchScope` 的放宽逻辑，改为在 [engine-prepare.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-prepare.ts#L607-L652) 并发提前拉取 `tenantBinding` 与 `deps.tenantProfile.getProfile(...)`，在 `resolveEffectiveKbSearchScope` 中查表 `OFFICIAL_INDUSTRY_KB_ID_MAP[tenantIndustry]` 并入 `authorized.platformKbIds`；`intersectKbSearchScope`（[builtin-tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/builtin-tools.ts#L99-L120)）保持严苛交集与越权拦截不变，`kb-search.service.ts` 保留 `kb.industry === tenantIndustry` 双保险。 |
| **P1-1** | P1 重要 | **已关闭** | 方案 1.3 D3、2.3.1 与 T2 已完整补齐：① 全部 5 处管理端写入口（`updatePlatformKbAdmin` / `updateDocumentMeta` / `overrideDocument` / `updateChunk` / `deleteQaChunk`）先读旧行浅合并 `metadataJson` 写入 `manuallyEdited: true`；② `kbRepository.findByIdIncludingDeleted` 与 `kbDocumentRepository.findDocumentByIdIncludingDeleted` 供 Seed 识别软删行并跳过，杜绝主键 `23505`；③ `kbRepository.recalculateStats` 单条聚合 SQL 幂等重算统计数。 |
| **P1-2** | P1 重要 | **已关闭** | 方案 2.3.2、2.4 片段 3、第 3 节与 T4 已改为：`kbRepository.mountPlatformKbsBatch` 单条 `INSERT ... ON CONFLICT (tenant_id, kb_id) WHERE deleted_at IS NULL DO NOTHING RETURNING kb_id`；提供 `autoMountForTenantInTx` 与 `syncOnIndustryChangeInTx`，并在 [merchant-tenant.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/tenant/merchant-tenant.routes.ts#L88-L98) 的同一次 `withTenantTransaction` 内原子完成查旧行业、更新行业、同步名片页、卸旧库清引用与挂新库，消除并发 `23505` 与半完成态。 |
| **P1-3** | P1 重要 | **已关闭** | 方案 2.3.3 与 T3/T5 已补齐：① [db-skill-catalog.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-skill-catalog.ts#L79-L110) 的 `resolveEffectiveSkills`、`resolveForTenant`、`buildCatalogSummary` 全链路透传 `agentCode`；② `agent-skill.service.ts` 抽离共用校验 helper `validateTargetAgentCodes`，`updatePlatformSkill` 在事务内先读 `existing` 确认 `existing.scope` 再校验。 |
| **P1-4** | P1 重要 | **已关闭** | 方案 2.1.2 B、2.3.4、2.4 片段 4 与 T6 已明确 [kb-search.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-search.service.ts#L212-L235) 事务 1 仅在 `!isPlatformCaller`（`ctx.tenantId !== PLATFORM_TENANT_ID`）时查询 `tenantRepository.findById`，管理端平台租户沙箱调用直接置 `null`。 |
| **P2-1** | P2 建议 | **已关闭** | 方案 2.3.1 已统一更正为 `tokenizer.tokenizeForIndex`。 |
| **P2-2** | P2 建议 | **已关闭** | 方案 2.3.1 与 T2 已明确 `QA_SET` 写入 `kb_parent_chunks` 时同步落盘 `chunkType: 'QA'`、`qaQuestion`、`qaSimilarQuestions`、`qaAnswer` 与 `content`。 |

### 4.2 复评新增提示（不阻断通过，编码阶段顺手处理）

| 编号 | 级别 | 主题 | 证据与说明 | 建议处理方式 |
|---|---|---|---|---|
| **P2-3** | **P2 提示** | `createPlatformSkill` 与 `validateTargetAgentCodes` 的 `TenantTx` / `PlatformTx` 品牌类型衔接 | [agent-skill.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/agent-skill.service.ts#L515) 中 `createPlatformSkill` 写库使用 `withTenantTransaction(..., PLATFORM_TENANT_ID)`（`TenantTx`），而 [agent-preset.repo.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/agent-preset.repo.ts#L80) 的 `listPresetsPlatform(tx)` 要求 `PlatformTx`（与 `TenantTx` 互斥）；`updatePlatformSkill`（L571）本身已在 `withPlatformAdminTransaction` 内。 | 实施 T3 时，`validateTargetAgentCodes(tx: PlatformTx, ...)` 在 `updatePlatformSkill` 内复用现有 `PlatformTx`，在 `createPlatformSkill` 中参考 L503 的 `isLockedPlatformSkillPlatform` 用 `withPlatformAdminTransaction` 预校验（或将创建写库统一走 `withPlatformAdminTransaction`），避免 TS 品牌类型编译冲突。 |

### 4.3 最终放行判断

- **当前未关闭项**：`0 个 P0`、`0 个 P1`、`1 个 P2 实施提示（P2-3）`。
- **评审结论**：**通过**，准予进入 906 编码实施阶段（T1 → T7）。
