import ExcelJS from 'exceljs';
import {
  AppError,
  getLeadSourceChannelLabel,
  listRegisteredLeadSourceChannels,
  resolveLeadSourceChannelCode,
  type LeadImportConfirmRow,
  type LeadImportPreviewResponseDto,
  type LeadImportPreviewRowDto,
  type LeadIntentLevel,
} from '@lingshu/shared';
import { normalizeLeadPhone } from './lead-identity.domain.js';

export const MAX_LEAD_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_LEAD_IMPORT_ROWS = 500;
const MAX_PREVIEW_DISPLAY_ROWS = 50;
const MAX_READ_COLS = 30;

function fileValidationError(message: string): AppError {
  return AppError.validation({ file: [message] }, message);
}

/** 安全提取 Excel 单元格纯文本，防富文本/超链接/公式对象导致 [object Object] */
function extractCellText(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    if ('result' in rec && rec.result != null) return extractCellText(rec.result);
    if ('text' in rec && typeof rec.text === 'string') return rec.text.trim();
    if ('richText' in rec && Array.isArray(rec.richText)) {
      return rec.richText
        .map((p) => (p && typeof p === 'object' && 'text' in p ? String((p as { text?: unknown }).text ?? '') : ''))
        .join('')
        .trim();
    }
  }
  return '';
}

function normalizeIntentLevel(raw: string): LeadIntentLevel {
  const upper = raw.trim().toUpperCase();
  if (upper.startsWith('A') || upper.includes('高')) return 'A';
  if (upper.startsWith('C') || upper.includes('低')) return 'C';
  return 'B';
}

/** 轻量 CSV 行解析（剥离 UTF-8 BOM，支持双引号包裹逗号） */
function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]!;
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    rows.push(cells);
    if (rows.length > MAX_LEAD_IMPORT_ROWS + 2) {
      throw fileValidationError(`单次最多导入 ${MAX_LEAD_IMPORT_ROWS} 条线索，请拆分文件后分批上传`);
    }
  }
  return rows;
}

interface ColumnMapping {
  readonly customerName: number;
  readonly phone: number;
  readonly intentTag: number;
  readonly intentLevel: number;
  readonly sourceChannel: number;
  readonly contactNote: number;
  readonly hasHeader: boolean;
}

function detectColumnMapping(firstRow: readonly string[]): ColumnMapping {
  const norm = firstRow.map((c) => c.replace(/\s+/g, '').toLowerCase());
  const findIdx = (patterns: readonly string[]): number =>
    norm.findIndex((cell) => patterns.some((p) => cell.includes(p)));

  const customerName = findIdx(['客户称呼', '客户姓名', '姓名', '称呼', 'name']);
  const phone = findIdx(['手机号', '电话', '手机', 'phone', 'mobile']);
  const intentTag = findIdx(['意向标签', '核心意图', '意图', '咨询内容', 'intent']);
  const intentLevel = findIdx(['意向等级', '等级', 'level']);
  const sourceChannel = findIdx(['来源渠道', '获客渠道', '渠道', 'channel']);
  const contactNote = findIdx(['补充联系方式', '联系方式', '微信', '备注', 'note']);

  const hasHeader = customerName >= 0 || phone >= 0 || sourceChannel >= 0 || intentTag >= 0 || contactNote >= 0;
  if (!hasHeader) {
    return { customerName: 0, phone: 1, intentTag: 2, intentLevel: 3, sourceChannel: 4, contactNote: 5, hasHeader: false };
  }
  // 有表头时未命中的列保持 -1，严禁回退固定下标导致串列污染
  return { customerName, phone, intentTag, intentLevel, sourceChannel, contactNote, hasHeader: true };
}

function pickCol(cols: readonly string[], idx: number): string {
  return idx >= 0 ? (cols[idx] ?? '').trim() : '';
}

/** 动态生成中文标准 Excel 导入模板（含示例行与渠道填写说明 Sheet） */
export async function generateLeadImportTemplateXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = '畅营家';
  wb.created = new Date();

  const sheet = wb.addWorksheet('线索导入模板');
  sheet.columns = [
    { header: '客户称呼', key: 'customerName', width: 16 },
    { header: '手机号', key: 'phone', width: 18 },
    { header: '意向标签', key: 'intentTag', width: 22 },
    { header: '意向等级', key: 'intentLevel', width: 14 },
    { header: '来源渠道', key: 'sourceChannel', width: 18 },
    { header: '补充联系方式或备注', key: 'contactNote', width: 28 },
  ];
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.getRow(1).font = { bold: true };
  sheet.addRows([
    {
      customerName: '王女士',
      phone: '13800138000',
      intentTag: '隐形矫正报价',
      intentLevel: 'A',
      sourceChannel: 'AI 品牌名片页',
      contactNote: '希望周末上午到店评估',
    },
    {
      customerName: '陈先生',
      phone: '',
      intentTag: '门店体验卡咨询',
      intentLevel: 'B',
      sourceChannel: '手动录入',
      contactNote: '微信号：chen_2026（无手机号时必填）',
    },
  ]);

  const guide = wb.addWorksheet('填写说明');
  guide.columns = [
    { header: '字段名', key: 'field', width: 20 },
    { header: '填写说明', key: 'desc', width: 56 },
  ];
  guide.getRow(1).font = { bold: true };
  guide.addRows([
    { field: '手机号 / 补充联系方式', desc: '两者至少填写一项，否则该行会被标记为有误并在导入时跳过。' },
    { field: '意向等级', desc: '填写 A（高意向）、B（中意向）或 C（低意向），留空默认为 B。' },
    {
      field: '来源渠道',
      desc: `可直接填写中文名称：${listRegisteredLeadSourceChannels().map((c) => c.label).join('、')}。留空默认「表格导入」。`,
    },
    { field: '单次上限', desc: `单次最多导入 ${MAX_LEAD_IMPORT_ROWS} 条，文件不超过 5MB。` },
  ]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** 解析并校验上传的 .xlsx / .csv 文件（只读无副作用，严守 5MB 与 500 行上限） */
export async function parseLeadImportFile(
  fileName: string,
  buffer: Buffer,
): Promise<LeadImportPreviewResponseDto> {
  if (buffer.byteLength === 0) throw fileValidationError('上传的文件为空，请重新选择');
  if (buffer.byteLength > MAX_LEAD_IMPORT_BYTES) {
    throw fileValidationError('文件大小超过 5MB 上限，请拆分后上传');
  }

  const lowerName = fileName.trim().toLowerCase();
  if (lowerName.endsWith('.xls')) {
    throw fileValidationError('暂不支持旧版 .xls 格式，请用 Excel 或 WPS 另存为 .xlsx 后重新上传');
  }
  const isXlsx = lowerName.endsWith('.xlsx');
  const isCsv = lowerName.endsWith('.csv');
  if (!isXlsx && !isCsv) throw fileValidationError('仅支持 .xlsx 或 .csv 格式的表格文件');

  let matrix: string[][] = [];
  if (isCsv) {
    matrix = parseCsvLines(buffer.toString('utf8'));
  } else {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
    } catch {
      throw fileValidationError('Excel 文件无法解析，请确认文件未加密且格式未损坏');
    }
    const sheet = wb.worksheets[0];
    if (!sheet) throw fileValidationError('Excel 文件中未找到工作表');
    let nonEmptyRows = 0;
    sheet.eachRow({ includeEmpty: false }, (row) => {
      nonEmptyRows += 1;
      if (nonEmptyRows > MAX_LEAD_IMPORT_ROWS + 2) {
        throw fileValidationError(`单次最多导入 ${MAX_LEAD_IMPORT_ROWS} 条线索，请拆分文件后分批上传`);
      }
      const colLimit = Math.min(Math.max(row.cellCount, 10), MAX_READ_COLS);
      const cells: string[] = [];
      for (let col = 1; col <= colLimit; col += 1) {
        cells.push(extractCellText(row.getCell(col).value));
      }
      if (cells.some((c) => c.length > 0)) matrix.push(cells);
    });
  }

  if (matrix.length === 0) throw fileValidationError('未解析到任何有效数据行');
  const mapping = detectColumnMapping(matrix[0]!);
  const startIdx = mapping.hasHeader ? 1 : 0;
  const dataRows = matrix.slice(startIdx);
  if (dataRows.length === 0) throw fileValidationError('表头下方暂无数据行，请填写线索后再上传');
  if (dataRows.length > MAX_LEAD_IMPORT_ROWS) {
    throw fileValidationError(`当前文件共 ${dataRows.length} 行，超出单次 ${MAX_LEAD_IMPORT_ROWS} 条上限，请分批导入`);
  }

  const previewRows: LeadImportPreviewRowDto[] = [];
  const validRows: LeadImportConfirmRow[] = [];
  let invalidCount = 0;

  for (let i = 0; i < dataRows.length; i += 1) {
    const cols = dataRows[i]!;
    const rowNumber = startIdx + i + 1;
    const customerName = pickCol(cols, mapping.customerName) || '未知潜客';
    const rawPhone = pickCol(cols, mapping.phone);
    const intentTag = pickCol(cols, mapping.intentTag) || null;
    const intentLevel = normalizeIntentLevel(pickCol(cols, mapping.intentLevel));
    const rawChannel = pickCol(cols, mapping.sourceChannel);
    const contactNote = pickCol(cols, mapping.contactNote) || null;

    const channelRes = resolveLeadSourceChannelCode(rawChannel);
    const channelLabel = getLeadSourceChannelLabel(channelRes.code);
    const normalizedPhone = rawPhone ? normalizeLeadPhone(rawPhone) : null;

    let error: string | null = null;
    let warning: string | null = null;
    if (rawPhone && !normalizedPhone) error = '手机号格式不正确（需 11 位中国大陆手机号）';
    else if (!normalizedPhone && !contactNote) error = '手机号与补充联系方式至少填写一项';
    if (!error && rawChannel && !channelRes.matched) {
      warning = `未识别渠道「${rawChannel}」，将归为「${channelLabel}」`;
    }

    if (error) {
      invalidCount += 1;
    } else {
      validRows.push({
        rowNumber,
        customerName,
        phone: normalizedPhone ?? undefined,
        contactNote: contactNote ?? undefined,
        intentTag: intentTag ?? undefined,
        intentLevel,
        sourceChannel: channelRes.code,
      });
    }

    if (previewRows.length < MAX_PREVIEW_DISPLAY_ROWS) {
      previewRows.push({
        rowNumber,
        customerName,
        phone: normalizedPhone ?? (rawPhone || null),
        contactNote,
        intentTag,
        intentLevel,
        sourceChannel: channelRes.code,
        sourceChannelLabel: channelLabel,
        valid: !error,
        warning,
        error,
      });
    }
  }

  return { fileName, totalRows: dataRows.length, validCount: validRows.length, invalidCount, previewRows, validRows };
}
