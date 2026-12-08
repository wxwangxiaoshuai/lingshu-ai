# 供评审代码设计附录（`@lingshu/kb`）

> 所属技术方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | Feature：`976-knowledge-base-foundation` | 状态：设计示意（尚未写入生产源码，未执行编译与运行）

本附录按模块给出关键类型契约、数据库迁移核心 DDL、核心分支逻辑骨架与 CHG 局部变更示意，供架构与代码评审直接判定设计质量。外围 CRUD 路由、Zod 表单展开与日志模板已省略。

---

## 1. 数据库 Schema 与 PG 迁移关键设计

- **拟新增文件**：`packages/db/migrations/0016_knowledge_base_foundation.sql`、`packages/db/src/schema/kb.ts`
- **审查重点**：
  1. `kb_chunk_vectors` 独立拆表（决策 D1），是否满足任意维度 Re-index 零停机且不膨胀 `tsvector` GIN 索引？
  2. 9 张表是否 100% 零物理外键、全表 `FORCE RLS` 且与 `tenant-guard.ts` 强租户表校验一致？

```sql
-- 设计示意（packages/db/migrations/0016_knowledge_base_foundation.sql 关键片段）
-- 前置：0001_m1_core_tables.sql 已执行 CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE kb_child_chunks (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  kb_id           TEXT NOT NULL,
  document_id     TEXT NOT NULL,
  parent_chunk_id TEXT NOT NULL,
  doc_version     INTEGER NOT NULL DEFAULT 1,
  chunk_index     INTEGER NOT NULL,
  chunk_type      TEXT NOT NULL,           -- TEXT / TABLE / IMAGE_DESC / QA
  section_path    TEXT[] NOT NULL DEFAULT '{}',
  page_no         INTEGER,
  content         TEXT NOT NULL,
  search_tokens   TSVECTOR NOT NULL,       -- 应用层 @node-rs/jieba (cutForSearch) 分词写入，零 PG 插件依赖
  is_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  effective_from  TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ,
  hit_count       BIGINT NOT NULL DEFAULT 0,
  last_hit_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at      TIMESTAMPTZ
);
COMMENT ON TABLE kb_child_chunks IS '知识库子切片表（用于高精度向量/全文召回，命中后归并至父块）';

CREATE INDEX idx_kb_child_chunks_fts ON kb_child_chunks USING GIN (search_tokens);
CREATE INDEX idx_kb_child_chunks_active_lookup
  ON kb_child_chunks (tenant_id, kb_id, is_enabled, effective_from, expires_at)
  WHERE deleted_at IS NULL;
CREATE INDEX idx_kb_child_chunks_doc_ver ON kb_child_chunks (tenant_id, document_id, doc_version);
CREATE INDEX idx_kb_child_chunks_parent ON kb_child_chunks (tenant_id, parent_chunk_id);

CREATE TABLE kb_chunk_vectors (
  id                    TEXT PRIMARY KEY,
  tenant_id             TEXT NOT NULL,
  kb_id                 TEXT NOT NULL,
  document_id           TEXT NOT NULL,
  child_chunk_id        TEXT NOT NULL,
  doc_version           INTEGER NOT NULL DEFAULT 1,
  index_version         INTEGER NOT NULL DEFAULT 1,
  embedding_model_key   TEXT NOT NULL,
  embedding_dimensions  INTEGER NOT NULL,
  embedding             VECTOR NOT NULL,   -- 无固定维度列，兼容多模型/维度升级
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE kb_chunk_vectors IS '知识库子块多版本向量表（支持 Re-index 双版本平滑重建与原子切换）';

CREATE UNIQUE INDEX uq_kb_chunk_vectors_child_idxver
  ON kb_chunk_vectors (tenant_id, child_chunk_id, index_version);
CREATE INDEX idx_kb_chunk_vectors_kb_ver
  ON kb_chunk_vectors (tenant_id, kb_id, index_version) WHERE is_active = TRUE;

-- 主流维度局部表达式 HNSW 索引（兼顾多维度与高性能）
CREATE INDEX idx_kb_chunk_vectors_hnsw_1024
  ON kb_chunk_vectors USING hnsw ((embedding::vector(1024)) vector_cosine_ops)
  WITH (m = 16, ef_construction = 64)
  WHERE is_active = TRUE AND embedding_dimensions = 1024;

CREATE INDEX idx_kb_chunk_vectors_hnsw_1536
  ON kb_chunk_vectors USING hnsw ((embedding::vector(1536)) vector_cosine_ops)
  WITH (m = 16, ef_construction = 64)
  WHERE is_active = TRUE AND embedding_dimensions = 1536;

-- 全量 9 张 KB 表统一启用 FORCE RLS（仅展示标准模板）
ALTER TABLE kb_child_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE kb_child_chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY p_kb_child_chunks_tenant_isolation ON kb_child_chunks
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );
```

---

## 2. 防碎片化切片器与中文分词器骨架

- **拟新增文件**：`packages/kb/src/tokenizer/jieba.tokenizer.ts`、`packages/kb/src/ingest/chunker.ts`、`packages/kb/src/ingest/source-adapter.ts`
- **审查重点**：
  1. 使用 `@node-rs/jieba`（索引端 `cutForSearch` 保留词频/词序、查询端 `cut` 去重且上限 24 词元），保留英文/数字型号（如 `X200Pro`），空词元跳过全文路并杜绝 `tsquery` 语法注入；
  2. 表格 `≤ 2000` 字原子父块保留且按行生成多条带表头子块、超长表分片强制注入表头行；Parent-Child 绑定 `sectionPath` 面包屑。

```ts
// 设计示意（packages/kb/src/tokenizer/jieba.tokenizer.ts）
import { Jieba } from '@node-rs/jieba';

export interface TokenizerPort {
  /** 输出空格分隔词串（保留词序与词频），供 PG to_tsvector('simple', $1) 索引 */
  tokenizeForIndex(text: string): string;
  /** 输出去重且安全截断的 PG tsquery 词元数组（空数组时调用方跳过全文路） */
  tokenizeForQuery(query: string): readonly string[];
}

const MODEL_CODE_RE = /[A-Za-z0-9][A-Za-z0-9._-]{1,}/g;
const MAX_QUERY_TOKENS = 24;
const STOP_SINGLE_CHARS = new Set(['的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '个', '上', '也', '很', '到', '说', '要', '去', '你', '会', '着', '没', '看', '好', '这']);

function sanitizeToken(raw: string): string {
  const w = raw.trim().toLowerCase();
  if (!w || (w.length === 1 && STOP_SINGLE_CHARS.has(w))) return '';
  // 剥离 tsquery 保留字符（&, |, !, :, ', (, ), *, \, <, >）
  return w.replace(/[&|!:'()*\\<>]/g, '');
}

export function createJiebaTokenizer(): TokenizerPort {
  const jieba = new Jieba(); // 只读静态默认词典，无状态安全复用；后续可 loadDict 扩展行业词典

  return {
    tokenizeForIndex(text: string): string {
      const tokens: string[] = [];
      // 1) 搜索引擎多粒度切分（保留词序与重复词频，供 PG ts_rank 计算 TF/位置权重）
      for (const seg of jieba.cutForSearch(text, true)) {
        const safe = sanitizeToken(seg);
        if (safe) tokens.push(safe);
      }
      // 2) 追加完整英文/数字型号（如 X200Pro、VIP-3），防被切碎
      for (const m of text.matchAll(MODEL_CODE_RE)) {
        const code = m[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
        if (code) tokens.push(code);
      }
      return tokens.join(' ');
    },

    tokenizeForQuery(query: string): readonly string[] {
      const seen = new Set<string>();
      for (const m of query.matchAll(MODEL_CODE_RE)) {
        const code = m[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
        if (code) seen.add(code);
      }
      for (const seg of jieba.cut(query, true)) {
        const safe = sanitizeToken(seg);
        if (safe) seen.add(safe);
        if (seen.size >= MAX_QUERY_TOKENS) break;
      }
      return [...seen].slice(0, MAX_QUERY_TOKENS);
    },
  };
}
```

```ts
// 设计示意（packages/kb/src/ingest/chunker.ts 核心规则）
export interface ParsedBlock {
  readonly kind: 'HEADING' | 'PARAGRAPH' | 'TABLE' | 'IMAGE' | 'QA';
  readonly headingLevel?: number;
  readonly text: string;
  readonly tableHeaderRow?: string;       // Markdown 表头行（含分隔线）
  readonly tableDataRows?: readonly string[];
  readonly pageNo?: number;
  readonly assetRef?: { readonly storageFileId: FileId; readonly caption?: string; readonly vlmDescription: string };
  readonly qa?: { readonly question: string; readonly similarQuestions: readonly string[]; readonly answer: string; readonly attachmentFileIds: readonly FileId[] };
}

const ATOMIC_TABLE_MAX_CHARS = 2000;
const PARENT_TARGET_CHARS = 1500;
const CHILD_TARGET_CHARS = 350;
const CHILD_OVERLAP_CHARS = 50;

function buildTableChildren(
  breadcrumb: string,
  header: string,
  rows: readonly string[],
  pageNo?: number,
): Array<{ content: string; pageNo?: number }> {
  if (rows.length === 0) return [{ content: `${breadcrumb}${header}`, pageNo }];
  const children: Array<{ content: string; pageNo?: number }> = [];
  let buf: string[] = [];
  let bufLen = breadcrumb.length + header.length;
  const flush = () => {
    if (buf.length === 0) return;
    children.push({ content: `${breadcrumb}${header}\n${buf.join('\n')}`, pageNo });
    buf = [];
    bufLen = breadcrumb.length + header.length;
  };
  for (const row of rows) {
    if (buf.length > 0 && bufLen + row.length + 1 > CHILD_TARGET_CHARS) flush();
    buf.push(row);
    bufLen += row.length + 1;
  }
  flush();
  return children;
}

export function sliceTableBlock(block: ParsedBlock, sectionPath: readonly string[]): ParentChildDraft[] {
  const header = block.tableHeaderRow ?? '';
  const rows = block.tableDataRows ?? [];
  const fullTable = [header, ...rows].filter(Boolean).join('\n');
  const breadcrumb = sectionPath.length > 0 ? `[${sectionPath.join(' > ')}]\n` : '';

  // 规则 1：中小型表格 <= 2000 字作为原子父块保留，同时按行生成多条带表头子块确保整表 100% 可召回
  if (fullTable.length <= ATOMIC_TABLE_MAX_CHARS) {
    return [{
      chunkType: 'TABLE',
      sectionPath,
      pageStart: block.pageNo,
      pageEnd: block.pageNo,
      content: `${breadcrumb}${fullTable}`,
      children: buildTableChildren(breadcrumb, header, rows, block.pageNo),
    }];
  }

  // 规则 2：超大表格按行分片，每片父块与子块头部均强制注入完整表头行
  const drafts: ParentChildDraft[] = [];
  let bufRows: string[] = [];
  let bufLen = header.length;
  const flush = () => {
    if (bufRows.length === 0) return;
    const sliceText = `${breadcrumb}${header}\n${bufRows.join('\n')}`;
    drafts.push({
      chunkType: 'TABLE',
      sectionPath,
      pageStart: block.pageNo,
      pageEnd: block.pageNo,
      content: sliceText,
      children: buildTableChildren(breadcrumb, header, bufRows, block.pageNo),
    });
    bufRows = [];
    bufLen = header.length;
  };
  for (const row of rows) {
    if (bufRows.length > 0 && bufLen + row.length + 1 > ATOMIC_TABLE_MAX_CHARS) flush();
    bufRows.push(row);
    bufLen += row.length + 1;
  }
  flush();
  return drafts;
}
```

```ts
// 设计示意（packages/kb/src/ingest/pdf-router.ts：保守回退 OCR 的按页智能分流）
export interface PdfPageProbe {
  readonly pageNo: number;              // 1-based
  readonly extractedText: string;
  readonly nonWsChars: number;
  readonly garbledCharRatio: number;    // \uFFFD 占比
  readonly hasImageOp: boolean;         // getOperatorList 命中 paintImageXObject / paintInlineImageXObject
  readonly hasMultiColumnOrTable: boolean; // 文本 X/Y 坐标存在多栏分段或密集行列对齐
}

export type PdfPageRoute = 'LOCAL_TEXT' | 'OCR_LAYOUT';

const MIN_LOCAL_TEXT_CHARS = 50;
const MAX_GARBLED_RATIO = 0.02;

/** 零漂移保守判定：任一风险信号触发即回退 OCR_LAYOUT，绝不漏图漏表 */
export function classifyPdfPage(probe: PdfPageProbe, forceOcr = false): PdfPageRoute {
  if (forceOcr) return 'OCR_LAYOUT';
  if (probe.nonWsChars < MIN_LOCAL_TEXT_CHARS) return 'OCR_LAYOUT';
  if (probe.garbledCharRatio >= MAX_GARBLED_RATIO) return 'OCR_LAYOUT';
  if (probe.hasImageOp || probe.hasMultiColumnOrTable) return 'OCR_LAYOUT';
  return 'LOCAL_TEXT';
}

/** 将需要 OCR 的页码合并为连续区间，再按 maxPagesPerCall 切批调用 978 ocr.parse */
export function coalescePageRanges(
  ocrPages: readonly number[],
  maxPagesPerCall: number,
): Array<{ readonly start: number; readonly end: number }> {
  if (ocrPages.length === 0) return [];
  const sorted = [...new Set(ocrPages)].sort((a, b) => a - b);
  const ranges: Array<{ start: number; end: number }> = [];
  let start = sorted[0]!;
  let prev = start;
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]!;
    if (cur === prev + 1 && cur - start + 1 <= maxPagesPerCall) {
      prev = cur;
    } else {
      ranges.push({ start, end: prev });
      start = cur;
      prev = cur;
    }
  }
  ranges.push({ start, end: prev });
  return ranges;
}
```

```ts
// 设计示意（packages/kb/src/ingest/image-bridge.ts：内嵌图去噪与同文档 SHA-256 去重）
const MIN_IMAGE_BYTES = 5 * 1024;
const MIN_IMAGE_SIDE_PX = 64;
const MAX_ASPECT_RATIO = 15;
const REPEATED_LOGO_PAGE_THRESHOLD = 3;

export function isDecorativeNoiseImage(meta: {
  readonly byteLength: number;
  readonly width?: number;
  readonly height?: number;
}): boolean {
  if (meta.byteLength < MIN_IMAGE_BYTES) return true;
  if (meta.width !== undefined && meta.height !== undefined) {
    if (meta.width < MIN_IMAGE_SIDE_PX || meta.height < MIN_IMAGE_SIDE_PX) return true;
    const ratio = Math.max(meta.width / meta.height, meta.height / meta.width);
    if (ratio > MAX_ASPECT_RATIO) return true;
  }
  return false;
}

/** 同文档内按图片 SHA-256 统计出现页数：横跨 >=3 页的重复图视为页眉/页脚 Logo 跳过，其余命中哈希缓存免重调 VLM */
export function detectRepeatedLogoHashes(
  images: readonly { readonly sha256: string; readonly pageNo?: number }[],
): ReadonlySet<string> {
  const pagesByHash = new Map<string, Set<number>>();
  for (const img of images) {
    if (img.pageNo === undefined) continue;
    const set = pagesByHash.get(img.sha256) ?? new Set<number>();
    set.add(img.pageNo);
    pagesByHash.set(img.sha256, set);
  }
  const logos = new Set<string>();
  for (const [hash, pages] of pagesByHash) {
    if (pages.size >= REPEATED_LOGO_PAGE_THRESHOLD) logos.add(hash);
  }
  return logos;
}
```

---

## 3. 混合检索与 RRF / 门店加权 / 预算截断

- **拟新增文件**：`packages/kb/src/ports/kb-search.port.ts`、`packages/kb/src/search/rrf-fusion.ts`、`packages/kb/src/services/kb-search.service.ts`、`packages/kb/src/services/kb-asset.service.ts`
- **审查重点**：
  1. 双事务并行召回（租户库 + 已挂载平台库）确保不放宽 `FORCE RLS`；
  2. RRF + `STORE_SCOPED` 轻量加权 + 子块向上去重至父块 + `maxContextChars` 预算控制 + `highConfidenceQaMatch` 信号；
  3. 平台库图片资产受控签发绝不绕过 `kb_tenant_mounts` 挂载校验。

```ts
// 设计示意（packages/kb/src/ports/kb-search.port.ts）
export interface KbSearchInput {
  readonly query: string;
  readonly storeId?: StoreId;
  readonly kbIds?: readonly KbId[];
  readonly bizScopes?: readonly string[];
  readonly includePlatformShared?: boolean; // 默认 true
  readonly metadataFilter?: Record<string, string | number | boolean>;
  readonly topK?: number;                   // 默认 5，上限 20
  readonly maxContextChars?: number;        // 可选总上下文字符预算
  readonly scoreThreshold?: number;         // 默认 0.25（Rerank 开启时按精排分过滤）
  readonly enableRerank?: boolean;          // 默认 true
  readonly callerSource: KbSearchCallerSource;
  readonly includeDebugScores?: boolean;    // 仅召回测试沙箱开启
}

export interface KbSearchHit {
  readonly parentChunkId: KbParentChunkId;
  readonly matchedChildChunkId: KbChildChunkId;
  readonly kbId: KbId;
  readonly scope: KbScope;                  // TENANT_GLOBAL | STORE_SCOPED | PLATFORM_SHARED
  readonly documentId: KbDocumentId;
  readonly documentTitle: string;
  readonly chunkType: KbChunkType;
  readonly sectionPath: readonly string[];
  readonly pageNo?: number;
  readonly content: string;                 // 完整父块正文（Q&A 含标准问与标准答）
  readonly score: number;
  readonly attachments: readonly {
    readonly assetId: KbChunkAssetId;
    readonly mediaType: KbAssetMediaType;
    readonly caption?: string;
    readonly pageNo?: number;
  }[];
  readonly debug?: {
    readonly vectorScore?: number;
    readonly ftsScore?: number;
    readonly rrfScore: number;
    readonly storeBoosted: boolean;
    readonly rerankScore?: number;
    readonly matchedChildSnippet: string;
  };
}

export interface KbSearchOutput {
  readonly hits: readonly KbSearchHit[];
  readonly highConfidenceQaMatch: boolean;
  readonly latencyMs: number;
}

export interface KbSearchPort {
  search(ctx: TenantContext, input: KbSearchInput): Promise<KbSearchOutput>;
}
```

```ts
// 设计示意（packages/kb/src/search/rrf-fusion.ts）
export const DEFAULT_RRF_K = 60;
export const DEFAULT_STORE_BOOST = 1.15;

export function fuseAndWeightCandidates(params: {
  readonly vectorRanked: readonly RawCandidate[];
  readonly ftsRanked: readonly RawCandidate[];
  readonly currentStoreId?: StoreId;
  readonly storeBoostFactor?: number;
}): FusedCandidate[] {
  const boost = params.storeBoostFactor ?? DEFAULT_STORE_BOOST;
  const map = new Map<KbChildChunkId, FusedCandidate>();

  params.vectorRanked.forEach((item, idx) => {
    const rrf = 1 / (DEFAULT_RRF_K + idx + 1);
    map.set(item.childChunkId, { ...item, vectorScore: item.rawScore, rrfScore: rrf, storeBoosted: false });
  });

  params.ftsRanked.forEach((item, idx) => {
    const rrf = 1 / (DEFAULT_RRF_K + idx + 1);
    const existing = map.get(item.childChunkId);
    if (existing) {
      existing.ftsScore = item.rawScore;
      existing.rrfScore += rrf;
    } else {
      map.set(item.childChunkId, { ...item, ftsScore: item.rawScore, rrfScore: rrf, storeBoosted: false });
    }
  });

  for (const cand of map.values()) {
    if (cand.scope === 'STORE_SCOPED' && params.currentStoreId && cand.storeId === params.currentStoreId) {
      cand.rrfScore *= boost;
      cand.storeBoosted = true;
    }
  }
  return [...map.values()].sort((a, b) => b.rrfScore - a.rrfScore);
}
```

```ts
// 设计示意（packages/kb/src/services/kb-asset.service.ts 平台库图片受控签发）
export async function getControlledAssetDownloadUrl(
  ctx: TenantContext,
  assetId: KbChunkAssetId,
): Promise<{ assetId: KbChunkAssetId; downloadUrl: string; expiresAt: string }> {
  // 1) 先查当前租户私有资产
  const ownAsset = await withTenantTransaction(db, ctx.tenantId, (tx) =>
    kbRepo.findAssetById(tx, ctx.tenantId, assetId),
  );
  if (ownAsset) {
    const signed = await fileService.getDownloadUrl(ctx, ownAsset.storageFileId, 300);
    return { assetId, downloadUrl: signed.downloadUrl, expiresAt: signed.expiresAt };
  }

  // 2) 非本租户私有资产：先在租户事务查活跃挂载的平台库列表
  const mountedKbIds = await withTenantTransaction(db, ctx.tenantId, (tx) =>
    kbRepo.listActiveMountedPlatformKbIds(tx, ctx.tenantId),
  );
  if (mountedKbIds.length === 0) {
    throw AppError.notFound('未找到该图片资产或无权访问', 'KB_DOCUMENT_NOT_FOUND');
  }

  // 3) 在 PLATFORM_TENANT_ID 事务内校验资产属于已挂载且 PUBLISHED 的平台库
  const platformAsset = await withTenantTransaction(db, PLATFORM_TENANT_ID, (tx) =>
    kbRepo.findPublishedPlatformAssetById(tx, PLATFORM_TENANT_ID, assetId, mountedKbIds),
  );
  if (!platformAsset) {
    throw AppError.notFound('未找到该图片资产或未挂载对应平台知识库', 'KB_PLATFORM_MOUNT_REQUIRED');
  }

  // 4) 以 PLATFORM_TENANT_ID 上下文签发短期下载链接，绝不放宽 storage_files FORCE RLS
  const platformCtx: TenantContext = { ...ctx, tenantId: PLATFORM_TENANT_ID };
  const signed = await fileService.getDownloadUrl(platformCtx, platformAsset.storageFileId, 300);
  return { assetId, downloadUrl: signed.downloadUrl, expiresAt: signed.expiresAt };
}
```

---

## 4. `kb.ingest` 异步入库与聚合计费编排

- **拟新增文件**：`packages/kb/src/services/kb-ingest.pipeline.ts`
- **审查重点**：
  1. 系统异常 → `FAILED` + `releaseHold`（全额免单）；内容违规（`block`/`review` Fail-Close）→ `REJECTED_UNSAFE` + `settleAggregatedCommit`（按实结算防白嫖）；
  2. 所有下游子调用（OCR、VLM `chat.invoke`、Moderation、Embedding）统一携带 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey: 'kb.ingest', parentHoldId }`，杜绝重复扣费；
  3. 仅在最后单事务内原子切换 `kb_documents.active_version = targetVersion` 并置 `READY`，失败不污染旧版。

```ts
// 设计示意（packages/kb/src/services/kb-ingest.pipeline.ts 核心结算与状态流转）
export async function executeIngestJob(ctx: TenantContext, job: KbIngestJobPayload): Promise<void> {
  const isPlatform = ctx.tenantId === PLATFORM_TENANT_ID;
  const subCallBreakdown: AggregatedSubCallBreakdownItem[] = [];
  let holdId: HoldId | null = null;
  let renewTimer: ReturnType<typeof setInterval> | null = null;

  try {
    // 1) 按 kb.ingest（3 点/页）估算保守预冻结基线（终态严格按全部子调用实算之和多退少补）
    const estimatedPages = await estimateIngestPages(ctx, job);
    if (!isPlatform) {
      const hold = await meteringService.estimateAndHold(ctx, {
        meterKey: 'kb.ingest',
        idempotencyKey: `kb_ingest:${job.documentId}:v${job.targetVersion}`,
        estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedPages },
      });
      holdId = hold.holdId;
      renewTimer = setInterval(() => {
        void meteringService.renewHold(ctx, { holdId: hold.holdId, extendSeconds: 120 }).catch((err) => {
          logger.warn({ err, holdId: hold.holdId }, 'kb.ingest Hold 心跳续期失败');
        });
      }, 60_000);
    }

    const billingContext: SubCallBillingContext | undefined = holdId
      ? { mode: 'AGGREGATE_TO_PARENT', parentBizKey: 'kb.ingest', parentHoldId: holdId }
      : undefined;

    // 2) 解析 + 内嵌图转存 COS(SERVER_ONLY) + VLM 描述(CHG-05) + 防碎片化切片
    await markDocStatus(ctx.tenantId, job.documentId, 'PARSING');
    const parsed = await parseAndChunkDocument(ctx, job, billingContext, subCallBreakdown);

    // 3) 978 多模态内容安全审核（父块文本 + 全部图片，block/review 均 Fail-Close）
    await markDocStatus(ctx.tenantId, job.documentId, 'MODERATION');
    const modResult = await runMultimodalModeration(ctx, parsed, billingContext, subCallBreakdown);
    if (modResult.decision !== 'pass') {
      await markDocRejectedUnsafe(ctx.tenantId, job.documentId, modResult.reasonSummary);
      // 违规驳回已真实消耗解析与审核算力，按已产生子调用实算之和结算防白嫖（方案 A 唯一口径）
      if (holdId) {
        await settleKbIngestHold(ctx, holdId, subCallBreakdown);
      }
      return;
    }

    // 4) 向量化 + 中文分词 tsvector
    await markDocStatus(ctx.tenantId, job.documentId, 'EMBEDDING');
    const vectors = await embedChildChunks(ctx, parsed, billingContext, subCallBreakdown);

    // 5) 单事务落库新版本切片/向量/资产 + 原子切换 active_version + 软删旧版本
    await commitDocumentVersionAtomically(ctx.tenantId, job, parsed, vectors);

    // 6) 聚合结算（严格按全部子调用实算积分与进价之和单笔多退少补，0 误差对齐 978 强校验）
    if (holdId) {
      await settleKbIngestHold(ctx, holdId, subCallBreakdown);
    }
  } catch (err) {
    // 系统级异常：标记 FAILED 并按 freeOnFailure=true 全额释放预冻结积分
    await markDocFailed(ctx.tenantId, job.documentId, err);
    if (holdId) {
      await meteringService.releaseHold(ctx, { holdId, failureReason: 'KB_INGEST_SYSTEM_FAILURE' });
    }
    throw err;
  } finally {
    if (renewTimer) clearInterval(renewTimer);
  }
}

async function settleKbIngestHold(
  ctx: TenantContext,
  holdId: HoldId,
  breakdown: readonly AggregatedSubCallBreakdownItem[],
): Promise<void> {
  const actualPoints = breakdown.reduce((acc, item) => acc + item.points, 0);
  const costCnyMicros = breakdown.reduce((acc, item) => acc + item.costCnyMicros, 0);
  await meteringService.settleAggregatedCommit(ctx, {
    holdId,
    actualPoints,
    costCnyMicros,
    breakdown,
  });
}
```

---

## 5. CHG-04 `MeteringService` 全局算力/冻结门禁

- **拟修改文件**：`packages/core-domains/src/catalog-pricing/domain/catalog-pricing.types.ts`、`packages/core-domains/src/catalog-pricing/metering.service.ts`、`apps/api/src/modules/compliance/merchant-compliance.routes.ts`
- **审查重点**：
  1. 通过只读 `TenantAccessGuardPort` 解耦，严禁在 `catalog-pricing` 直接查 `tenants` 表；
  2. 仅拦截 `estimateAndHold` 与 `meterAndConsume`，绝不拦截 `settleCommit` / `settleAggregatedCommit` / `releaseHold` / `renewHold`；
  3. 放行状态严格对齐 `@lingshu/billing` `canExecuteActiveAiTasks`（`TRIAL` / `ACTIVE` / `PENDING_DOWNGRADE` / `GRACE_PERIOD`）。

```ts
// 设计示意（packages/core-domains/src/catalog-pricing/domain/catalog-pricing.types.ts）
export interface TenantAccessState {
  readonly tenantId: TenantId;
  readonly status: TenantStatus;
  readonly isFrozen: boolean;
}

export interface TenantAccessGuardPort {
  getTenantAccessState(tenantId: TenantId): Promise<TenantAccessState | null>;
}

// MeteringServiceDeps 新增（必填，编译期兜底防止新入口漏接；纯单元测试统一传 allowAll stub）：
// readonly tenantAccessGuard: TenantAccessGuardPort;
```

```ts
// 设计示意（packages/core-domains/src/catalog-pricing/metering.service.ts）
async function assertTenantCanConsumeCompute(ctx: TenantContext): Promise<void> {
  if (ctx.tenantId === PLATFORM_TENANT_ID) return;

  const state = await deps.tenantAccessGuard.getTenantAccessState(ctx.tenantId);
  if (!state || state.isFrozen) {
    throw AppError.of({
      code: 'TENANT_FROZEN_READONLY',
      httpStatus: 403,
      message: '当前企业已被平台风控冻结，无法执行算力消耗操作',
    });
  }
  if (state.status === 'FROZEN_READONLY') {
    throw AppError.of({
      code: 'TENANT_FROZEN_READONLY',
      httpStatus: 403,
      message: '当前企业处于只读冻结状态，无法执行算力消耗操作',
    });
  }
  if (!canExecuteActiveAiTasks(state.status as SubscriptionStatus)) {
    throw AppError.of({
      code: 'SUBSCRIPTION_NOT_ACTIVE',
      httpStatus: 403,
      message: '当前企业订阅状态不可执行 AI 算力任务，请先激活或续费订阅',
      action: 'UPGRADE_PLAN',
    });
  }
}

// 仅在 estimateAndHold 与 meterAndConsume 入口首行调用：
// await assertTenantCanConsumeCompute(ctx);
// settleCommit / settleAggregatedCommit / releaseHold / renewHold 严禁调用，防僵尸 Hold！
```

---

## 6. CHG-05 Chat 聚合子调用与 CHG-03 OCR 驱动增强

- **拟修改文件**：`packages/model-runtime/src/types.ts`、`packages/model-runtime/src/core/runtime-pipeline.ts`、`packages/model-runtime/src/protocols/ocr-driver.ts`
- **审查重点**：
  1. `executeSyncWithGovernance` 新增 `AGGREGATED_SUB_CALL` 分支与 `modality-pipeline.ts` 语义 100% 对齐；
  2. `ocr_zhipu_layout` 透传 `start_page_id`/`end_page_id`/`return_crop_images: true` 并解析 `layout_details` 内嵌图，`ocr_paddle` 解析 `markdown.images`，均向后兼容。

```ts
// 设计示意（packages/model-runtime/src/core/runtime-pipeline.ts 局部改动）
const isPlatform = params.ctx.tenantId === PLATFORM_TENANT_ID;
const isAggregated = !isPlatform && params.billingContext?.mode === 'AGGREGATE_TO_PARENT';
const billingMode: ModelBillingMode = isPlatform
  ? 'COST_ONLY'
  : isAggregated
    ? 'AGGREGATED_SUB_CALL'
    : 'CREDIT_HOLD_COMMIT';

// 1) Hold 阶段：仅 CREDIT_HOLD_COMMIT 执行 estimateAndHold；COST_ONLY 与 AGGREGATED_SUB_CALL 跳过
// 2) 成功结算阶段：
if (isAggregated) {
  const subCalc = await deps.billingPort.calculateSubCallMetering(params.ctx, {
    meterKey: selected.meterKey,
    usage: normalizedUsage,
  });
  // 写入 invocation log（billingMode='AGGREGATED_SUB_CALL', parentBizKey, parentHoldId, chargedPoints=0）
  // 返回 billingSummary: { billingMode: 'AGGREGATED_SUB_CALL', points: subCalc.points, costCnyMicros: subCalc.costCnyMicros }
}
```

```ts
// 设计示意（packages/model-runtime/src/protocols/ocr-driver.ts 局部改动）
// 1) ocr_zhipu_layout 请求体补充：
const body: Record<string, unknown> = {
  model: input.providerModelId || 'glm-ocr',
  file: toDataUri(input.source),
  return_crop_images: true,
  ...(input.pageRange ? { start_page_id: input.pageRange.start, end_page_id: input.pageRange.end } : {}),
};
// 解析 json.layout_details -> 按页归类 label === 'image' 或含 crop_image/image_url 的项至 OcrPageBlock.extractedImages

// 2) ocr_paddle 响应解析补充：
// 对 layoutParsingResults[i].markdown?.images (Record<string, string>)，将每条 [imgKey, imgVal]
// 映射为 { imageId: imgKey, ...(imgVal.startsWith('http') ? { url: imgVal } : { base64: imgVal }) }
// 挂载到对应 OcrPageBlock.extractedImages
```
