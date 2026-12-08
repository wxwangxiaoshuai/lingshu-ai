# 974 供评审的代码设计（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（尚未写入生产源码，未运行测试）

本附录按模块给出决定正确性、权限边界与交互不变量的关键代码骨架与审查问题，省略外围布局样板与常规 CRUD 表单绑定。

---

## 1. 后端增量：受控白名单凭证只读预览（CHG-03）与布尔查询修复（DR-01）

**涉及文件**：
- 修改：`packages/core-domains/src/file/file-query.port.ts`（`getSignedReadUrlPlatform` 返回扩展）
- 修改：`packages/db/src/repositories/compliance-platform.repository.ts`（新增 `findTenantWhitelistByIdPlatform`）
- 修改：`apps/api/src/modules/compliance/compliance-admin.service.ts`（注入 `fileQueryPort` 并新增服务方法）
- 修改：`apps/api/src/modules/compliance/admin-compliance.routes.ts`（新增 1 条 GET 路由 + 修复 3 处 `z.coerce.boolean()`）
- 修改：`apps/api/src/modules/compliance/merchant-compliance.routes.ts`（修复 1 处 `z.coerce.boolean()`）
- 修改：`apps/api/src/app.ts`（装配传入既有 `fileQueryPort`）

**审查重点**：
1. `findTenantWhitelistByIdPlatform` 必须联表 `compliance_dictionaries` 强过滤 `ownerScope = 'TENANT'` 且 `layer = 'TENANT_WHITELIST'`，防止拿平台词条或黑名单 `entryId` 探针。
2. 严禁接受客户端任意 `fileId`；仅对目标白名单记录自身绑定的 `qualificationFileId` 调用 `fileQueryPort.getSignedReadUrlPlatform`（内置 `audit_logs` 写入与 `CONFIRMED` 校验）。
3. 既有路由的 `isActive` / `expiredOnly` 严禁使用 `z.coerce.boolean()`（`Boolean("false") === true`），必须使用显式字符串布尔解析 `QueryBooleanSchema`（DR-01）。

```ts
// [设计示意] packages/core-domains/src/file/file-query.port.ts（向后兼容扩展返回值）
export interface PlatformSignedReadUrl {
  readonly url: string;
  readonly expiresAt: string;
  readonly mimeType: string;
  readonly originalFileName: string;
}

// getSignedReadUrlPlatform 内部最后一行：
return {
  url: signed.downloadUrl,
  expiresAt: signed.expiresAt.toISOString(),
  mimeType: row.actualMimeType ?? row.declaredMimeType,
  originalFileName: row.originalFileName,
};
```

```ts
// [设计示意] packages/db/src/repositories/compliance-platform.repository.ts
async findTenantWhitelistByIdPlatform(
  tx: PlatformTx,
  entryId: ComplianceWordId,
): Promise<ComplianceWordEntryRow | null> {
  const rows = await tx
    .select({ entry: complianceWordEntries })
    .from(complianceWordEntries)
    .innerJoin(
      complianceDictionaries,
      eq(complianceWordEntries.dictionaryId, complianceDictionaries.id),
    )
    .where(
      and(
        eq(complianceWordEntries.id, entryId),
        eq(complianceWordEntries.ownerScope, 'TENANT'),
        eq(complianceDictionaries.layer, 'TENANT_WHITELIST'),
        isNull(complianceWordEntries.deletedAt),
      ),
    )
    .limit(1);
  return rows[0]?.entry ?? null;
}
```

```ts
// [设计示意] apps/api/src/modules/compliance/compliance-admin.service.ts
export interface ComplianceAdminServiceDeps {
  readonly db: LingShuDb;
  readonly snapshotCache: VersionedSnapshotCache;
  readonly fileQueryPort: FileQueryPort;
}

async getTenantWhitelistQualificationDownloadUrl(
  ctx: TenantContext,
  entryId: ComplianceWordId,
): Promise<WhitelistQualificationDownloadUrlDto> {
  const entry = await withPlatformAdminTransaction(deps.db, (tx) =>
    complianceRepository.findTenantWhitelistByIdPlatform(tx, entryId),
  );
  if (!entry) {
    throw AppError.of({
      code: 'COMPLIANCE_WORD_NOT_FOUND',
      httpStatus: 404,
      message: '目标租户白名单记录不存在',
    });
  }
  if (!entry.qualificationFileId) {
    throw AppError.of({
      code: 'FILE_NOT_FOUND',
      httpStatus: 404,
      message: '该白名单词条未上传资质证明文件',
    });
  }
  const signed = await deps.fileQueryPort.getSignedReadUrlPlatform({
    fileId: entry.qualificationFileId as FileId,
    actorUserId: ctx.userId,
    traceId: ctx.traceId,
    ttlSeconds: 300,
  });
  return {
    entryId: entry.id as ComplianceWordId,
    fileId: entry.qualificationFileId as FileId,
    downloadUrl: signed.url,
    expiresAt: signed.expiresAt,
    mimeType: signed.mimeType,
    originalFileName: signed.originalFileName,
  };
}
```

```ts
// [设计示意] apps/api/src/modules/compliance/admin-compliance.routes.ts & merchant-compliance.routes.ts（DR-01）
/** HTTP query string 布尔解析：严禁使用 z.coerce.boolean()，避免 "false" 被 Boolean("false") 误判为 true */
const QueryBooleanSchema = z.preprocess((raw) => {
  if (raw === undefined || raw === '') return undefined;
  if (raw === true || raw === 'true') return true;
  if (raw === false || raw === 'false') return false;
  return raw; // 非法值透传给 z.boolean() 触发 400 校验错误
}, z.boolean().optional());

// 替换以下 4 处：
// - admin-compliance.routes.ts: ListDictsQuerySchema.isActive / ListEntriesQuerySchema.isActive / ListWhitelistsQuerySchema.expiredOnly
// - merchant-compliance.routes.ts: ListTenantEntriesQuerySchema.isActive
```

```ts
// [设计示意] apps/api/src/modules/compliance/admin-compliance.routes.ts
app.get(
  '/compliance/tenant-whitelists/:entryId/qualification-download-url',
  { preHandler: [guard] }, // requireAdminAuth({ permission: 'admin.compliance.manage' })
  async (req) => {
    const { entryId } = z.object({ entryId: ComplianceWordIdSchema }).parse(req.params);
    const data = await deps.adminService.getTenantWhitelistQualificationDownloadUrl(
      req.tenantContext!,
      entryId,
    );
    return ApiResult.ok(data, req.traceId);
  },
);
```

---

## 2. `packages/ui` 新增轻量原语

**涉及文件**：
- 新增：`packages/ui/src/local-file-picker.tsx`
- 新增：`packages/ui/src/text-mark.tsx`
- 修改：`packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts`、`apps/web-admin/src/gallery/GalleryPage.tsx`

**审查重点**：
1. 满足门禁 U1–U5（无硬编码色值、无紫粉、画廊登记、带状态矩阵与键盘单测）。
2. `LocalFilePicker` 选完文件后重置 `input.value = ''`，允许用户修正同名 CSV 后再次选择触发 `onChange`。

```tsx
// [设计示意] packages/ui/src/local-file-picker.tsx
export interface LocalFilePickerProps {
  readonly accept: readonly string[];
  readonly maxSizeBytes?: number;
  readonly disabled?: boolean;
  readonly label?: string;
  readonly hint?: string;
  readonly selectedFileName?: string | null;
  readonly error?: string;
  readonly onSelect: (file: File) => void;
  readonly onClear?: () => void;
  readonly onReject?: (reason: string) => void;
}
// 内部校验：后缀/MIME 匹配 accept + file.size <= maxSizeBytes；
// 触发区使用 role="button" + tabIndex={0}，监听 Enter / Space 与 DragOver / Drop；
// 选中后 e.target.value = '' 支持重复选同名文件。
```

```tsx
// [设计示意] packages/ui/src/text-mark.tsx
export interface TextMarkProps {
  readonly tone: 'danger' | 'warning' | 'brand';
  readonly active?: boolean;
  readonly onClick?: () => void;
  readonly children: ReactNode;
  readonly title?: string;
}
// 使用 cva 映射 packages/ui/src/tokens.css 既有语义 Token（DR-02：不引用不存在的 border-warning-border）：
// danger  -> bg-danger-subtle text-danger border-b border-danger-border
// warning -> bg-warning-subtle text-warning border-b border-warning/40
// brand   -> bg-surface-selected text-brand border-b border-brand
// active  -> ring-2 ring-focus ring-offset-1
// 若传 onClick 渲染语义化 <button type="button" aria-pressed={active}>，否则渲染 <mark>。
```

---

## 3. 管理端 `/jobs` 自动轮询与状态管理

**涉及文件**：
- 新增：`apps/web-admin/src/pages/jobs/use-polling.ts`

**审查重点**：
1. 默认 `intervalMs = 0`（关闭），支持 `10_000` / `30_000`；`document.hidden` 或 `paused`（任意抽屉/弹窗开启）时立即暂停，恢复可见或关闭抽屉后自动恢复周期。
2. 通过 `inFlightRef` 避免慢网络下请求重叠堆积；卸载时 100% 清理定时器与 `visibilitychange` 监听（NFR-04）。

```ts
// [设计示意] apps/web-admin/src/pages/jobs/use-polling.ts
import { useEffect, useRef, useState } from 'react';

export type PollingIntervalMs = 0 | 10_000 | 30_000;

export function usePolling(options: {
  readonly intervalMs: PollingIntervalMs;
  readonly paused: boolean;
  readonly onTick: () => Promise<void>;
}): { readonly isSuspended: boolean } {
  const [isDocHidden, setIsDocHidden] = useState(
    () => typeof document !== 'undefined' && document.hidden,
  );
  const onTickRef = useRef(options.onTick);
  onTickRef.current = options.onTick;
  const inFlightRef = useRef(false);

  useEffect(() => {
    const handleVisibility = () => setIsDocHidden(document.hidden);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  const isSuspended = options.intervalMs > 0 && (options.paused || isDocHidden);

  useEffect(() => {
    if (options.intervalMs <= 0 || options.paused || isDocHidden) return;
    const timer = window.setInterval(() => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      void onTickRef
        .current()
        .catch(() => undefined) // DR-05：吞掉已由业务层处理的异常，避免 unhandledrejection
        .finally(() => {
          inFlightRef.current = false;
        });
    }, options.intervalMs);
    return () => window.clearInterval(timer);
  }, [options.intervalMs, options.paused, isDocHidden]);

  return { isSuspended };
}
```

---

## 4. 管理端 `/compliance` 批量导入解析器与三态判定

**涉及文件**：
- 新增：`apps/web-admin/src/pages/compliance/csv-word-parser.ts`
- 新增：`apps/web-admin/src/pages/compliance/whitelist-status.ts`

**审查重点**：
1. 支持 UTF-8 BOM 剥离、RFC4180 双引号转义（含字段内逗号）、中英文表头自动跳过、`safePhrases` 分号 `;` 拆分。
2. 逐行复用 `@lingshu/shared` 的 `PlatformWordEntryInputSchema` 校验，严格阻断超 `COMPLIANCE_LIMITS.BATCH_IMPORT_MAX`（1000）条输入（BR-06）。
3. 租户白名单三态判定严格遵循 BR-07 优先级：`!isActive` 优先于 `expiresAt <= now`。

```ts
// [设计示意] apps/web-admin/src/pages/compliance/csv-word-parser.ts
import {
  COMPLIANCE_LIMITS,
  PlatformWordEntryInputSchema,
  type z,
} from '@lingshu/shared';

export type PlatformWordEntryInput = z.infer<typeof PlatformWordEntryInputSchema>;

export interface ParsedWordImportRow {
  readonly rowNumber: number;
  readonly rawLine: string;
  readonly entry?: PlatformWordEntryInput;
  readonly errors: readonly string[];
}

export interface WordImportParseResult {
  readonly rows: readonly ParsedWordImportRow[];
  readonly validEntries: readonly PlatformWordEntryInput[];
  readonly errorCount: number;
  readonly exceedsLimit: boolean;
}

const HEADER_KEYWORDS = new Set(['word', '敏感词', '词条']);

const SEVERITY_ALIASES: Readonly<Record<string, 'BLOCK' | 'WARN'>> = {
  BLOCK: 'BLOCK',
  WARN: 'WARN',
  强制拦截: 'BLOCK',
  拦截: 'BLOCK',
  风险预警: 'WARN',
  预警: 'WARN',
};

const MATCH_MODE_ALIASES: Readonly<Record<string, 'CONTAINS' | 'WORD_BOUNDARY'>> = {
  CONTAINS: 'CONTAINS',
  WORD_BOUNDARY: 'WORD_BOUNDARY',
  包含匹配: 'CONTAINS',
  整词边界: 'WORD_BOUNDARY',
};

function normalizeEnumCell<T extends string>(
  raw: string | undefined,
  aliases: Readonly<Record<string, T>>,
): string | undefined {
  if (!raw) return undefined;
  return aliases[raw] ?? aliases[raw.toUpperCase()] ?? raw; // 未知值保留原样交由 Zod 报错
}

function parseBooleanCell(raw: string | undefined): { value?: boolean; error?: string } {
  if (!raw) return { value: undefined };
  const lower = raw.toLowerCase();
  if (lower === 'true' || lower === '1' || raw === '是') return { value: true };
  if (lower === 'false' || lower === '0' || raw === '否') return { value: false };
  return { error: `allowTenantWhitelist: 无法识别的布尔值「${raw}」（支持 true/false/1/0/是/否）` };
}

/** RFC4180 单行 CSV 切分（支持双引号包裹及 "" 转义；检测未闭合引号，DR-03） */
export function splitCsvLine(line: string): { readonly cols: string[]; readonly unclosedQuote: boolean } {
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return { cols, unclosedQuote: inQuotes };
}

/**
 * 统一解析 CSV / 多行文本导入：
 * 列顺序：word, severity, matchMode, category, suggestedReplacement, legalBasis, allowTenantWhitelist, safePhrases(分号分隔)
 * 文本模式允许仅填第 1 列（其余自动走 Schema 默认值）。
 */
export function parseWordImportContent(rawText: string): WordImportParseResult {
  const cleaned = rawText.replace(/^\uFEFF/, '');
  const rawLines = cleaned.split(/\r?\n/);
  const rows: ParsedWordImportRow[] = [];
  const validEntries: PlatformWordEntryInput[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!.trim();
    if (!line) continue;
    const { cols, unclosedQuote } = splitCsvLine(line);
    if (unclosedQuote) {
      rows.push({ rowNumber: i + 1, rawLine: line, errors: ['存在未闭合的双引号，请检查 CSV 格式'] });
      continue;
    }
    if (rows.length === 0 && HEADER_KEYWORDS.has(cols[0]!.toLowerCase())) {
      continue; // 跳过首行表头
    }
    const boolCell = parseBooleanCell(cols[6]);
    const candidate = {
      word: cols[0] ?? '',
      severity: normalizeEnumCell(cols[1], SEVERITY_ALIASES),
      matchMode: normalizeEnumCell(cols[2], MATCH_MODE_ALIASES),
      category: cols[3] || undefined,
      suggestedReplacement: cols[4] ? cols[4] : undefined,
      legalBasis: cols[5] || undefined,
      allowTenantWhitelist: boolCell.value,
      safePhrases: cols[7]
        ? cols[7].split(';').map((s) => s.trim()).filter(Boolean)
        : undefined,
    };
    const parsed = PlatformWordEntryInputSchema.safeParse(candidate);
    if (parsed.success && !boolCell.error) {
      rows.push({ rowNumber: i + 1, rawLine: line, entry: parsed.data, errors: [] });
      validEntries.push(parsed.data);
    } else {
      const errors = [
        ...(boolCell.error ? [boolCell.error] : []),
        ...(parsed.success ? [] : parsed.error.issues.map((iss) => `${iss.path.join('.') || '行'}: ${iss.message}`)),
      ];
      rows.push({ rowNumber: i + 1, rawLine: line, errors });
    }
  }

  return {
    rows,
    validEntries,
    errorCount: rows.length - validEntries.length,
    exceedsLimit: rows.length > COMPLIANCE_LIMITS.BATCH_IMPORT_MAX,
  };
}
```

```ts
// [设计示意] apps/web-admin/src/pages/compliance/whitelist-status.ts
export type TenantWhitelistDisplayStatus = 'revoked' | 'expired' | 'active';

/** BR-07 三态判定：!isActive 优先于过期判定，仅 active / expired（即 isActive=true）允许撤回 */
export function resolveWhitelistStatus(
  row: { readonly isActive: boolean; readonly expiresAt: string | null },
  nowMs: number = Date.now(),
): TenantWhitelistDisplayStatus {
  if (!row.isActive) return 'revoked';
  if (row.expiresAt && Date.parse(row.expiresAt) <= nowMs) return 'expired';
  return 'active';
}
```

---

## 5. 商家端合规检测命中区间高亮算法

**涉及文件**：
- 新增：`apps/web-merchant/src/pages/compliance/highlight-segments.ts`

**审查重点**：
1. 严禁前端二次正则匹配，100% 依据后端返回的 `ComplianceHit.start` / `end` 切分（BR-12）。
2. 防御越界（钳制至 `[0, text.length]`）与多词重叠（按 `start` 升序、`BLOCK` 优先于 `WARN`、较长匹配优先；被前序区间覆盖的次优先级命中跳过正文重复切片，但仍保留在下方命中详情列表中供查看）。
3. 多字段模式下后端按 `packages/compliance/src/guard.service.ts:62-75` 返回 `fieldPath`（`title`、`body`、`tags[0]`、`tags[1]` 等），右栏需通过 `resolveFieldTextByPath` 精确回溯原文，避免标签命中遗漏高亮（DR-06）。

```ts
// [设计示意] apps/web-merchant/src/pages/compliance/highlight-segments.ts
import type { ComplianceHit } from '@lingshu/shared';

export interface HighlightSegment {
  readonly key: string;
  readonly text: string;
  readonly hit?: ComplianceHit;
  readonly hitIndex?: number;
}

export function buildHighlightSegments(
  text: string,
  hits: readonly ComplianceHit[],
): HighlightSegment[] {
  if (!text) return [];
  if (hits.length === 0) return [{ key: 'plain-0', text }];

  const indexed = hits
    .map((hit, hitIndex) => ({
      hit,
      hitIndex,
      start: Math.max(0, Math.min(text.length, hit.start)),
      end: Math.max(0, Math.min(text.length, hit.end)),
    }))
    .filter((item) => item.end > item.start)
    .sort((a, b) => {
      if (a.start !== b.start) return a.start - b.start;
      if (a.hit.severity !== b.hit.severity) return a.hit.severity === 'BLOCK' ? -1 : 1;
      return b.end - a.end;
    });

  const segments: HighlightSegment[] = [];
  let cursor = 0;

  for (const item of indexed) {
    if (item.start < cursor) continue; // 跳过被更高优先级区间覆盖的重叠命中
    if (item.start > cursor) {
      segments.push({
        key: `plain-${cursor}`,
        text: text.slice(cursor, item.start),
      });
    }
    segments.push({
      key: `hit-${item.hitIndex}-${item.start}`,
      text: text.slice(item.start, item.end),
      hit: item.hit,
      hitIndex: item.hitIndex,
    });
    cursor = item.end;
  }

  if (cursor < text.length) {
    segments.push({ key: `plain-${cursor}`, text: text.slice(cursor) });
  }
  return segments;
}

/** 按后端 fieldPath（如 'text' / 'title' / 'body' / 'tags[0]'）回溯输入原文（DR-06） */
export function resolveFieldTextByPath(
  input: { readonly text?: string; readonly fields?: Record<string, string | readonly string[]> },
  fieldPath: string,
): string {
  if (fieldPath === 'text') return input.text ?? '';
  const match = /^([a-zA-Z0-9_]+)\[(\d+)\]$/.exec(fieldPath);
  if (match) {
    const arr = input.fields?.[match[1]!];
    return Array.isArray(arr) ? (arr[Number(match[2]!)] ?? '') : '';
  }
  const val = input.fields?.[fieldPath];
  return typeof val === 'string' ? val : '';
}
```
