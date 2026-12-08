# 976 技术方案评审报告（`@lingshu/kb`）

> 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [design/CODE_DESIGN.md](../design/CODE_DESIGN.md)  
> 需求依据：[spec/PRD.md](../spec/PRD.md)（2026-12-08 定稿） | 代码基线：`main@15e31f2`  
> 评审日期：2026-12-08

---

## 1. 总体结论

**评审结论：通过**（2026-12-08 二次复评通过；初评全部 **2 个 P0**、**4 个 P1**、**2 个 P2** 及本次新增的 **3 项零漂移降本策略**均已复核闭环，5 项外部 npm 依赖及聚合结算唯一口径均已获负责人拍板固化）。

### 结论依据
- **架构与复用方向正确**：新建业务无关内核包 `packages/kb`，复用 993 COS、981 BullMQ、978/979 Model Runtime 与 `packages/db` 四重隔离防线；D1（`kb_chunk_vectors` 独立多版本表 + 1024/1536 partial expression HNSW 索引）、D2（租户库与已挂载平台库双事务并行检索，零放宽 `FORCE RLS`）、D4（`TenantAccessGuardPort` 必填解耦全局算力冻结门禁）和 D6（Re-index 期间非阻塞写入 + catch-up 差集补扫原子翻切）均在 MVP 复杂度与长期演进间取得良好平衡。
- **分词与依赖选型已拍板**：负责人确认在 `packages/kb` 局部引入 **5 个成熟开源依赖**——`@node-rs/jieba`（Rust N-API 预编译包，零 `node-gyp`；索引端 `cutForSearch` 多粒度切分保词频、查询端 `cut` 去重且上限 24 词元，经 `TokenizerPort` 抽象隔离）+ `pdf-lib` + `pdfjs-dist`（纯 JS legacy Node 构建，用于 PDF 按页探测）+ `mammoth` + `exceljs`，零非标 PG 扩展依赖，100% 兼容云托管 PG RDS。
- **聚合结算唯一口径已固化防漂移**：已将方案 A（`kb.ingest` 3 点/页仅作 `estimateAndHold` 预冻结基线，终态按全部子调用实算积分与成本之和走 `settleAggregatedCommit` 单笔多退少补）同步写入全局规范 [05-saas-security-billing.md](../../../.agents/rules/05-saas-security-billing.md)、[context/_INDEX.md](../context/_INDEX.md)、[BRIEF.md](../BRIEF.md)、[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)。
- **3 项降本优化与质量零漂移复核通过**：PDF 按页智能分流采用“宁保守走 OCR、绝不漏图漏表”硬门禁（仅同时满足文本层充足、无乱码、无图像算子、无表格/多栏特征才走本地直提，且保留 `forceOcr` 逃生开关与 `page.cleanup()`/`doc.destroy()` 内存释放）；内嵌图去噪（`<5KB` / `<64px` / 极端宽高比）与同文档 SHA-256 去重（横跨 ≥3 页重复 Logo 自动跳过）可有效阻断页眉 Logo 烧 VLM 费用与切片污染；独立图片默认单次双任务 VLM 并保留 `HIGH_DENSITY_OCR` 升级通道。三者均与方案 A 按实结算无缝配合，直接把省下的 OCR/VLM 费用实时退还给租户与平台进价成本。

---

## 2. 依赖与分词方案核查速览（复评最终版）

| 维度 | 最终拍板方案 | 核查结论 |
|---|---|---|
| **新增外部 npm 依赖** | 仅在 `packages/kb` 引入 **5 个成熟开源依赖**：<br/>1. `@node-rs/jieba`（Rust N-API 预编译中文分词，`cutForSearch`/`cut` + 自定义行业词典）<br/>2. `pdf-lib`（PDF 页数探测 + 为 `ocr_paddle` 拆分子 PDF Buffer）<br/>3. `pdfjs-dist`（纯 JS legacy Node 构建，PDF 逐页探测文本层/图像算子/坐标分布，实现零漂移按页分流）<br/>4. `mammoth`（DOCX 标题/段落/表格提取 + `convertImage` 内嵌图解包）<br/>5. `exceljs`（XLSX 多工作表读取；CSV 用约 40 行纯 TS RFC-4180 解析器） | 已获负责人确认；均限定在 `packages/kb`，零 `node-gyp` 编译风险。 |
| **中文分词方案** | 应用层 `TokenizerPort` 采用 **`@node-rs/jieba`**（索引端 `cutForSearch` 保词序与词频、查询端 `cut` 去重且上限 24 词元、空词元跳过全文路）+ 正则保留英文/数字型号，写入 PG 原生 `to_tsvector('simple', $tokens)` GIN 索引 | 兼顾中文复合词多粒度召回、后续行业词典扩展与云托管 PG RDS 100% 兼容。 |

---

## 3. 关键发现明细

| 编号 | 级别 | 问题摘要 | 证据位置 | 触发条件与影响 | 可执行修正动作 |
|---|---|---|---|---|---|
| **P0-1** | **P0** | **`kb.ingest` 聚合结算与 `settleAggregatedCommit` 现有强校验契约冲突（附调用字段名错误）** | [TECH_DESIGN.md §2.1.2](../design/TECH_DESIGN.md#L146)、[CODE_DESIGN.md §4/§6](../design/CODE_DESIGN.md#L377-L426) vs [metering.service.ts](../../../packages/core-domains/src/catalog-pricing/metering.service.ts#L202-L212)、[catalog-pricing.types.ts](../../../packages/core-domains/src/catalog-pricing/domain/catalog-pricing.types.ts#L124-L193) | `settleAggregatedCommit` 硬性校验 `sum(breakdown.points) === actualPoints && sum(breakdown.costCnyMicros) === costCnyMicros`，否则抛 `422 VALIDATION_FAILED`。方案一边按 `3 点/页 × actualPages` 算 `actualPoints`，一边把子调用 `subCalc.points` 塞入 `breakdown`，几乎 100% 触发 422 导致入库结算失败。另 `CODE_DESIGN` 中 `usage: { flatUnits }` 与 `reason` 字段名与真实契约 `estimatedUsage: { mode: 'FLAT_UNIT', quantity }`、`failureReason` 不匹配。 | 二选一并明确写入方案与 `CODE_DESIGN`：<br/>1) **方案 A（推荐若接受按子调用实算）**：`kb.ingest`（3 点/页）仅作 `estimateAndHold` 预冻结，终态以 `actualPoints = sum(subCall.points)` 结算（需确认与 PRD `BR-08` 口径一致）；<br/>2) **方案 B（若严格按 `3 点/页 × actualPages` 收费）**：扩展 `settleAggregatedCommit`（或 `breakdown` 语义）支持父级固定页价 + 子调用真实进价归因，同时保留 978 既有单测语义。同步修正 `estimatedUsage` 与 `failureReason` 字段名。 |
| **P0-2** | **P0** | **模型路由策略键（`kb.ocr` / `kb.moderation` / `kb.vlm`）与全仓真实注册键不一致** | [TECH_DESIGN.md §2.2](../design/TECH_DESIGN.md#L220) vs [model-runtime.ts](../../../packages/shared/src/model-runtime.ts#L1067-L1082) | 全仓真实系统路由键为 `doc.ocr`（非 `kb.ocr`）、`safety.moderation`（非 `kb.moderation`），且不存在 `kb.vlm`。按方案键名调用运行时必抛 `MODEL_PROFILE_NOT_FOUND`。 | 修正路由键为 `SYSTEM_ROUTING_PROFILE_KEYS.DOC_OCR`（`doc.ocr`）与 `SAFETY_MODERATION`（`safety.moderation`）；VLM 明确复用 `chat.general`（视觉模型）或在迁移 `0016` 新增 Seed 策略键 `kb.vlm` 并注册至 `SYSTEM_ROUTING_PROFILE_KEYS`。 |
| **P1-1** | **P1** | **表格切片子块硬截断前 800 字，801~2000 字表格内容完全不可召回** | [CODE_DESIGN.md §2](../design/CODE_DESIGN.md#L178-L197) | 1,200~2,000 字的价格表/型号表作为原子父块保留，但仅生成 1 条 `slice(0, 800)` 子块；第 801 字之后的行既无 `tsvector` 也无向量，用户查后半表商品必然零命中。 | 保持父块 `≤ 2000` 字原子不拆分，同时对超 ~400 字表格父块按行拆出**多条**子块（每条约 300~400 字、均前置表头行与面包屑）指向同一 `parent_chunk_id`，命中任意子块后向上归并完整父表。 |
| **P1-2** | **P1** | **分词器 `tokenizeForIndex` 用 `Set` 去重丢失词频/位置，且缺空/超长 `tsquery` 防护** | [CODE_DESIGN.md §2](../design/CODE_DESIGN.md#L121-L142)、[TECH_DESIGN.md §2.3.2](../design/TECH_DESIGN.md#L250) | 1) 入库去重使 `tsvector` 失去词频与位置权重，弱化 `ts_rank`；2) 纯标点/停用词查询产生空 `tsquery` 触发 PG 报错；超长粘贴文本生成上百个 `|` 词元拖慢 GIN 扫描。 | `tokenizeForIndex` 改为保留原始词序与词频（不用 `Set`）；`tokenizeForQuery` 去重并截断上限（如 ≤ 24 词元），词元为空时跳过全文路仅走向量路。 |
| **P1-3** | **P1** | **CHG-02 新增错误码 `FILE_SCENE_SERVER_ONLY` 漏注册，且表数/ID 数/定时任务单测计数不一致** | [TECH_DESIGN.md §2.1.1 / §2.3.5](../design/TECH_DESIGN.md#L95-L119)、[TECH_DESIGN.md#L278-L279](../design/TECH_DESIGN.md#L278-L279) vs [errors.ts](../../../packages/shared/src/errors.ts)、[jobs.test.ts](../../../packages/shared/src/jobs.test.ts#L28) | 1) `FILE_SCENE_SERVER_ONLY` 尚未在 `packages/shared/src/errors.ts` 定义且漏列于 CHG-01；2) 正文写“8 张表 / 8 个 Branded ID”，实际表清单为 **9 张表**（需 9 个 Branded ID）；3) 新增维护任务 `kb.search-log-purge` 会导致 `jobs.test.ts` 中 `toHaveLength(10)` 失败。 | 将 `FILE_SCENE_SERVER_ONLY` 补入 CHG-01；统一修正为 9 张表、9 个 Branded ID；在 T1/T6 任务验收中显式纳入 `jobs.test.ts` 计数更新。 |
| **P1-4** | **P1** | **`TRIAL` 套餐（`kb_ingest` 并发=1）下，单文档内 VLM 3 并发存在自限流风险** | [TECH_DESIGN.md §2.1.2 / §3 R2](../design/TECH_DESIGN.md#L147) | 若 VLM 路由使用 `kb_ingest` 池，单任务内 3 并发调 VLM 会直接撞 `TRIAL=1` 限流抛 `MODEL_RATE_LIMITED`；且外层并发槽 `ls:{tenantId}:kb:ingest_conc` 需防止 Worker 崩溃遗留死槽。 | 单文档内 VLM 并发度取 `Math.min(3, effectiveKbIngestConcurrency)`；明确外层任务槽与 `model-runtime` 内部并发池职责，槽位 Key 统一注册至 `packages/shared` `RedisKeys` 并绑定 TTL 续期与 `finally` 释放。 |
| **P2-1** | **P2** | **`kb.search-log-purge` 需明确 `PlatformTx` 与 PG `ctid` 分批删除语法** | [TECH_DESIGN.md §2.3.4](../design/TECH_DESIGN.md#L268) | `kb_search_logs` 启用了 `FORCE RLS` 且 PG 不支持 `DELETE ... LIMIT 5000`，直接写 SQL 会报错或被 RLS 拦截。 | 维护任务使用 `withPlatformAdminTransaction` + `DELETE FROM kb_search_logs WHERE ctid IN (SELECT ctid FROM kb_search_logs WHERE created_at < $1 LIMIT 5000)` 循环清理。 |
| **P2-2** | **P2** | **`CHG-04` `tenantAccessGuard` 设为可选依赖可能在新入口静默漏接** | [CODE_DESIGN.md §5](../design/CODE_DESIGN.md#L457-L463) | 若后续新增 Worker/API 入口忘记注入 `tenantAccessGuard`，`!deps.tenantAccessGuard` 会静默放行，绕过全局冻结门禁。 | 建议设为 `MeteringServiceDeps` 必填项，存量纯单元测试统一传极简 `allowAll` stub，由 TS 编译期兜底。 |

---

## 4. 减法与边界核查（MVP 审视）

- **必须保留（不可删减）**：
  - `kb_chunk_vectors` 独立拆表（D1）：直接支撑 `FR-13` / `AC-09` 不同维度平滑 Re-index 而不破坏 `hit_chunk_ids` 与 `tsvector` GIN 索引，设计收益大于 1 次主键 JOIN 成本。
  - 双事务并行检索平台库（D2）：直接满足 `NFR-02` / `AC-11` 与 `tenant-guard.ts` 强租户模型，零放宽 `FORCE RLS`。
  - `CHG-01` ~ `CHG-05`：全部为 `PRD.md` 已确认底座变更，均服务当前闭环且无推测性过度设计。
- **可保持现状 / 延后**：
  - `TenantAccessGuardPort` 每次按主键查 `tenants`（D4）保持直查即可，无需在本期引入 Redis 缓存与失效复杂度。
  - 前端工作台与业务级治理闭环已正确排除在 976 范围之外（归属 Wave 3），未发现 UI 越界改动。

---

## 5. 复评核销记录（2026-12-08）

| 历史发现编号 | 复核状态 | 复核依据 |
|---|---|---|
| **P0-1** | **已解决** | 确认采用方案 A，已固化至 `.agents/rules/05-saas-security-billing.md`、`context/_INDEX.md`、`BRIEF.md`、`PRD.md`、`TECH_DESIGN.md` 与 `CODE_DESIGN.md`；同步修正 `estimatedUsage` 与 `failureReason` 字段名。 |
| **P0-2** | **已解决** | `TECH_DESIGN.md §2.2` 已修正为真实 `SYSTEM_ROUTING_PROFILE_KEYS`：`kb.embedding`、`kb.rerank`、`doc.ocr`、`safety.moderation`，VLM 复用 `chat.general`。 |
| **P1-1** | **已解决** | `TECH_DESIGN.md §2.3.1` 与 `CODE_DESIGN.md §2` `buildTableChildren` 已改为按行生成多条带表头子块指向同一原子父表。 |
| **P1-2** | **已解决** | 已切换为 `@node-rs/jieba`（`jieba.tokenizer.ts`），索引端 `cutForSearch` 保留词频/词序，查询端 `cut` 去重且上限 24 词元，空词元跳过全文路。 |
| **P1-3** | **已解决** | `FILE_SCENE_SERVER_ONLY` 已补入 CHG-01，全文统一为 9 张表 / 9 个 KB Branded ID，T1 同步纳入 `jobs.test.ts` 计数更新。 |
| **P1-4** | **已解决** | `TECH_DESIGN.md §2.1.2 / §3 R2` 已约束 VLM 并发度 `Math.min(3, effectiveKbIngestConcurrency)`，并将并发槽 Key 纳入 `RedisKeys` + TTL 续期释放。 |
| **P2-1 / P2-2** | **已解决** | `kb.search-log-purge` 已明确 `withPlatformAdminTransaction` + PG `ctid` 分批删除；`MeteringServiceDeps.tenantAccessGuard` 已改为必填项。 |

### 二次复评专项核查（3 项降本策略，2026-12-08）

| 核查维度 | 核查结论 | 风险控制与实现注意点 |
|---|---|---|
| **1. PDF 按页智能分流（`pdf-router.ts`）** | **通过（零新 P0/P1）** | 严格“保守回退 OCR”原则：仅当 `nonWsChars ≥ 50`、`garbledCharRatio < 2%`、`!hasImageOp` 且 `!hasMultiColumnOrTable` 才走本地免费直提；连续 OCR 页经 `coalescePageRanges` 合并并受 `maxPagesPerCall` 限制。实现时务必使用 `pdfjs-dist/legacy/build/pdf.mjs`、关闭 worker/字体渲染、每页 `page.cleanup()` 与 `finally { await doc.destroy(); }` 严防大文件内存残留。 |
| **2. 内嵌图去噪与同文档去重（`image-bridge.ts`）** | **通过（零新 P0/P1）** | `< 5KB` / `< 64×64px` / 宽高比 `> 15:1` 装饰图直接跳过；同文档 SHA-256 命中缓存免重调 VLM；横跨 `≥ 3` 页重复图自动判定为页眉/页脚 Logo 跳过锚定。注：DOCX 场景无真实页码（`pageNo` 为空），仅触发同文档去重复用、不误杀正文引用图，逻辑自洽。 |
| **3. 独立图单次 VLM 免双调 + 方案 A 计费一致性** | **通过（零新 P0/P1）** | 独立图默认单次双任务 VLM（完整抄录文字 + 中文语义描述）并保留 `HIGH_DENSITY_OCR` 升级位；配合方案 A（`kb.ingest` 预冻结 + 终态按实际子调用实算之和 `settleAggregatedCommit`），纯文字 PDF 跳过 OCR、独立图免双调省下的积分和采购成本自动精确多退少补，无账实偏差。 |

**结论：方案二次复评通过，可正式进入编码实施（`T1` ~ `T7`）。**
