import {
  COMPLIANCE_LIMITS,
  PlatformWordEntryInputSchema,
} from '@lingshu/shared';

export type PlatformWordEntryInput = ReturnType<typeof PlatformWordEntryInputSchema.parse>;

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
  return aliases[raw] ?? aliases[raw.toUpperCase()] ?? raw;
}

function parseBooleanCell(raw: string | undefined): { value?: boolean; error?: string } {
  if (!raw) return { value: undefined };
  const lower = raw.toLowerCase();
  if (lower === 'true' || lower === '1' || raw === '是') return { value: true };
  if (lower === 'false' || lower === '0' || raw === '否') return { value: false };
  return {
    error: `allowTenantWhitelist: 无法识别的布尔值「${raw}」（支持 true/false/1/0/是/否）`,
  };
}

/** RFC4180 单行 CSV 切分（支持双引号包裹、"" 转义与未闭合引号检测，DR-03） */
export function splitCsvLine(line: string): {
  readonly cols: string[];
  readonly unclosedQuote: boolean;
} {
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
      rows.push({
        rowNumber: i + 1,
        rawLine: line,
        errors: ['存在未闭合的双引号，请检查 CSV 格式'],
      });
      continue;
    }
    if (rows.length === 0 && HEADER_KEYWORDS.has((cols[0] ?? '').toLowerCase())) {
      continue;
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
        ? cols[7]
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
    };
    const parsed = PlatformWordEntryInputSchema.safeParse(candidate);
    if (parsed.success && !boolCell.error) {
      rows.push({ rowNumber: i + 1, rawLine: line, entry: parsed.data, errors: [] });
      validEntries.push(parsed.data);
    } else {
      const errors = [
        ...(boolCell.error ? [boolCell.error] : []),
        ...(parsed.success
          ? []
          : parsed.error.issues.map((iss) => `${iss.path.join('.') || '行'}: ${iss.message}`)),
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

/** 生成带 UTF-8 BOM 的标准平台词条导入 CSV 模板 */
export function buildWordImportCsvTemplate(): string {
  const header =
    'word,severity,matchMode,category,suggestedReplacement,legalBasis,allowTenantWhitelist,safePhrases';
  const sample1 = '全网第一,BLOCK,CONTAINS,绝对化用语,备受好评,中华人民共和国广告法第九条,false,';
  const sample2 =
    '美白淡斑,BLOCK,CONTAINS,特殊化妆品功效,提亮肤色,化妆品监督管理条例,true,非美白淡斑用途;基础保湿';
  return `\uFEFF${header}\n${sample1}\n${sample2}\n`;
}
