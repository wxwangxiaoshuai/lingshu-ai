import type { KbChunkAssetId, KbDocumentId, KbId, TenantId } from './ids.js';
import type {
  KbAssetMediaType,
  KbChunkType,
  KbDocumentStatus,
  KbImageParseMode,
  KbQaItemInput,
  KbReindexBillingOwner,
  KbReindexStatus,
  KbScope,
  KbSourceType,
  KbStatus,
} from './kb.js';

/** 浏览器端安全复用的知识库关键常量（避免前端打包引入 node:crypto） */
export const KB_BROWSER_CONSTANTS = {
  PLATFORM_TENANT_ID: 'tn_platform' as TenantId,
  MAX_DOCUMENT_BYTES: 50 * 1024 * 1024,
  MAX_IMAGE_BYTES: 20 * 1024 * 1024,
  MAX_QA_BATCH_SIZE: 500,
  FILE_SCENES: {
    DOCUMENT: { bizDomain: 'kb', bizScene: 'document' },
    IMAGE: { bizDomain: 'kb', bizScene: 'image' },
  },
} as const;

/** 知识库作用域中文标签 */
export const KB_SCOPE_LABELS: Readonly<Record<KbScope, string>> = {
  TENANT_GLOBAL: '品牌通用',
  STORE_SCOPED: '门店专属',
  PLATFORM_SHARED: '平台官方',
};

/** 商家端知识库状态中文标签 */
export const KB_STATUS_LABELS: Readonly<Record<KbStatus, string>> = {
  ACTIVE: '使用中',
  PUBLISHED: '已发布',
  ARCHIVED: '已归档',
};

/** 管理端平台官方库状态中文标签 */
export const KB_PLATFORM_STATUS_LABELS: Readonly<Record<KbStatus, string>> = {
  ACTIVE: '草稿',
  PUBLISHED: '已发布',
  ARCHIVED: '已归档',
};

/** 文档入库来源类型中文标签 */
export const KB_SOURCE_TYPE_LABELS: Readonly<Record<KbSourceType, string>> = {
  FILE: '文件',
  IMAGE: '图片',
  PLAIN_TEXT: '纯文本',
  QA_SET: '标准 Q&A',
};

/** 文档处理状态机中文标签 */
export const KB_DOCUMENT_STATUS_LABELS: Readonly<Record<KbDocumentStatus, string>> = {
  QUEUED: '排队中',
  PARSING: '解析中',
  MODERATION: '安全审核中',
  EMBEDDING: '索引构建中',
  READY: '已生效',
  REJECTED_UNSAFE: '审核未通过',
  FAILED: '解析失败',
};

/** 文档非终态处理中状态集合（用于 4 秒静默轮询与统计） */
export const KB_DOCUMENT_PROCESSING_STATUSES: readonly KbDocumentStatus[] = [
  'QUEUED',
  'PARSING',
  'MODERATION',
  'EMBEDDING',
] as const;

/** 切片类型中文标签 */
export const KB_CHUNK_TYPE_LABELS: Readonly<Record<KbChunkType, string>> = {
  TEXT: '文本',
  TABLE: '表格',
  IMAGE_DESC: '图注',
  QA: '问答',
};

/** 图片解析模式中文标签 */
export const KB_IMAGE_PARSE_MODE_LABELS: Readonly<Record<KbImageParseMode, string>> = {
  STANDARD_VLM: '标准图文理解（推荐）',
  HIGH_DENSITY_OCR: '高密票据与合同 OCR',
};

/** Re-index 任务状态中文标签 */
export const KB_REINDEX_STATUS_LABELS: Readonly<Record<KbReindexStatus, string>> = {
  QUEUED: '排队中',
  RUNNING: '重建中',
  COMPLETED: '已完成',
  FAILED: '失败',
};

/** Re-index 活跃状态集合（用于 4 秒静默轮询） */
export const KB_REINDEX_ACTIVE_STATUSES: readonly KbReindexStatus[] = [
  'QUEUED',
  'RUNNING',
] as const;

/** Re-index 计费归属中文标签 */
export const KB_REINDEX_BILLING_OWNER_LABELS: Readonly<Record<KbReindexBillingOwner, string>> = {
  PLATFORM: '平台承担（免扣租户积分）',
  TENANT: '租户承担',
};

/** 父切片附带的内嵌多模态资产 DTO（CHG-04） */
export interface KbParentChunkAssetDto {
  readonly id: KbChunkAssetId;
  readonly mediaType: KbAssetMediaType;
  readonly caption: string | null;
  readonly pageNo: number | null;
}

/** 管理端跨租户知识库健康概览 DTO（CHG-02） */
export interface AdminKbTenantsOverviewDto {
  readonly summary: {
    readonly totalKbs: number;
    readonly totalDocs: number;
    readonly processingDocCount: number;
    readonly failedDocCount: number;
  };
  readonly tenants: readonly {
    readonly tenantId: string;
    readonly kbCount: number;
    readonly docCount: number;
    readonly chunkCount: number;
    readonly storageBytes: number;
  }[];
}

/** 管理端跨租户脱敏文档列表项（严禁含正文/切片/下载链接） */
export interface AdminTenantKbDocItem {
  readonly id: KbDocumentId;
  readonly tenantId: TenantId;
  readonly tenantName: string | null;
  readonly kbId: KbId;
  readonly kbName: string | null;
  readonly title: string;
  readonly sourceType: KbSourceType;
  readonly status: KbDocumentStatus;
  readonly fileSizeBytes: number;
  readonly pageCount: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly updatedAt: string;
}

/** Q&A 批量导入模板条目类型（与 KbQaItemInputSchema 输入契约同源） */
export interface KbQaImportTemplateItem {
  readonly question: string;
  readonly similarQuestions: readonly string[];
  readonly answer: string;
  readonly effectiveFrom?: string | null;
  readonly expiresAt?: string | null;
}

/** Q&A 批量导入标准模板示例（SSOT，供双端下载 JSON / CSV 模板） */
export const KB_QA_IMPORT_TEMPLATE_ITEMS: readonly KbQaImportTemplateItem[] = [
  {
    question: '门店的营业时间是几点到几点？',
    similarQuestions: ['你们几点开门', '晚上几点打烊'],
    answer: '门店每日营业时间为 09:30 至 21:30，法定节假日正常营业；如需夜间预约请提前联系值班顾问。',
  },
  {
    question: '夏季会员焕新活动什么时候结束？',
    similarQuestions: ['会员活动截止日期', '夏季优惠还能参加吗'],
    answer: '本次夏季会员焕新活动持续至 2026 年 8 月 31 日，到店出示会员码即可享受满减与赠礼权益。',
    effectiveFrom: '2026-06-01T00:00:00+08:00',
    expiresAt: '2026-08-31T23:59:59+08:00',
  },
] as const;

function escapeCsvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/** 生成 Q&A 批量导入 JSON 模板字符串（UTF-8） */
export function buildKbQaImportJsonTemplate(): string {
  return `${JSON.stringify(KB_QA_IMPORT_TEMPLATE_ITEMS, null, 2)}\n`;
}

/** 生成 Q&A 批量导入 CSV 模板字符串（带 UTF-8 BOM 兼容 Excel，与导出列对齐） */
export function buildKbQaImportCsvTemplate(): string {
  const header = 'question,similar_questions,answer,effective_from,expires_at';
  const rows = KB_QA_IMPORT_TEMPLATE_ITEMS.map((item) =>
    [
      escapeCsvCell(item.question),
      escapeCsvCell(item.similarQuestions.join('|')),
      escapeCsvCell(item.answer),
      escapeCsvCell(item.effectiveFrom ?? ''),
      escapeCsvCell(item.expiresAt ?? ''),
    ].join(','),
  );
  return `\uFEFF${[header, ...rows].join('\n')}\n`;
}

/** RFC 4180 CSV 解析器：将原始文本拆分为二维单元格数组 */
function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((v) => v.trim().length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((v) => v.trim().length > 0)) rows.push(row);
  return rows;
}

export interface KbQaImportParseResult {
  readonly items: KbQaItemInput[];
  readonly errors: string[];
}

const ISO_DATETIME_WITH_OFFSET_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** 校验原始对象数组并返回标准 KbQaItemInput 列表与行级错误提示（纯前端安全实现，与 KbQaItemInputSchema 对齐） */
export function validateKbQaImportRecords(rawRecords: readonly unknown[]): KbQaImportParseResult {
  if (rawRecords.length === 0) {
    return { items: [], errors: ['导入内容为空，请至少提供 1 条标准 Q&A。'] };
  }
  if (rawRecords.length > KB_BROWSER_CONSTANTS.MAX_QA_BATCH_SIZE) {
    return {
      items: [],
      errors: [`单次最多导入 ${KB_BROWSER_CONSTANTS.MAX_QA_BATCH_SIZE} 条，当前共 ${rawRecords.length} 条。`],
    };
  }
  const items: KbQaItemInput[] = [];
  const errors: string[] = [];
  rawRecords.forEach((record, index) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      errors.push(`第 ${index + 1} 条：必须为对象格式`);
      return;
    }
    const obj = record as Record<string, unknown>;
    const rowErrs: string[] = [];
    const question = typeof obj.question === 'string' ? obj.question.trim() : '';
    const answer = typeof obj.answer === 'string' ? obj.answer.trim() : '';
    if (!question) rowErrs.push('标准问不能为空');
    else if (question.length > 500) rowErrs.push('标准问不能超过 500 字');
    if (!answer) rowErrs.push('标准答不能为空');
    else if (answer.length > 10_000) rowErrs.push('标准答不能超过 10000 字');

    const rawSimilar = obj.similarQuestions;
    const similarQuestions: string[] = [];
    if (rawSimilar !== undefined) {
      if (!Array.isArray(rawSimilar)) {
        rowErrs.push('similarQuestions 必须为字符串数组');
      } else if (rawSimilar.length > 20) {
        rowErrs.push('相似问法最多 20 条');
      } else {
        for (const s of rawSimilar) {
          if (typeof s !== 'string' || !s.trim()) rowErrs.push('相似问法不能包含空项');
          else if (s.trim().length > 500) rowErrs.push('单条相似问法不能超过 500 字');
          else similarQuestions.push(s.trim());
        }
      }
    }

    const effectiveFrom = obj.effectiveFrom;
    const expiresAt = obj.expiresAt;
    if (effectiveFrom !== undefined && effectiveFrom !== null) {
      if (typeof effectiveFrom !== 'string' || !ISO_DATETIME_WITH_OFFSET_RE.test(effectiveFrom)) {
        rowErrs.push('effectiveFrom 须为含时区偏移的 ISO 时间（如 2026-06-01T00:00:00+08:00）');
      }
    }
    if (expiresAt !== undefined && expiresAt !== null) {
      if (typeof expiresAt !== 'string' || !ISO_DATETIME_WITH_OFFSET_RE.test(expiresAt)) {
        rowErrs.push('expiresAt 须为含时区偏移的 ISO 时间（如 2026-08-31T23:59:59+08:00）');
      }
    }

    if (rowErrs.length > 0) {
      errors.push(`第 ${index + 1} 条：${rowErrs.join('；')}`);
      return;
    }
    items.push({
      question,
      similarQuestions,
      answer,
      attachmentFileIds: [],
      ...(effectiveFrom !== undefined ? { effectiveFrom: effectiveFrom as string | null } : {}),
      ...(expiresAt !== undefined ? { expiresAt: expiresAt as string | null } : {}),
    });
  });
  return { items, errors };
}

/** 解析 Q&A 批量导入 CSV 文本（兼容下载模板列与系统导出列） */
export function parseKbQaImportCsv(rawText: string): KbQaImportParseResult {
  const rows = parseCsvRows(rawText);
  if (rows.length < 2) {
    return { items: [], errors: ['CSV 内容至少需包含表头行和 1 条数据行。'] };
  }
  const headers = rows[0]!.map((h) => h.trim().toLowerCase());
  const qIdx = headers.indexOf('question');
  const aIdx = headers.indexOf('answer');
  if (qIdx < 0 || aIdx < 0) {
    return { items: [], errors: ['CSV 表头缺少必填列 question 或 answer，请使用标准模板。'] };
  }
  const simIdx = headers.findIndex((h) => h === 'similar_questions' || h === 'similarquestions');
  const fromIdx = headers.findIndex((h) => h === 'effective_from' || h === 'effectivefrom');
  const expIdx = headers.findIndex((h) => h === 'expires_at' || h === 'expiresat');

  const records = rows.slice(1).map((cols) => {
    const simRaw = simIdx >= 0 ? (cols[simIdx] ?? '').trim() : '';
    const similarQuestions = simRaw
      ? simRaw.split('|').map((s) => s.trim()).filter(Boolean)
      : [];
    const effectiveFrom = fromIdx >= 0 ? (cols[fromIdx] ?? '').trim() || undefined : undefined;
    const expiresAt = expIdx >= 0 ? (cols[expIdx] ?? '').trim() || undefined : undefined;
    return {
      question: (cols[qIdx] ?? '').trim(),
      similarQuestions,
      answer: (cols[aIdx] ?? '').trim(),
      ...(effectiveFrom ? { effectiveFrom } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    };
  });
  return validateKbQaImportRecords(records);
}

const KB_EXT_TO_MIME: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

/** 解决 Windows 等浏览器对 .md/.csv/.docx 返回空或非标准 MIME 的兜底规范化 */
export function resolveCanonicalMimeType(file: { readonly name: string; readonly type: string }): string {
  const raw = file.type.trim().toLowerCase();
  if (raw && raw !== 'application/octet-stream' && raw !== 'application/vnd.ms-excel') {
    return raw;
  }
  const dot = file.name.lastIndexOf('.');
  if (dot > 0 && dot < file.name.length - 1) {
    const ext = file.name.slice(dot + 1).toLowerCase();
    if (KB_EXT_TO_MIME[ext]) return KB_EXT_TO_MIME[ext];
  }
  return raw || 'application/octet-stream';
}
