# 平台级官方知识库与八大行业技能体系沉淀（906）技术方案

> Feature：906 | 有效需求来源：[PRD.md](../spec/PRD.md)（已评审修订） | Profile：`standard` | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main` @ `254cebcf` | 状态：已按首轮评审修订（待复核）

[返回需求简报](../BRIEF.md)

---

## 需求依据与验收

本方案严格对应 [PRD.md](../spec/PRD.md) 的全部需求与验收标准：

- **功能与变更范围**：`FR-01` ~ `FR-11`（11 个平台级官方知识库资产沉淀与幂等向量化、8 位数字员工默认推荐绑定、新租户注册非阻塞自动挂载、存量租户离线批量补齐、切换主行业平滑同步与 `A→B→A` 恢复、修复 `general` 目录可见性、24 个 `INDUSTRY` 技能沉淀与专项员工自动换装、`SCOPED` 员工自动纳入同行业官方库、`wecom_cs` 外客防内部攻略串台、RRF+Rerank 双阶段三层优先级与冲突裁决、管理端 `targetAgentCodes` 透出）。
- **业务规则与非功能约束**：`BR-01` ~ `BR-10`、`NFR-01` ~ `NFR-05`。
- **验收标准映射**：`AC-01` ~ `AC-08`（全部可经纯函数单测、真机 PG+Redis 集成测试与 `pnpm check:constraints` 闭环验证）。
- **不做范围**：劳动用工与合同库（归 905）、外部轻量连接器与员工能力 UI 简化（归 904）、新增前端页面或 UI 改版（复用 910/950/907 既有页面；管理端技能表本迭代仅在 API DTO 与后端校验透出 `targetAgentCodes`，不改动前端页面）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **零造轮子、最大化复用底座**：完全复用 976/910 知识库表结构（`knowledge_bases` / `kb_documents` / `kb_parent_chunks` / `kb_child_chunks` / `kb_chunk_vectors` / `kb_tenant_mounts`）、中文分词器（`jieba.tokenizer.ts`）、父子切片器（`chunker.ts`）、双事务检索架构，以及 907 数字员工与技能的 Zero-Overwrite 升级范式。
2. **最小增量 Schema 变更**：仅 1 份迁移脚本（`0069_official_kb_mount_source_and_skill_targets.sql`），在 `kb_tenant_mounts` 增加 `mount_source` + `unmount_reason`，在 `agent_skills` 增加 `target_agent_codes`，不引入新表、无物理外键、带完整中文 `COMMENT`。
3. **单一真源（SSOT）防口径漂移**：
   - 11 个官方库稳定 ID 沉淀为 `@lingshu/shared` 常量 `OFFICIAL_KB_IDS`；
   - 专项员工技能可见过滤收口为 `@lingshu/shared` 纯函数 `isSkillVisibleToAgent`，由运行期 `DbSkillCatalogAdapter` 与 API 员工档案 `agent-dossier.service.ts` 共同调用；
   - 官方库自动挂载、切换行业同步、存量批量补齐统一收口在 `@lingshu/kb` 的 `createOfficialKbMountService`。
4. **严格多租户与计费安全**：官方资产归属 `PLATFORM_TENANT_ID`，Seed 向量化不经过商家租户计费通道；检索仍采用 `ctx.tenantId` 与 `PLATFORM_TENANT_ID` 独立双事务，`wecom_cs` 受众过滤严格限定于 `PLATFORM_SHARED` 事务，绝不误杀商家自有文档。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Seed["静态资产真源与 Zero-Overwrite 管线"]
        KBData["packages/kb/src/seeds/official-kb-data/<br/>11 个官方库 (3 通用 + 8 行业, 文档 + QA_SET)"]
        KBSeed["seedOfficialKnowledgeBases()<br/>直连切片 + 同步分批 Embedding + Zero-Overwrite"]
        SkillData["packages/db/src/seeds/industry-skills/<br/>24 个 INDUSTRY 技能 (8 行业 × 3)"]
        SkillSeed["seedOfficialAgentSkills() + seedOfficialAgentPresets()<br/>29 PLATFORM + 24 INDUSTRY + 8 Preset 绑定"]
    end

    subgraph Mount["官方库挂载与行业同步闭环 (@lingshu/kb)"]
        MountSvc["createOfficialKbMountService()"]
        RegHook["auth.service.ts<br/>注册后非阻塞 autoMount"]
        ProfileHook["merchant-tenant.routes.ts<br/>切主行业 syncOnIndustryChange"]
        Backfill["离线 CLI / 运维入口<br/>backfillAllTenantsOfficialKbMounts"]
    end

    subgraph Runtime["运行期检索与数字员工换装"]
        SearchSvc["kb-search.service.ts<br/>双事务召回 + wecom_cs 官方库 audience 隔离<br/>+ SCOPED 纳入同行业库 + RRF/Rerank 双阶段加权"]
        SkillFilter["@lingshu/shared: isSkillVisibleToAgent()"]
        Worker["apps/agent-worker<br/>DbSkillCatalogAdapter + kb_search + KbRosterPort"]
        Dossier["apps/api: agent-dossier.service.ts<br/>Tab 2 技能列表 & isRecommendedByPolicy"]
    end

    KBData --> KBSeed --> DB[("PostgreSQL + pgvector<br/>PLATFORM_TENANT_ID & Tenant RLS")]
    SkillData --> SkillSeed --> DB
    RegHook --> MountSvc
    ProfileHook --> MountSvc
    Backfill --> MountSvc
    MountSvc --> DB
    DB --> SearchSvc --> Worker
    DB --> SkillFilter
    SkillFilter --> Worker
    SkillFilter --> Dossier
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| D1：11 个官方库 Seed 的向量化策略（解答 PRD 待确认项） | **直连切片 + 同步分批 Embedding + 无 Key 显式可诊断降级**：不依赖 `job-worker` 进程，单次 Seed 完成即可 `READY` 验收；默认走 `modelRuntime.embedding`（`PLATFORM_TENANT_ID`，零租户扣费），无 Key 时保留文档与父子切片+分词并标 `FAILED(EMBEDDING_PROVIDER_UNCONFIGURED)`，补配 Key 重跑自动增量补齐；测试可注入确定性向量提供方 | 备选：异步丢入 BullMQ `kb.ingest` 队列。缺点：离线 Seed CLI / CI 未启 `job-worker` 时文档永远停留在 `QUEUED`，且依赖外部 Redis/Worker 存活 | 已定型，待方案评审确认 | [2.3.1](#231-平台级官方知识库资产与幂等入库管线) |
| D2：防回挂与 `A→B→A` 切回恢复的状态存储 | 在 `kb_tenant_mounts` 新增 `mount_source`（`SYSTEM_AUTO`/`USER_MANUAL`）与 `unmount_reason`（`USER_MANUAL`/`SYSTEM_INDUSTRY_SWITCH`/`PLATFORM_DELETED`），以 `(tenantId, kbId)` **最新一条记录**判定当前态与手动卸载抑制 | 备选：单独新建 `kb_tenant_unmount_suppressions` 表。缺点：多一张表且与 `kb_tenant_mounts` 状态需跨表双写维护 | 已定型，待方案评审确认 | [2.1.1](#211-数据结构设计) |
| D3：官方文档 Zero-Overwrite 人工修改识别 | **零新增列双重判定 + 浅合并防覆盖**：系统托管写入 `createdBy = 'usr_system_kb_seed'` 并在 `metadata_json` 落盘 `seedContentHash`；管理端写操作（`updatePlatformKbAdmin` / `updateDocumentMeta` / `overrideDocument` / `updateChunk` / `deleteQaChunk`）先读旧行对 `metadataJson` 做浅合并写入 `manuallyEdited: true`；Seed 使用 `findByIdIncludingDeleted` / `findDocumentByIdIncludingDeleted` 识别软删行并跳过，并校验哈希偏离与状态变更 | 备选：给 `knowledge_bases` 与 `kb_documents` 各加 `updated_by` 列。缺点：需同步改造 10+ 处既有仓储写入口，改动面过大 | 已按 P1-1 补齐 | [2.3.1](#231-平台级官方知识库资产与幂等入库管线) |
| D4：RRF + Rerank 双阶段三层优先级与冷启动防误杀 | **全正向阶梯加权（全部 ≥ 1.0）+ 排序分与展示分分离**：`STORE_SCOPED(1.30) > TENANT_GLOBAL(1.18) > 官方精准 subIndustry(1.06) > 官方通用(1.02) > 官方其他赛道(1.00)`；排序用未 clamp 的 `sortScore = rawScore * multiplier`，展示 `score = Math.min(1, sortScore)`，阈值过滤确保纯官方库绝不低于原始分 | 备选：对官方库乘 `<1.0` 惩罚系数（如 `0.85`）。缺点：冷启动无自有库时易把 `0.26~0.29` 的有效官方命中压破 `scoreThreshold=0.25` 导致 0 命中 | 已定型，待方案评审确认 | [2.3.4](#234-检索优先级企微外客防串台与-scoped-行业库纳入) |
| D5：专项员工行业技能换装的同源机制 | 在 `agent_skills` 新增 `target_agent_codes JSONB`，并在 `@lingshu/shared` 沉淀唯一纯函数 `isSkillVisibleToAgent`，由运行期 `DbSkillCatalogAdapter` 与 API `agent-dossier.service.ts` 共同复用 | 备选：把 24 个行业技能写进 `agent_preset_versions.bound_skill_codes`。缺点：会污染固定白名单、无法按租户行业动态换装且增加管理端 Preset 维护负担 | 已定型，待方案评审确认 | [2.3.3](#233-24-个行业精选技能与专项员工自动换装) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增 1 份数据库迁移文件：`packages/db/migrations/0069_official_kb_mount_source_and_skill_targets.sql`（严格零物理外键，表列均带中文 `COMMENT`）：

1. **`kb_tenant_mounts` 扩展**（对应 `packages/db/src/schema/kb.ts`）：
   - `mount_source TEXT NOT NULL DEFAULT 'USER_MANUAL'`
     - 注释：`挂载来源：SYSTEM_AUTO-系统注册或切行业自动挂载, USER_MANUAL-企业老板手动挂载`
   - `unmount_reason TEXT`
     - 注释：`卸载原因（仅 deleted_at 非空时有值）：USER_MANUAL-老板手动卸载（触发防回挂）, SYSTEM_INDUSTRY_SWITCH-切换企业主行业系统自动卸载（切回可恢复）, PLATFORM_DELETED-平台删除官方库联动清理`
   - 索引：`CREATE INDEX IF NOT EXISTS idx_kb_tenant_mounts_tenant_kb_latest ON kb_tenant_mounts (tenant_id, kb_id, created_at DESC, id DESC);`
     - 用途：支撑单次 SQL 批量查询某租户对目标 `kbIds` 的最新一条挂载/卸载状态（`DISTINCT ON (kb_id)`），杜绝 N+1。

2. **`agent_skills` 扩展**（对应 `packages/db/src/schema/agent.ts`）：
   - `target_agent_codes JSONB NOT NULL DEFAULT '[]'::jsonb`
     - 注释：`适用专项数字员工编码列表（仅 INDUSTRY 层技能生效；为空表示不额外并入专项员工、仅总管家可见）`

3. **既有 `metadata_json` 约定（零改表，复用于 `knowledge_bases` 与 `kb_documents`）**：
   - `audience?: 'internal_ops' | 'customer_facing'`（所有 11 个官方库的文档与 `QA_SET` 均落盘文档级 `metadata_json.audience`，供 `kbSearchRepository` 既有 `d.metadata_json @> '{"audience":"customer_facing"}'::jsonb` 直接命中）
   - `subIndustry?: TenantSubIndustry | 'all'`（8 个行业官方库文档与 `QA_SET` 落盘文档级细分赛道标识，供检索轻量加权）
   - `seedManaged?: boolean`、`seedContentHash?: string`、`manuallyEdited?: boolean`（用于 Zero-Overwrite 保护）

> **注意**：`KbMetadataSchema`（`packages/shared/src/kb.ts`）的值类型为 `z.union([z.string(), z.number(), z.boolean()])`，上述 `audience`（`string`）、`subIndustry`（`string`）、`seedManaged`（`boolean`）、`seedContentHash`（`string`）、`manuallyEdited`（`boolean`）100% 满足既有类型定义，无需破坏性修改 `KbMetadataSchema`。

#### 2.1.2 数据流设计

##### A. 官方库挂载与防回挂状态流转（BR-02 / BR-03）

```mermaid
stateDiagram-v2
    [*] --> NeverMounted: 新租户 / 未挂载过
    NeverMounted --> ActiveAuto: 注册或切行业 autoMount (mount_source=SYSTEM_AUTO)
    NeverMounted --> ActiveManual: 老板手动挂载 (mount_source=USER_MANUAL)

    ActiveAuto --> UnmountedSwitch: 切换主行业系统卸载 (unmount_reason=SYSTEM_INDUSTRY_SWITCH)
    ActiveAuto --> UnmountedManual: 老板手动卸载 (unmount_reason=USER_MANUAL)
    ActiveManual --> UnmountedManual: 老板手动卸载 (unmount_reason=USER_MANUAL)
    ActiveManual --> ActiveManual: 切换主行业保留不动

    UnmountedSwitch --> ActiveAuto: 切回原行业或补齐 autoMount (允许恢复)
    UnmountedSwitch --> ActiveManual: 老板主动手动挂载

    UnmountedManual --> UnmountedManual: 注册/补齐/切行业 autoMount (跳过防回挂)
    UnmountedManual --> ActiveManual: 老板主动重新挂载 (插入新活跃行, 清除抑制)
```

##### B. 检索双事务 + `wecom_cs` 隔离 + 双阶段加权主链路（BR-04 / BR-05）

1. **事务 1（`ctx.tenantId`）**：单次事务读取本租户活跃自有库、已挂载平台库 ID；仅当 `!isPlatformCaller`（`ctx.tenantId !== PLATFORM_TENANT_ID`）时顺带调用 `tenantRepository.findById(tx, ctx.tenantId)` 读取 `tenantIndustry` 与 `tenantSubIndustry`（零额外往返，同时避免管理端平台租户沙箱检索误查租户行或引入非预期行业加权）。
2. **事务 2（`PLATFORM_TENANT_ID`）**：查询已挂载且 `PUBLISHED` 的平台库；若处于 `SCOPED` 模式，放行 `bizScopes` 命中 ∪ `recommendedPlatformKbIds` 命中 ∪ `kb.industry === tenantIndustry`（BR-04）。
3. **双事务并行混合召回**：
   - 租户自有库事务：透传原始 `input.metadataFilter`（绝不注入 `audience`）。
   - 平台官方库事务：若 `input.callerSource === 'wecom_cs'`，叠加 `{ audience: 'customer_facing' }`；SQL 返回列增加 `d.metadata_json AS document_metadata`。
4. **RRF + Rerank 双阶段正向加权**：
   - `fuseAndWeightCandidates` 按 `computeSourceTierMultiplier` 计算 RRF 权重分；
   - 开启 Rerank 时，先计算 `sortScore = relevanceScore * multiplier`，过滤条件 `sortScore >= scoreThreshold`（因 `multiplier >= 1.0`，官方库不会被压破阈值），按 `sortScore` 降序排列，最终 `score = Math.min(1, Number(sortScore.toFixed(4)))`；
   - `kb_search` 返回结构附带每条命中的 `sourceTier`、`sourceTierLabel` 与 `conflictRule`。

#### 2.1.3 接口设计

1. **共享常量与类型（`packages/shared`）**：
   - `packages/shared/src/kb.ts`：
     - 新增 `OFFICIAL_KB_IDS`（11 个稳定 `KbId` 常量对象，3 个通用库 + 8 个行业库）与 `OFFICIAL_COMMON_KB_IDS` / `OFFICIAL_INDUSTRY_KB_ID_MAP: Record<TenantIndustry, KbId>`；
     - 新增 `KbMountSourceSchema = z.enum(['SYSTEM_AUTO', 'USER_MANUAL'])`、`KbUnmountReasonSchema = z.enum(['USER_MANUAL', 'SYSTEM_INDUSTRY_SWITCH', 'PLATFORM_DELETED'])`；
     - 新增 `KbAudienceSchema = z.enum(['internal_ops', 'customer_facing'])`；
     - `KB_CONSTANTS` 补充层级加权常量：`TIER_BOOST_STORE: 1.30`、`TIER_BOOST_TENANT_GLOBAL: 1.18`、`TIER_BOOST_OFFICIAL_SUB_MATCH: 1.06`、`TIER_BOOST_OFFICIAL_GENERAL: 1.02`、`TIER_BOOST_OFFICIAL_OTHER_SUB: 1.00`；
     - `KbSearchHitDto` 新增可选只读字段 `readonly sourceTierLabel?: '门店专属' | '企业自有' | '官方行业参考'`（向后兼容）。
   - `packages/shared/src/agent-capability-catalog.ts` / `packages/shared/src/agent.ts`：
     - `CreatePlatformSkillBodySchema` / `UpdatePlatformSkillBodySchema` 新增可选 `targetAgentCodes: z.array(z.string().trim().min(1).max(64)).max(16).optional()`；
     - 导出纯函数 `isSkillVisibleToAgent(skill, opts)` 作为运行期与员工档案的唯一过滤真源。

2. **管理端技能接口校验（FR-11）**：
   - `POST /api/v1/admin/agent/skills` 与 `PATCH /api/v1/admin/agent/skills/:skillId`：
     - 在 `AgentSkillService.createPlatformSkill` / `updatePlatformSkill` 中校验 `targetAgentCodes`：
       - 若 `scope === 'PLATFORM'` 且传入非空 `targetAgentCodes`，返回 `422 VALIDATION_FAILED`（仅 `INDUSTRY` 层支持按岗自动换装）；
       - 若包含 `orchestrator` 或受保护员工编码或不存在的员工编码，返回 `422 VALIDATION_FAILED`；
       - 合法时去重落盘并记审计日志。

3. **商家端接口变更（零破坏性，复用既有路径）**：
   - `POST /api/v1/merchant/auth/register`：注册成功后非阻塞触发 `officialKbMountService.autoMountForTenant`，响应结构不变；
   - `PATCH /api/v1/merchant/tenant/profile`：主行业变更时同步调用 `officialKbMountService.syncOnIndustryChange`，响应结构不变；
   - `GET /api/v1/merchant/kb/platform-catalog` & `POST /api/v1/merchant/kb/platform-catalog/:kbId/mount`：修复 `general` 租户可见性与可挂载性，响应结构不变；
   - `GET /api/v1/merchant/agents/:agentCode/dossier`：Tab 2 `skills` 自动纳入本行业匹配本岗的 `INDUSTRY` 技能，`availableKbs[].isRecommendedByPolicy` 将已挂载同行业官方库标为 `true`，DTO 结构不变。

4. **运维 / CLI 入口**：
   - 在 `apps/api/package.json`（及根目录 `package.json`）提供幂等命令：
     - `pnpm official:seed`：依次执行 `seedOfficialKnowledgeBases` → `seedOfficialAgentCapabilities`（含 29 `PLATFORM` + 24 `INDUSTRY` 技能与 8 位数字员工 Preset 推荐库绑定）；
     - `pnpm official:backfill-mounts`：执行存量租户官方知识库离线幂等批量补齐（`backfillAllTenantsOfficialKbMounts`）。

---

### 2.2 配置变更

无新增必选环境变量。复用既有 `DATABASE_URL`、`REDIS_URL` 及 926 模型网关内置 `kb.embedding` / `kb.rerank` 路由配置；`seedOfficialKnowledgeBases` 支持通过函数参数或 CLI 选项指定 `--allow-missing-embedding`（默认严格校验并在无 Key 时给出清晰诊断，不破坏启动流程）。

---

### 2.3 分模块详细设计

#### 2.3.1 平台级官方知识库资产与幂等入库管线

- **目录布局（严格单文件 ≤ 300 行，NFR-05）**：
  - `packages/kb/src/seeds/official-kb-types.ts`：定义 `OfficialKbSeedSpec`、`OfficialKbDocSpec`、`OfficialKbQaSetSpec`、`OfficialKbEmbeddingProvider`、`SeedOfficialKbResult`。
  - `packages/kb/src/seeds/official-kb-data/`：
    - 3 个跨行业通用底盘库目录或拆分子文件：`compliance-redlines.ts`、`scrm-sales-playbook.ts`、`viral-geo-guide.ts`；
    - 8 个一级行业官方知识包按行业拆分子目录（每个行业拆 `docs.ts` + `qa.ts` + `index.ts`，确保每份文件 120~260 行，彻底杜绝超长巨无霸文件且便于后续单篇法规/话术精准维护）。
    - `index.ts`：汇总导出 `OFFICIAL_KB_SEEDS`（共 11 个库）。
  - `packages/kb/src/seeds/official-kb.seed.ts`：核心幂等执行器 `seedOfficialKnowledgeBases(deps)`。
- **核心执行逻辑（严格事务外 I/O + Zero-Overwrite + 零停机覆盖）**：
  1. **静态资产校验**：启动前验证 11 个库 ID 唯一、每库含 4~6 篇 `PLAIN_TEXT` 文档 + 1 组 10~15 条 `QA_SET`、全部文档/QA 显式标注 `audience`、8 个行业库文档均标注 `subIndustry`（合法二级赛道或 `'all'`），且正文/QA 均通过大白话与去旧品牌名校验。
  2. **库级幂等处理**（`PLATFORM_TENANT_ID` 事务）：
     - 通过 `kbRepository.findByIdIncludingDeleted(tx, PLATFORM_TENANT_ID, spec.id)` 按确定性 ID 查询（含软删行，避免把已软删官方库误判为“不存在”后 `INSERT` 触发主键 `23505` 冲突）；
     - 库不存在 → 创建 `scope='PLATFORM_SHARED', status='PUBLISHED', createdBy=SYSTEM_KB_SEED_ACTOR_ID`，`metadataJson` 写入 `{ seedManaged: true, seedMetaHash }`；
     - 库已存在 → 若 `deletedAt !== null` 或 `status !== 'PUBLISHED'` 或 `metadataJson.manuallyEdited === true` 或 `createdBy !== SYSTEM_KB_SEED_ACTOR_ID`，计入 `skippedKbs` 并跳过整个库的元信息更新；否则仅在 `seedMetaHash` 变化时更新名称/描述/分类。
  3. **文档与 `QA_SET` 级增量处理**：
     - 对每篇文档计算 `seedContentHash = sha256(stableJson({ title, sourceType, metadata, bodyOrQaItems }))`；
     - 通过 `kbDocumentRepository.findDocumentByIdIncludingDeleted(tx, PLATFORM_TENANT_ID, docSpec.id)` 查现有文档（含软删行，防主键 `23505` 冲突）：
       - 若 `deletedAt !== null` 或 `metadataJson.manuallyEdited === true` 或 `createdBy !== SYSTEM_KB_SEED_ACTOR_ID` 或（`metadataJson.seedContentHash` 存在且 `contentHash !== metadataJson.seedContentHash`）→ 判定为人工干预，100% 跳过不覆盖（Zero-Overwrite）；
       - 若 `status === 'READY'` 且 `activeVersion > 0` 且 `metadataJson.seedContentHash === seedContentHash` → 完全无变化，幂等跳过（零 DB 写、零 Embedding 调用）；
     - 需要创建或升级时：
       - **事务外**完成解析切片：普通文档走 `parseMarkdownToBlocks` + `chunkParsedBlocks`；`QA_SET` 构造 `ParentChildDraft[]` 时必须同步显式落盘 `chunkType: 'QA'`、`qaQuestion`、`qaSimilarQuestions`、`qaAnswer` 与拼接检索正文 `content`（保障商家端「官方行业库预览 → 标准问答」Tab 的 `listQa` / `exportQa` 与检索双向完整）；全部子块使用 `tokenizer.tokenizeForIndex` 完成中文分词，并分批调用 `embeddingProvider.embedBatch`（每批 ≤ 32 条子块，计费主体归属 `PLATFORM_TENANT_ID`）；
       - 若 `embeddingProvider` 报错或未配置：记录文档 `status='FAILED', errorCode='EMBEDDING_PROVIDER_UNCONFIGURED'`（不中断其余文档，也不覆盖旧 `activeVersion`），返回清晰诊断清单；
       - 向量全部就绪后，在单次 `withTenantTransaction(db, PLATFORM_TENANT_ID)` 内原子写入新 `docVersion` 的父块、子块、向量，切换 `activeVersion = targetVersion, status = 'READY', contentHash = seedContentHash, metadataJson = { ...docMeta, seedManaged: true, seedContentHash }`，并调用 `kbRepository.recalculateStats(tx, PLATFORM_TENANT_ID, kbId)` 以单条聚合 SQL 幂等重算该库活跃 `docCount` / `chunkCount` / `storageBytes`（避免增量 `adjustStats` 在升级路径重复累加）。
- **管理端人工改写打标与底层仓储支撑（保障 Zero-Overwrite）**：
  - 在 `packages/kb/src/services/kb-management.service.ts` 中覆盖全部 5 处平台资产人工写入口，并强制**先读旧行浅合并 `metadataJson`**（严禁整对象覆写导致 `seedContentHash` / `audience` / `subIndustry` 丢失）：
    1. `updatePlatformKbAdmin(actor, kbId, body)`：当 `actor.actorId !== SYSTEM_KB_SEED_ACTOR_ID` 时，先查旧库行并将 `metadataJson` 合并为 `{ ...existing.metadataJson, ...(body.metadata ?? {}), manuallyEdited: true }`；
    2. `updateDocumentMeta(ctx, kbId, docId, body)` 与 `overrideDocument(ctx, kbId, docId, ...)`：当 `ctx.tenantId === PLATFORM_TENANT_ID && ctx.userId !== SYSTEM_KB_SEED_ACTOR_ID` 时，先读旧文档行并对 `metadataJson` 浅合并写入 `manuallyEdited: true`；
    3. `updateChunk` 与 `deleteQaChunk`：当 `ctx.tenantId === PLATFORM_TENANT_ID && ctx.userId !== SYSTEM_KB_SEED_ACTOR_ID` 时，同步读取所属 `kb_documents` 行并对该文档 `metadataJson` 浅合并写入 `manuallyEdited: true`，防止管理员修改/删除切片后被下次 Seed 覆盖。
  - 仓储扩展：
    - `packages/db/src/repositories/kb.repository.ts` 新增 `findByIdIncludingDeleted(tx, tenantId, kbId)` 与 `recalculateStats(tx, tenantId, kbId)`；
    - `packages/db/src/repositories/kb-document.repository.ts` 新增 `findDocumentByIdIncludingDeleted(tx, tenantId, docId)`。

#### 2.3.2 官方库自动挂载、行业切换与目录修复

- **新增服务**：`packages/kb/src/services/kb-official-mount.service.ts`（导出 `createOfficialKbMountService`）：
  - `autoMountForTenantInTx(tx, tenantId, industry, preloadedPlatformKbs)` / `autoMountForTenant(tenantId, industry, opts?)`：
    - 目标库 = 3 个通用底盘库（`industry IS NULL`）+ 1 个 `industry === tenantIndustry` 的官方库（均要求 `scope='PLATFORM_SHARED'` 且 `status='PUBLISHED'`）；
    - 无可用官方库时直接静默返回，绝不阻断注册；
    - 通过 `kbRepository.listLatestMountStatesByKbIds(tx, tenantId, targetKbIds)` 单次查出各库最新一条挂载记录，过滤掉「已活跃」或「`unmountReason === 'USER_MANUAL'`」的库，对剩余库调用**单条批量幂等写入** `kbRepository.mountPlatformKbsBatch(tx, tenantId, rows)`（`INSERT ... ON CONFLICT (tenant_id, kb_id) WHERE deleted_at IS NULL DO NOTHING RETURNING kb_id`），既满足批量 I/O 约束又杜绝并发 `23505` 冲突。
  - `syncOnIndustryChangeInTx(tx, tenantId, { oldIndustry, newIndustry, actorUserId }, preloadedPlatformKbs)` / `syncOnIndustryChange(tenantId, input)`：
    - 若 `oldIndustry === newIndustry` 直接返回；
    - **单次 `TenantTx` 原子收口**：在同一租户事务内先将 `oldIndustry` 对应官方库中当前活跃且 `mountSource === 'SYSTEM_AUTO'` 的记录软删并写 `unmountReason = 'SYSTEM_INDUSTRY_SWITCH'`，同时调用 `tenantAgentBindingRepository.removeKbIdReferences` 清理已卸载库的员工引用；紧接着在同一 `tx` 内调用 `autoMountForTenantInTx` 批量幂等挂载 `newIndustry` 官方库（若此前是 `SYSTEM_INDUSTRY_SWITCH` 卸载则正常恢复，若曾被老板 `USER_MANUAL` 卸载则保持跳过），彻底消除拆两事务导致的“旧库已卸、新库未挂”半完成态。
  - `backfillAllTenantsOfficialKbMounts(opts?: { batchSize?: number })`：
    - 先单次 `PLATFORM_TENANT_ID` 事务拉取全部 `PUBLISHED` 官方库并缓存到内存 `Map`；
    - 在 `PlatformTx` 分页拉取活跃租户 ID 与 `industry`（`batchSize = 100`，排除 `PLATFORM_TENANT_ID`），逐租户复用预加载列表执行 `autoMountForTenant`（0 次 N+1 查平台库）。
- **仓储扩展**（`packages/db/src/repositories/kb.repository.ts`）：
  - `mountPlatformKb` 新增可选 `mountSource?: KbMountSource`（默认 `'USER_MANUAL'`）；
  - 新增 `mountPlatformKbsBatch(tx, tenantId, items)`：单条 `INSERT INTO kb_tenant_mounts ... ON CONFLICT (tenant_id, kb_id) WHERE deleted_at IS NULL DO NOTHING RETURNING kb_id`，返回实际新挂载的 `kbId[]`；
  - `unmountPlatformKb` 新增可选 `unmountReason?: KbUnmountReason`（默认 `'USER_MANUAL'`）；
  - `softDeletePlatformMountsByKbPlatform` 写入 `unmountReason: 'PLATFORM_DELETED'`；
  - 新增 `listLatestMountStatesByKbIds(tx, tenantId, kbIds)`（按 `(kb_id)` 取 `ORDER BY created_at DESC, id DESC` 最新一条）；
  - 新增 `unmountSystemAutoKbs(tx, tenantId, kbIds, reason)`（仅更新 `mount_source = 'SYSTEM_AUTO' AND deleted_at IS NULL`）；
  - **修复 `general` 可见性（3 处）**：`kbRepository.listPlatformKbsForTenant`、`kbManagementService.resolveReadableKb`、`kbManagementService.mountPlatformKb` 均移除 `tenantIndustry !== 'general'` / `tenantIndustry === 'general'` 的错误排除分支。
- **调用方接入**：
  - `apps/api/src/modules/auth/auth.service.ts`：注入可选 `officialKbMountService`，在 `registerMerchant` 的 `provisionMerchantTenant` 成功后包裹 `try/catch` 调用 `autoMountForTenant(tenant.id, input.industry)`（失败仅打 `logger.warn`，绝不阻断注册）；
  - `apps/api/src/modules/tenant/merchant-tenant.routes.ts`：`PATCH /tenant/profile` 在进入租户事务前先通过 `officialKbMountService.loadPublishedOfficialKbs()` 预加载已发布官方库列表，然后在更新企业行业（先查旧 `tenant.industry`）与同步名片页的**同一次 `withTenantTransaction`** 内原子调用 `officialKbMountService.syncOnIndustryChangeInTx(tx, ctx.tenantId, { oldIndustry, newIndustry: body.industry, actorUserId: ctx.userId }, preloadedPlatformKbs)`，确保行业档案、名片页与官方库挂载全量原子一致。

#### 2.3.3 24 个行业精选技能与专项员工自动换装

- **数据资产（`packages/db/src/seeds/industry-skills/`）**：
  - 8 个行业独立文件（`local-food.skills.ts`、`beauty-health.skills.ts`、`retail.skills.ts`、`education.skills.ts`、`home-service.skills.ts`、`culture-tourism.skills.ts`、`b2b-service.skills.ts`、`general.skills.ts`），严格按 PRD 8.2 清表沉淀 24 条技能：
    - 每条含行业化执行步骤、合规前置检查、高质量样例输出、可直接发起的 `starterPrompt`、真实 `requiredSystemPacks`（`requiredConnectors: []`）、`targetAgentCodes`；
    - 文案遵循 BR-10（大白话、自称「畅营家」、零黑话、零旧品牌名）。
  - `packages/db/src/seeds/agent-skills.seed.ts`：
    - `seedOfficialAgentSkills(db)` 扩展处理 `OFFICIAL_INDUSTRY_SKILL_SEEDS`（`scope: 'INDUSTRY'`、`industryCode`、`targetAgentCodes`），沿用同一 Zero-Overwrite 规则（`deletedAt !== null || updatedBy !== SYSTEM_SKILL_SEED_ACTOR_ID` 跳过不覆盖）。
- **8 位数字员工 Preset 推荐库绑定（FR-02）**：
  - 更新 `packages/db/src/seeds/agent-presets.seed.ts` 中 7 位专项员工的 `kbPolicy.recommendedPlatformKbIds`（引用 `OFFICIAL_KB_IDS`），`orchestrator` 保持 `mode: 'ALL'`；
  - `isPresetOrVersionDifferent` 已比较 `kbPolicy`，重复执行幂等、被人工修改过的 Preset 自动跳过。
- **专项员工自动换装唯一真源（FR-05 / FR-06 / BR-06）**：
  - `packages/shared/src/agent-capability-catalog.ts` 导出纯函数 `isSkillVisibleToAgent`；
  - `packages/agent-runtime/src/ports/extension-ports.ts`：`SkillResolveOptions` 新增 `readonly agentCode?: string`；
  - `packages/agent-runtime/src/core/engine-prepare.ts`：构造 `skillResolveOpts` 时透传 `agentCode`；
  - `packages/agent-runtime/src/adapters/db-skill-catalog.ts`：`EffectiveAgentSkill` 透出 `targetAgentCodes: readonly string[]`；`resolveEffectiveSkills` 扩展入参 `readonly agentCode?: string` 并透传给 `filterSkillsForAgent`（调用 `isSkillVisibleToAgent`）；`resolveForTenant` 透传 `opts?.agentCode`；`buildCatalogSummary(ctx, agentCode, opts)` 兜底透传 `agentCode: opts?.agentCode ?? agentCode`；
  - `apps/api/src/modules/agent/agent-dossier.service.ts`：Tab 2 `masteredSkills` 改为调用同一个 `isSkillVisibleToAgent`。
- **管理端 `targetAgentCodes` 统一校验（FR-11）**：
  - 在 `packages/core-domains/src/agent-ops/agent-skill.service.ts` 抽离共用校验 helper `validateTargetAgentCodes(tx, scope, targetAgentCodes)`：
    - 若 `scope === 'PLATFORM'` 且传入非空 `targetAgentCodes`，抛出 `422 VALIDATION_FAILED`；
    - 否则调用 `agentPresetRepository.listPresetsPlatform(tx)` 校验全部编码存在且非 `orchestrator` / 非受保护编码，去重返回；
  - `createPlatformSkill` 与 `updatePlatformSkill` 共用该 helper；`updatePlatformSkill` 在事务内先调用 `agentSkillRepository.findById(tx, PLATFORM_TENANT_ID, skillId)` 读取 `existing`（确认 `existing.scope`）后再执行校验。
- **907 权限真子集自动化契约断言（BR-07 / AC-05）**：
  - 在 `apps/agent-worker/src/system-packs/specialist-pack-bindings.test.ts` 新增断言：对 `OFFICIAL_INDUSTRY_SKILL_SEEDS` 中每条技能及其每个 `agentCode ∈ targetAgentCodes`，验证 `requiredSystemPacks` 中每一个非内置工具包（注意：`sys_compliance` / `sys_kb` 等均在 18 个系统能力包中显式注册）100% 落入该员工在 `OFFICIAL_PRESET_SEEDS` 的 `systemPackBindings` 集合内（运行期加载零 `deniedPacks`）。
  - *实现前核查提醒*：编码阶段对照 `OFFICIAL_PRESET_SEEDS` 核对 7 位员工的 `systemPackBindings`，确保 PRD 8.2 表中每条技能声明的 `requiredSystemPacks` 均在对应员工的 `systemPackBindings` 中有声明（例如若某员工暂未挂 `sys_compliance` 而仅挂内置 `compliance_check`，需与 907 保持一致或补齐只读绑定，并在单测中 100% 校验通过）。

#### 2.3.4 检索优先级、企微外客防串台与 `SCOPED` 行业库纳入

- **`packages/db/src/repositories/kb-search.repository.ts`**：
  - `KbRawSearchCandidate` 新增 `readonly documentMetadata?: KbMetadata`；
  - `searchVectors` 与 `searchFullText` 的 `SELECT` 增加 `d.metadata_json AS document_metadata`（单次查询零额外开销）。
- **`packages/kb/src/search/rrf-fusion.ts`**：
  - 新增纯函数 `computeSourceTierMultiplier(candidate, { currentStoreId, tenantSubIndustry })`：
    - `STORE_SCOPED` 且匹配 `currentStoreId` → `1.30`；
    - `TENANT_GLOBAL` → `1.18`；
    - `PLATFORM_SHARED`：
      - `tenantSubIndustry` 存在且 `documentMetadata?.subIndustry === tenantSubIndustry` → `1.06`；
      - `documentMetadata?.subIndustry === 'all'` 或未设置 `subIndustry` → `1.02`；
      - 其他细分赛道 → `1.00`。
  - 新增纯函数 `rankRerankedCandidates(candidates, rerankScoreMap, { currentStoreId, tenantSubIndustry, scoreThreshold })`：
    - 计算 `sortScore = relevanceScore * multiplier`；
    - 仅过滤 `sortScore < scoreThreshold`（所有 `multiplier >= 1.0`，纯官方库绝不被压破阈值）；
    - 按 `sortScore` 降序排序（解决高分 clamp 打平问题），写入展示 `finalScore = Math.min(1, sortScore)`。
  - `fuseAndWeightCandidates` 改用 `computeSourceTierMultiplier` 对 RRF 分执行同样三层 + `subIndustry` 正向加权。
- **`packages/kb/src/services/kb-search.service.ts`**：
  - 步骤 1 租户事务内仅在 `!isPlatformCaller`（`ctx.tenantId !== PLATFORM_TENANT_ID`）时顺带查 `tenantRepository.findById(tx, ctx.tenantId)` 获取 `tenantIndustry` / `tenantSubIndustry`（若 `input` 未显式传入）；管理端平台租户沙箱调用直接置 `null`；
  - 步骤 2 `platformKbs` 在 `hasScopedFilter` 下追加 `|| (tenantIndustry !== null && kb.industry === tenantIndustry)`（作为直接调 `kbSearchService` 入口的双保险）；
  - 步骤 4 双事务召回时：
    - 自有库事务传 `input.metadataFilter`；
    - 平台库事务传 `input.callerSource === 'wecom_cs' ? { ...(input.metadataFilter ?? {}), audience: 'customer_facing' } : input.metadataFilter`；
  - 步骤 6 Rerank 精排调用 `rankRerankedCandidates`；
  - 步骤 7 映射 `KbSearchHitDto` 时填充 `sourceTierLabel`（`STORE_SCOPED` → `'门店专属'`、`TENANT_GLOBAL` → `'企业自有'`、`PLATFORM_SHARED` → `'官方行业参考'`）。
- **`packages/agent-runtime/src/core/engine-prepare.ts` & `packages/agent-runtime/src/adapters/builtin-tools.ts`**：
  - **保持 `intersectKbSearchScope` 既有严苛交集与越权拦截逻辑 100% 不变**（绝不放宽 `effectiveBiz.length === 0` 分支，确保 F-02 越权拦截零回归）；
  - 在 `engine-prepare.ts` 中将 `tenantBinding` 与 `deps.tenantProfile.getProfile(...)` 并发提前拉取（零额外往返，反而减少 1 次串行等待），调用 `resolveEffectiveKbSearchScope(kbPolicy, tenantBinding?.boundKbIds ?? [], isOrchestrator, profileSnapshot?.industry)`；
  - `resolveEffectiveKbSearchScope` 在 `mode === 'SCOPED'` 且 `tenantIndustry` 命中 `OFFICIAL_INDUSTRY_KB_ID_MAP[tenantIndustry]` 时，通过 O(1) 内存查表自动将该行业官方库 ID 去重并入 `authorized.platformKbIds`：
    - 模型按花名册显式传 `kbIds: ['kb_official_ind_b2b_service']` + `bizScopes: ['general']` 时，`kbIds` 命中 `authorized.platformKbIds` 正常放行；
    - 模型传越权 `bizScopes: ['sales_script']`（无 `reqIds`）时，`effectiveBiz` 为空照常拦截返回 `empty: true`；
  - `createScopedKbSearchTool` 返回 `data` 时，每条 hit 附带 `sourceTier: h.scope`、`sourceTierLabel`，并在 `data` 顶层附带 `conflictRule` 引导模型遇价格/规则冲突以企业自有知识为准。
- **`apps/agent-worker/src/introspection-adapter.ts` & `apps/api/src/modules/agent/agent-dossier.service.ts`**：
  - `createWorkerKbRosterPort.listAuthorizedKbs` 自动继承已含同行业官方库 ID 的 `kbScope.platformKbIds`（同时保留对 `kb.industry === tenantIndustry` 的兜底兼容）；
  - `agent-dossier.service.ts` Tab 2 `isRecommendedByPolicy` 在 `kbPolicy.mode === 'SCOPED'` 时纳入 `kb.scope === 'PLATFORM_SHARED' && tenantData.industryCode !== null && kb.industry === tenantData.industryCode`。

---

### 2.4 供评审的代码设计（for review check）

> 以下片段为设计示意（尚未写入生产源码），展示决定正确性的核心类型、状态机、排序不变量与防越权边界，供方案评审直接核查。

#### 片段 1：专项员工自动换装唯一真源（拟新增于 `packages/shared/src/agent-capability-catalog.ts`）

```ts
export interface SkillVisibilityTarget {
  readonly skillCode: string;
  readonly scope: 'PLATFORM' | 'INDUSTRY' | 'TENANT';
  readonly category: SkillCategory;
  readonly targetAgentCodes?: readonly string[] | null;
}

export interface AgentSkillVisibilityContext {
  readonly isOrchestrator: boolean;
  readonly agentCode?: string;
  readonly boundSkillCodes?: readonly string[] | null;
  readonly tenantAssignedSkillCodes?: readonly string[];
}

/**
 * 运行期（DbSkillCatalogAdapter）与员工档案（agent-dossier.service）共享的技能可见性判定纯函数（BR-06）
 * Review 重点：
 * 1. 非总管家严禁放行 system_ops；
 * 2. INDUSTRY 技能仅当 targetAgentCodes 命中当前 agentCode（或显式在 boundSkillCodes 中）时才并入专项员工；
 * 3. TENANT 私有技能仍严格依赖 tenantAssignedSkillCodes 归属，不因 boundSkillCodes=null 越权。
 */
export function isSkillVisibleToAgent(
  skill: SkillVisibilityTarget,
  ctx: AgentSkillVisibilityContext,
): boolean {
  if (ctx.isOrchestrator) return true;
  if (skill.category === 'system_ops') return false;

  if (skill.scope === 'TENANT') {
    return (ctx.tenantAssignedSkillCodes ?? []).includes(skill.skillCode);
  }
  if (ctx.boundSkillCodes === null || ctx.boundSkillCodes === undefined) {
    return true;
  }
  if (ctx.boundSkillCodes.includes(skill.skillCode)) {
    return true;
  }
  if (skill.scope === 'INDUSTRY' && ctx.agentCode) {
    return (skill.targetAgentCodes ?? []).includes(ctx.agentCode);
  }
  return false;
}
```

#### 片段 2：RRF + Rerank 双阶段三层正向加权纯函数（拟修改 `packages/kb/src/search/rrf-fusion.ts`）

```ts
export function computeSourceTierMultiplier(
  candidate: Pick<KbRawSearchCandidate, 'scope' | 'storeId' | 'documentMetadata'>,
  ctx: { readonly currentStoreId?: StoreId; readonly tenantSubIndustry?: string | null },
): { readonly multiplier: number; readonly storeBoosted: boolean } {
  if (candidate.scope === 'STORE_SCOPED' && ctx.currentStoreId && candidate.storeId === ctx.currentStoreId) {
    return { multiplier: KB_CONSTANTS.TIER_BOOST_STORE, storeBoosted: true }; // 1.30
  }
  if (candidate.scope === 'TENANT_GLOBAL') {
    return { multiplier: KB_CONSTANTS.TIER_BOOST_TENANT_GLOBAL, storeBoosted: false }; // 1.18
  }
  // PLATFORM_SHARED：全正向阶梯 >= 1.0，绝不把纯官方库有效命中压破 scoreThreshold
  const docSub = typeof candidate.documentMetadata?.subIndustry === 'string'
    ? candidate.documentMetadata.subIndustry
    : undefined;
  if (ctx.tenantSubIndustry && docSub === ctx.tenantSubIndustry) {
    return { multiplier: KB_CONSTANTS.TIER_BOOST_OFFICIAL_SUB_MATCH, storeBoosted: false }; // 1.06
  }
  if (!docSub || docSub === 'all') {
    return { multiplier: KB_CONSTANTS.TIER_BOOST_OFFICIAL_GENERAL, storeBoosted: false }; // 1.02
  }
  return { multiplier: KB_CONSTANTS.TIER_BOOST_OFFICIAL_OTHER_SUB, storeBoosted: false }; // 1.00
}

/**
 * Rerank 精排双阶段排序纯函数（BR-05）：
 * - 使用未 clamp 的 sortScore = relevanceScore * multiplier 排序，防止高分场景 Math.min(1, ...) 打平；
 * - 展示 finalScore 仍保持 [0, 1] 区间，兼容既有 DTO 与高置信 QA 判定。
 */
export function rankRerankedCandidates(params: {
  readonly candidates: readonly FusedCandidate[];
  readonly rerankScoreMap: ReadonlyMap<number, number>;
  readonly currentStoreId?: StoreId;
  readonly tenantSubIndustry?: string | null;
  readonly scoreThreshold: number;
}): FusedCandidate[] {
  const scored = params.candidates
    .map((c, idx) => {
      const rScore = params.rerankScoreMap.get(idx) ?? 0;
      const { multiplier, storeBoosted } = computeSourceTierMultiplier(c, {
        currentStoreId: params.currentStoreId,
        tenantSubIndustry: params.tenantSubIndustry,
      });
      const sortScore = rScore * multiplier;
      return {
        ...c,
        storeBoosted,
        rerankScore: rScore,
        sortScore,
        finalScore: Math.min(1, sortScore),
      };
    })
    .filter((c) => c.sortScore >= params.scoreThreshold)
    .sort((a, b) => b.sortScore - a.sortScore);
  return scored;
}
```

#### 片段 3：官方库批量幂等挂载与单事务行业切换状态机（拟新增于 `packages/kb/src/services/kb-official-mount.service.ts`）

```ts
export function createOfficialKbMountService(deps: { readonly db: LingShuDb; readonly logger: Logger }) {
  async function loadPublishedOfficialKbs(): Promise<readonly KnowledgeBaseRow[]> {
    return withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
      kbRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
        scope: 'PLATFORM_SHARED',
        status: 'PUBLISHED',
      }),
    );
  }

  /**
   * 在给定 TenantTx 内为指定租户批量幂等挂载「3 通用 + 1 当前主行业」官方库（BR-02 / P1-2）：
   * - 单条 SELECT 查最新状态 + 单条 INSERT ... ON CONFLICT DO NOTHING 杜绝 N+1 与并发 23505；
   * - 仅跳过已活跃或最新记录为 unmount_reason='USER_MANUAL' 的库；
   * - SYSTEM_INDUSTRY_SWITCH 卸载记录允许自动恢复。
   */
  async function autoMountForTenantInTx(
    tx: TenantTx,
    tenantId: TenantId,
    industry: TenantIndustry,
    preloadedPlatformKbs: readonly KnowledgeBaseRow[],
  ): Promise<{ readonly mountedKbIds: readonly KbId[]; readonly skippedByManualUnmount: number }> {
    const targetKbs = preloadedPlatformKbs.filter((kb) => kb.industry === null || kb.industry === industry);
    if (targetKbs.length === 0) return { mountedKbIds: [], skippedByManualUnmount: 0 };

    const targetIds = targetKbs.map((k) => k.id as KbId);
    const latestByKb = await kbRepository.listLatestMountStatesByKbIds(tx, tenantId, targetIds);
    const toMount: Array<{
      readonly id: KbMountId;
      readonly kbId: KbId;
      readonly mountedBy: UserId;
      readonly mountSource: 'SYSTEM_AUTO';
    }> = [];
    let skippedByManualUnmount = 0;

    for (const kbId of targetIds) {
      const latest = latestByKb.get(kbId);
      if (latest && latest.deletedAt === null) continue; // 已挂载幂等跳过
      if (latest && latest.unmountReason === 'USER_MANUAL') {
        skippedByManualUnmount += 1;
        continue; // 尊重老板手动卸载意愿，严禁自动回挂
      }
      toMount.push({
        id: IdFactory.kbMount(),
        kbId,
        mountedBy: SYSTEM_KB_SEED_ACTOR_ID,
        mountSource: 'SYSTEM_AUTO',
      });
    }

    if (toMount.length === 0) return { mountedKbIds: [], skippedByManualUnmount };
    const mountedKbIds = await kbRepository.mountPlatformKbsBatch(tx, tenantId, toMount);
    return { mountedKbIds, skippedByManualUnmount };
  }

  async function autoMountForTenant(
    tenantId: TenantId,
    industry: TenantIndustry,
    opts?: { readonly preloadedPlatformKbs?: readonly KnowledgeBaseRow[] },
  ): Promise<{ readonly mountedKbIds: readonly KbId[]; readonly skippedByManualUnmount: number }> {
    const allPublished = opts?.preloadedPlatformKbs ?? (await loadPublishedOfficialKbs());
    if (allPublished.length === 0) return { mountedKbIds: [], skippedByManualUnmount: 0 };
    return withTenantTransaction(deps.db, tenantId, (tx) =>
      autoMountForTenantInTx(tx, tenantId, industry, allPublished),
    );
  }

  /**
   * 切换企业主行业（单 TenantTx 原子执行，消除拆两事务半完成态）：
   * 仅系统卸载旧行业 SYSTEM_AUTO 库（不触发防回挂）+ 清理员工引用 + 同事务批量幂等挂载新行业库。
   */
  async function syncOnIndustryChangeInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly oldIndustry: TenantIndustry; readonly newIndustry: TenantIndustry; readonly actorUserId: UserId },
    preloadedPlatformKbs: readonly KnowledgeBaseRow[],
  ): Promise<{ readonly unmountedKbIds: readonly KbId[]; readonly mountedKbIds: readonly KbId[] }> {
    if (input.oldIndustry === input.newIndustry) {
      return { unmountedKbIds: [], mountedKbIds: [] };
    }
    const oldIndustryKbIds = preloadedPlatformKbs
      .filter((kb) => kb.industry === input.oldIndustry)
      .map((kb) => kb.id as KbId);

    const unmountedKbIds: KbId[] = [];
    if (oldIndustryKbIds.length > 0) {
      const removed = await kbRepository.unmountSystemAutoKbs(
        tx,
        tenantId,
        oldIndustryKbIds,
        'SYSTEM_INDUSTRY_SWITCH',
      );
      for (const kbId of removed) {
        await tenantAgentBindingRepository.removeKbIdReferences(tx, tenantId, kbId, input.actorUserId);
        unmountedKbIds.push(kbId);
      }
    }

    const { mountedKbIds } = await autoMountForTenantInTx(
      tx,
      tenantId,
      input.newIndustry,
      preloadedPlatformKbs,
    );
    return { unmountedKbIds, mountedKbIds };
  }

  async function syncOnIndustryChange(
    tenantId: TenantId,
    input: { readonly oldIndustry: TenantIndustry; readonly newIndustry: TenantIndustry; readonly actorUserId: UserId },
  ): Promise<{ readonly unmountedKbIds: readonly KbId[]; readonly mountedKbIds: readonly KbId[] }> {
    if (input.oldIndustry === input.newIndustry) return { unmountedKbIds: [], mountedKbIds: [] };
    const allPublished = await loadPublishedOfficialKbs();
    return withTenantTransaction(deps.db, tenantId, (tx) =>
      syncOnIndustryChangeInTx(tx, tenantId, input, allPublished),
    );
  }

  return {
    autoMountForTenantInTx,
    autoMountForTenant,
    syncOnIndustryChangeInTx,
    syncOnIndustryChange,
    loadPublishedOfficialKbs,
  };
}
```

#### 片段 4：`SCOPED` 同行业官方库装配与企微外客官方库受众隔离（P0-1 & P1-4）

```ts
// 1) packages/agent-runtime/src/adapters/builtin-tools.ts（resolveEffectiveKbSearchScope）
//    直接通过 O(1) 内存映射将当前租户主行业官方库 ID 并入 authorized.platformKbIds，
//    保持 intersectKbSearchScope 既有严苛交集与越权拦截逻辑 100% 不变（P0-1）
const industryOfficialKbId =
  tenantIndustry && tenantIndustry in OFFICIAL_INDUSTRY_KB_ID_MAP
    ? OFFICIAL_INDUSTRY_KB_ID_MAP[tenantIndustry as TenantIndustry]
    : undefined;
const mergedPlatformKbIds = Array.from(
  new Set([
    ...(policy.recommendedPlatformKbIds ?? []),
    ...(industryOfficialKbId ? [industryOfficialKbId] : []),
  ]),
);

// 2) packages/kb/src/services/kb-search.service.ts
//    事务 1 仅在 !isPlatformCaller 时读取租户行业与细分赛道（P1-4）
const tenantRow = isPlatformCaller ? null : await tenantRepository.findById(tx, ctx.tenantId);

//    步骤 2：SCOPED 模式下平台库放行条件 = bizScopes ∪ recommendedPlatformKbIds ∪ 同主行业官方包（双保险）
platformKbs = hasScopedFilter
  ? mountedPublished.filter(
      (kb) =>
        Boolean(input.bizScopes?.includes(kb.bizScope)) ||
        Boolean(input.recommendedPlatformKbIds?.includes(kb.id as KbId)) ||
        Boolean(tenantIndustry && kb.industry === tenantIndustry),
    )
  : mountedPublished;

//    步骤 4：wecom_cs 受众过滤仅施加于 PLATFORM_SHARED 事务，严禁过滤租户自有库（BR-04）
const platformMetadataFilter: KbMetadata | undefined =
  input.callerSource === 'wecom_cs'
    ? { ...(input.metadataFilter ?? {}), audience: 'customer_facing' }
    : input.metadataFilter;

const [tenantRecalled, platformRecalled] = await Promise.all([
  recallForTenantScope(ctx.tenantId, tenantKbs, vectorByGroup, orTsQuery, input.metadataFilter, oversampleLimit),
  recallForTenantScope(PLATFORM_TENANT_ID, platformKbs, vectorByGroup, orTsQuery, platformMetadataFilter, oversampleLimit),
]);
```

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| 某条行业技能声明的 `requiredSystemPacks` 超出 `targetAgentCode` 在 907 中的 `systemPackBindings` | 运行期调用 `skill_load` 解锁能力包时出现 `deniedPacks` | 在 `specialist-pack-bindings.test.ts` 新增全量自动化契约断言，强校验全部 24 条技能 × `targetAgentCodes` 为 100% 真子集 | `vitest` 单元测试（AC-05） |
| 本地/CI 未配置外部 Embedding API Key 时执行官方库 Seed | 文档无法生成真实向量，导致检索测试失败或阻塞启动 | Seed 支持注入测试确定性向量提供方；真实环境无 Key 时显式标记 `FAILED(EMBEDDING_PROVIDER_UNCONFIGURED)` 并输出诊断日志，不破坏启动与注册，补配 Key 后重跑幂等补齐 | 单测 + 真机 PG 集成测试（NFR-02） |
| 租户注册热路径执行自动挂载遇到 DB 瞬断或平台库未初始化 | 若同步抛错会阻断新商家注册 | `autoMountForTenant` 在无官方库时静默跳过；`auth.service.ts` 以 `try/catch` 包裹并打 `logger.warn`，注册主流程 100% 非阻塞 | 真机 PG + API 路由集成测试（AC-03） |
| 并发注册 / 切行业 / 补齐同时挂载同一官方库，或切行业中途失败 | 可能触发 `uq_kb_tenant_mounts_active` 唯一索引 `23505` 或留下“旧库已卸、新库未挂”半完成态 | `mountPlatformKbsBatch` 采用单条 `INSERT ... ON CONFLICT (tenant_id, kb_id) WHERE deleted_at IS NULL DO NOTHING`；`syncOnIndustryChangeInTx` 将更新行业、卸旧库、清引用与挂新库收口在单次 `TenantTx` 内原子执行 | 真机 PG 并发挂载与切行业集成测试（AC-03, AC-04） |
| 存量租户批量补齐在租户量大时触发 N+1 查平台库或长事务锁 | 拖慢数据库或连接池耗尽 | 单次查询全部 `PUBLISHED` 平台库缓存于内存，按 100 租户分批、每租户独立短事务提交 | 集成测试校验查询次数与幂等性（NFR-04） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| 数据库既有 `kb_tenant_mounts` / `agent_skills` 存量行 | 100% 向后兼容；新增列均有安全默认值（`mount_source='USER_MANUAL'`、`unmount_reason=NULL`、`target_agent_codes='[]'::jsonb`） | 无 breaking change；历史挂载视为老板手动挂载，切行业不会误卸 | 先执行 `pnpm db:migrate`（0069），再发版 API/Worker，最后运行 `pnpm official:seed` 与 `pnpm official:backfill-mounts` |
| 商家端前端（`web-merchant`）与既有管理端（`web-admin`） | 100% 兼容；既有接口路径与返回结构不变，新增字段均为可选（`sourceTierLabel`、`targetAgentCodes`） | 无 breaking change；既有 910/950/907 页面直接生效展示 11 个官方库与 24 条行业精选技能 | 无需强制前端同步发版 |
| 既有 907 测试与单测（如 `agent-seed-smooth-upgrade`、`kb-ux-endpoints`） | 需同步校验：`general` 租户可见 `kb_official_ind_general`、`recommendedPlatformKbIds` 非空、以及 24 条 `INDUSTRY` 技能数量 | 无接口破坏；若有旧测试硬断言 `general` 租户看不到 `general` 行业库或断言 `recommendedPlatformKbIds` 为空，需同步更新为 906 最新契约 | 随本次 PR 同步更新受影响测试 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T1：DB 迁移与共享契约（SSOT） | D2, D4, D5 | 新增：`packages/db/migrations/0069_official_kb_mount_source_and_skill_targets.sql`<br/>修改：`packages/shared/src/kb.ts`、`packages/shared/src/agent-capability-catalog.ts`、`packages/shared/src/agent.ts`、`packages/db/src/schema/kb.ts`、`packages/db/src/schema/agent.ts` | 无 | `OFFICIAL_KB_IDS`、`isSkillVisibleToAgent`、迁移脚本与 Schema 更新完毕；`pnpm db:migrate` 与 `pnpm check:constraints` 全绿 |
| T2：11 个官方知识库资产沉淀与幂等 Seed 管线 | D1, D3, FR-01, FR-08 | 新增：`packages/kb/src/seeds/official-kb-types.ts`、`packages/kb/src/seeds/official-kb.seed.ts`、`packages/kb/src/seeds/official-kb-data/*`（11 库分文件 ≤ 300 行）<br/>修改：`packages/kb/src/index.ts`、`packages/kb/src/services/kb-management.service.ts`（5 处管理端写入口浅合并 `manuallyEdited`）、`packages/db/src/repositories/kb.repository.ts`（`findByIdIncludingDeleted` / `recalculateStats`）、`packages/db/src/repositories/kb-document.repository.ts`（`findDocumentByIdIncludingDeleted`） | T1 | 11 库 × (4~6 文档 + 1 组 10~15 Q&A，含 `qaQuestion/qaSimilarQuestions/qaAnswer`) 完整沉淀且去黑话；重复执行 2 次零漂移、人工改写（含改切片/软删）100% 跳过、统计数精准重算、零租户积分扣减（AC-01） |
| T3：24 个 `INDUSTRY` 技能沉淀与 8 位数字员工绑定升级 | D5, FR-02, FR-04, FR-08, FR-11 | 新增：`packages/db/src/seeds/industry-skills/*`（8 行业文件 + `index.ts`）<br/>修改：`packages/db/src/seeds/agent-skills.seed.ts`、`packages/db/src/seeds/agent-presets.seed.ts`、`packages/db/src/repositories/agent-skill.repo.ts`、`packages/core-domains/src/agent-ops/agent-skill.service.ts`、`apps/api/src/modules/agent/admin-agent.routes.ts` | T1 | 24 条行业技能与 29 条通用技能并存，8 位员工绑定推荐官方库，管理端支持校验维护 `targetAgentCodes`；真子集零 `deniedPacks` 断言通过（AC-02, AC-05） |
| T4：官方库自动挂载、行业切换与 `general` 目录可见修复 | D2, FR-03, FR-09 | 新增：`packages/kb/src/services/kb-official-mount.service.ts`<br/>修改：`packages/db/src/repositories/kb.repository.ts`、`packages/kb/src/services/kb-management.service.ts`、`apps/api/src/modules/auth/auth.service.ts`、`apps/api/src/modules/tenant/merchant-tenant.routes.ts`、`apps/api/src/app.ts` | T1, T2 | 注册非阻塞自动挂载、存量离线批量补齐、`A→B→A` 切回恢复、老板手动卸载防回挂、`general` 租户可见可挂、非老板 403（AC-03, AC-04） |
| T5：专项员工自动换装与档案同源对齐 | D5, FR-05, FR-06 | 修改：`packages/agent-runtime/src/ports/extension-ports.ts`、`packages/agent-runtime/src/core/engine-prepare.ts`、`packages/agent-runtime/src/adapters/db-skill-catalog.ts`、`apps/api/src/modules/agent/agent-dossier.service.ts` | T1, T3 | 运行期 `skill_load` 与档案页 `dossierSkills` 100% 同源，切行业即刻换装，跨行业 `skill_load` 拒绝，`system_ops` 继续拦截（AC-06） |
| T6：双阶段检索优先级、`wecom_cs` 防串台与 `SCOPED` 行业库纳入 | D4, FR-07, FR-10 | 修改：`packages/db/src/repositories/kb-search.repository.ts`、`packages/kb/src/search/rrf-fusion.ts`、`packages/kb/src/services/kb-search.service.ts`（含 `!isPlatformCaller` 守卫）、`packages/agent-runtime/src/core/engine-prepare.ts`（并发取 profile 并传入 `resolveEffectiveKbSearchScope`）、`packages/agent-runtime/src/adapters/builtin-tools.ts`（`OFFICIAL_INDUSTRY_KB_ID_MAP` 注入，保持 `intersectKbSearchScope` 严苛交集不变）、`apps/agent-worker/src/introspection-adapter.ts`、`apps/api/src/modules/agent/agent-dossier.service.ts` | T1, T2, T4 | RRF+Rerank 双阶段满足门店 > 品牌 > 官方参考、冷启动不被阈值误杀、`wecom_cs` 仅限官方库 `customer_facing` 且不误杀自有库、`SCOPED` 员工按花名册显式检同行业官方库命中且越权 `bizScopes` 仍拦截（AC-07） |
| T7：统一 CLI 命令与全链路真机集成测试 + 三样板走查 | NFR-01 ~ NFR-05, AC-01 ~ AC-08 | 新增：`apps/api/src/scripts/official-seed.ts`、`apps/api/src/scripts/backfill-official-kb-mounts.ts`、`packages/kb/src/official-kb-and-ranking.pg-redis.integration.test.ts`、`apps/api/test/official-kb-mount-and-industry-skills.pg-redis.integration.test.ts`<br/>修改：`package.json`、`apps/api/package.json`、`apps/agent-worker/src/system-packs/specialist-pack-bindings.test.ts` | T2 ~ T6 | 全部单测、真机 PG+Redis 集成测试、`tsc --noEmit`、`pnpm check:constraints` 全绿，三样板场景验证通过且测试数据零残留（AC-08） |
