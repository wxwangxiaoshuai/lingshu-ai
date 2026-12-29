# 906 代码评审报告（Code Review · 复评通过）

> Feature：906（平台级官方知识库与八大行业技能体系沉淀） | 需求真源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[design_review.md](design_review.md) | 初评日期：2026-12-29 | 复评日期：2026-12-29

[返回需求简报](../BRIEF.md)

---

## 1. 总体结论

- **复评结论**：**建议合并**（初评全部 **P1-1、P1-2、P1-3、P2-1** 及 **4 项待验证用例缺口** 均已修复/补齐并通过真机 PG/Redis 实测与静态门禁复验，零剩余阻断项）。
- **核心依据**：
  - **架构与设计评审闭环**：严格落实 `design_review.md` 全部关闭项（`P0-1`、`P1-1` ~ `P1-4`、`P2-3`），11 个官方知识库与 24 条 `INDUSTRY` 行业技能去旧品牌名与黑话扫描全清（0 命中），907 权限真子集 100% 命中（零 `deniedPacks`）。
  - **复评修复全部闭环**：
    1. **P1-1 已关闭**：`@lingshu/kb`（及 `@lingshu/shared`、`@lingshu/db`、`@lingshu/core-domains`、`@lingshu/agent-runtime`、`@lingshu/agent-worker`）全部 `tsc --noEmit` 退出码 `0`；`apps/api` 中 906 改动零错误。
    2. **P1-2 已关闭**：`official-kb-doc-sync.ts` 与 `official-kb.seed.ts` 纳入 `seedEmbeddingModelKey` / `seedEmbeddingDimensions` 幂等判断并在模型键变更时同步更新库头与重建全部官方文档向量；两份真机测试改用 `modelKey: 'embedding.test_deterministic'` 并在 `afterAll` 严格清理本次测试写入的官方测试库，复验后本地 PG `kb_official_*` 残留库与测试向量数均为 `0`。
    3. **P1-3 已关闭**：两份测试的挂载断言改为精确集合包含（`expect.arrayContaining([...OFFICIAL_COMMON_KB_IDS, ...])`），与 `kb-foundation.pg-redis.integration.test.ts` 并行执行 2/2 文件、6/6 用例稳定通过。
    4. **P2-1 已关闭**：`official-kb.seed.ts` 拆分为 `official-kb.seed.ts`（188 行）、`official-kb-doc-sync.ts`（204 行）、`official-kb-doc-builder.ts`（159 行），均符合单文件 ≤ 300 行约束。
    5. **待验证用例全补齐**：NFR-02 降级/恢复、AC-03 离线批量补齐与手动卸载再恢复、AC-04 `PATCH /tenant/profile` 路由级 403/200 原子切行业、AC-06 `agentDossierService.getAgentDossierForMerchant` 档案同源切换、AC-07 细分赛道排序与冷启动租户 C 低分防误杀均已通过真机 PG 实测。

---

## 2. 复评范围与实测证据

### 2.1 比较基线与变更范围

- **HEAD 基线**：`main` @ `254cebcf`（所有 906 改动位于当前工作区；复评轮新增 `packages/kb/src/seeds/official-kb-doc-sync.ts`、`packages/kb/src/seeds/official-kb-doc-builder.ts`，精简 `packages/kb/src/seeds/official-kb.seed.ts`，更新两份 906 真机集成测试）。

### 2.2 复评实测命令与观察结果

| 检查项 | 命令与目标 | 退出码 | 观察结果 |
|---|---|---|---|
| 静态门禁与治理单测 | `pnpm check:constraints` | `0` | **通过**（L3 门禁 SQL:70 / TS:2192 / UI:927 全绿；30/30 治理单测通过；UI 规范通过） |
| 类型检查（`tsc --noEmit`） | `@lingshu/shared`, `@lingshu/db`, `@lingshu/kb`, `@lingshu/core-domains`, `@lingshu/agent-runtime`, `@lingshu/agent-worker` | `0` | **全部通过**（含 `@lingshu/kb` 0 错误 → **P1-1 关闭**） |
| 类型检查（`tsc --noEmit`） | `@lingshu/api` | `2` | 906 改动（含新增 Fastify 路由与档案集成测试）0 错误；仅余既有 `src/modules/agent/agent.service.ts:440-456` 3 处历史错误（非 906 归因） |
| 906 官方库与排序真机测试 | `packages/kb/src/official-kb-and-ranking.pg-redis.integration.test.ts`（带 `TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL`） | `0` | **5/5 通过**（含 `modelKey` 变更重建、NFR-02 降级恢复、细分赛道排序、冷启动租户 C） |
| 906 挂载/技能/路由/档案真机测试 | `apps/api/test/official-kb-mount-and-industry-skills.pg-redis.integration.test.ts`（带真机 PG/Redis 环境变量） | `0` | **4/4 通过**（含 `backfillAllTenantsOfficialKbMounts`、手动卸载再挂载、`PATCH /tenant/profile` 403/200 与 `getAgentDossierForMerchant` 同源切换） |
| `@lingshu/kb` 并行稳定性复验 | `vitest run src/official-kb-and-ranking.pg-redis.integration.test.ts src/kb-foundation.pg-redis.integration.test.ts`（带真机环境变量） | `0` | **2/2 文件、6/6 用例全部通过**（**P1-3 关闭**） |
| 906/907 权限真子集单测 | `apps/agent-worker/src/system-packs/specialist-pack-bindings.test.ts` | `0` | **5/5 通过** |
| 测试数据零残留核查 | 查询本地 PG `knowledge_bases` / `kb_chunk_vectors` 中 `kb_official_%` 记录 | `0` | `official_kbs: 0`、`official_vectors: []`（**零残留**） |
| 单文件体量核查 | `wc -l packages/kb/src/seeds/official-kb*.ts` | `0` | `official-kb.seed.ts` 188 行、`official-kb-doc-sync.ts` 204 行、`official-kb-doc-builder.ts` 159 行（**P2-1 关闭**） |

### 2.3 验收标准（AC-01 ~ AC-08）最终核对

| AC | 核心契约 | 最终状态 | 复验依据 |
|---|---|---|---|
| AC-01 | 11 官方库幂等初始化、元数据与 Zero-Overwrite | **通过** | `official-kb-and-ranking`（连续幂等、人工改写跳过、`modelKey` 变更全量重建、NFR-02 降级与恢复） |
| AC-02 | 8 员工推荐官方库绑定与 Zero-Overwrite | **通过** | `official-kb-mount-and-industry-skills` + `agent-seed-smooth-upgrade` |
| AC-03 | 新租户非阻塞挂载、`general` 可见、防回挂、非老板 403、离线补齐 | **通过** | `official-kb-mount-and-industry-skills`（含 `backfillAllTenantsOfficialKbMounts`、防回挂、手动恢复、403） |
| AC-04 | 切换主行业单事务同步与 `A→B→A` 恢复 | **通过** | `official-kb-mount-and-industry-skills`（服务层 `A→B→A` + `PATCH /tenant/profile` 路由级原子同步） |
| AC-05 | 24 行业技能幂等、29 通用保留、907 真子集零 `deniedPacks` | **通过** | `specialist-pack-bindings.test.ts` + `official-kb-mount-and-industry-skills` |
| AC-06 | 专项员工自动换装与员工档案同源一致性 | **通过** | `official-kb-mount-and-industry-skills`（运行期 `resolveForTenant`/`loadSkillContent` + `getAgentDossierForMerchant` 同源切换） |
| AC-07 | `SCOPED` 召回、`wecom_cs` 防串台、双阶段三层优先级、细分赛道与冷启动防误杀 | **通过** | `official-kb-and-ranking`（畅营家样板三层排序、`wecom_cs`、`SCOPED`、`b2b_saas > legal_finance`、冷启动租户 C 低分 0.26） |
| AC-08 | 门禁全绿、`tsc --noEmit` 零报错、三样板与测试数据零残留 | **通过** | `pnpm check:constraints` 全绿、6 包 `tsc --noEmit` 全 0、PG 残余官方测试向量 0 |

---

## 3. 关键发现与复评关闭状态

| 编号 | 级别 | 状态 | 位置 | 复评核实与关闭依据 |
|---|---|---|---|---|
| **P1-1** | P1（阻断） | **已关闭** | [official-kb-and-ranking.pg-redis.integration.test.ts:L45](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/official-kb-and-ranking.pg-redis.integration.test.ts#L45)、[L105-L125](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/official-kb-and-ranking.pg-redis.integration.test.ts#L105-L125) | 已修复 `noUncheckedIndexedAccess` 索引累加与 `KbMetadata` 显式声明；实测 `pnpm --filter @lingshu/kb exec tsc --noEmit` 退出码 `0`。 |
| **P1-2** | P1（阻断） | **已关闭** | [official-kb-doc-sync.ts:L37-L49](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/seeds/official-kb-doc-sync.ts#L37-L49)、[official-kb.seed.ts:L64-L81](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/seeds/official-kb.seed.ts#L64-L81) | 已将 `seedEmbeddingModelKey` / `seedEmbeddingDimensions` 纳入文档幂等判定并在模型变化时同步更新库头与重建向量；测试改用 `embedding.test_deterministic` 并在 `afterAll` 清理新建官方库。实测换 `modelKey` 重建 `updatedDocs === 官方文档总数` 且测试后 PG 残留 `0`。 |
| **P1-3** | P1（重要） | **已关闭** | [official-kb-and-ranking.pg-redis.integration.test.ts:L472](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/official-kb-and-ranking.pg-redis.integration.test.ts#L472)、[official-kb-mount-and-industry-skills.pg-redis.integration.test.ts:L226](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/official-kb-mount-and-industry-skills.pg-redis.integration.test.ts#L226) | 改为 `expect.arrayContaining([...OFFICIAL_COMMON_KB_IDS, ...])` 集合包含断言；实测与 `kb-foundation` 并行运行 2/2 文件、6/6 用例全绿。 |
| **P2-1** | P2（建议） | **已关闭** | [official-kb.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/seeds/official-kb.seed.ts)、[official-kb-doc-sync.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/seeds/official-kb-doc-sync.ts)、[official-kb-doc-builder.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/seeds/official-kb-doc-builder.ts) | 已拆分为 3 个职责单一模块（188 / 204 / 159 行），均低于 300 行上限。 |

---

## 4. 待验证事项

- 无阻断性或核心验收缺口（初评第 4 节 4 项待验证场景已全部补齐自动化真机测试并通过）。
- 非阻断说明：`apps/api/src/modules/agent/agent.service.ts:440-456` 的 3 处 `ErrorCode` 历史编译错误属于既有 920 问题，与 906 无关，不阻断 906 合并。
