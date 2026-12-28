import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  generateLeadImportTemplateXlsx,
  MAX_LEAD_IMPORT_BYTES,
  parseLeadImportFile,
} from './lead-excel.domain.js';

describe('lead-excel.domain', () => {
  it('生成的中文 Excel 模板可被正常解析且包含 2 条有效示例行', async () => {
    const buf = await generateLeadImportTemplateXlsx();
    expect(buf.byteLength).toBeGreaterThan(1000);

    const preview = await parseLeadImportFile('畅营家线索导入模板.xlsx', buf);
    expect(preview.totalRows).toBe(2);
    expect(preview.validCount).toBe(2);
    expect(preview.invalidCount).toBe(0);
    expect(preview.validRows[0]?.sourceChannel).toBe('GEO_PAGE');
    expect(preview.validRows[0]?.intentLevel).toBe('A');
    expect(preview.validRows[1]?.sourceChannel).toBe('DIRECT_MANUAL');
  });

  it('支持中文渠道别名、公式单元格安全提取，并精准标出缺联系方式/错号行', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Sheet1');
    sheet.addRow(['客户称呼', '手机号', '意向标签', '意向等级', '来源渠道', '备注']);
    sheet.addRow(['林女士', '13800138001', '隐形矫正', 'A级', 'AI搜店名片', '']);
    sheet.addRow(['无联系行', '', '洗牙', 'B', '手工录入', '']);
    sheet.addRow(['错号行', '12345', '种植牙', 'C', '未知神秘渠道', '']);
    sheet.addRow([
      { formula: 'CONCATENATE("张","总")', result: '张总' },
      '13900139002',
      '咨询',
      '',
      '',
      '微信跟进',
    ]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const preview = await parseLeadImportFile('leads.xlsx', buf);
    expect(preview.totalRows).toBe(4);
    expect(preview.validCount).toBe(2);
    expect(preview.invalidCount).toBe(2);
    expect(preview.validRows[0]?.sourceChannel).toBe('GEO_PAGE');
    expect(preview.validRows[1]?.customerName).toBe('张总');
    expect(preview.previewRows[1]?.error).toContain('至少填写一项');
    expect(preview.previewRows[2]?.error).toContain('手机号格式不正确');
  });

  it('支持带 UTF-8 BOM 的 CSV 解析', async () => {
    const csv = '\uFEFF客户称呼,手机号,意向标签,意向等级,来源渠道,备注\n赵女士,13600136000,皮肤管理,A,手动录入,周末到店';
    const preview = await parseLeadImportFile('leads.csv', Buffer.from(csv, 'utf8'));
    expect(preview.totalRows).toBe(1);
    expect(preview.validCount).toBe(1);
    expect(preview.validRows[0]?.customerName).toBe('赵女士');
    expect(preview.validRows[0]?.sourceChannel).toBe('DIRECT_MANUAL');
  });

  it('拒绝旧版 .xls、超 5MB、超 500 行及损坏二进制文件', async () => {
    await expect(parseLeadImportFile('old.xls', Buffer.from('abc'))).rejects.toThrow('另存为 .xlsx');
    await expect(
      parseLeadImportFile('huge.xlsx', Buffer.alloc(MAX_LEAD_IMPORT_BYTES + 1)),
    ).rejects.toThrow('超过 5MB');
    await expect(parseLeadImportFile('broken.xlsx', Buffer.from('not-a-zip'))).rejects.toThrow('无法解析');

    const lines = ['客户称呼,手机号'];
    for (let i = 0; i < 505; i += 1) {
      lines.push(`客户${i},1380013${String(i).padStart(4, '0')}`);
    }
    await expect(parseLeadImportFile('too-many.csv', Buffer.from(lines.join('\n')))).rejects.toThrow('500');
  });

  it('缺列有表头不串列，且支持超过 10 列的宽表解析', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Sheet1');
    sheet.addRow(['来源渠道', '手机号', '备注']);
    sheet.addRow(['AI搜店名片', '13800138099', '周末咨询']);
    const buf1 = Buffer.from(await wb.xlsx.writeBuffer());
    const p1 = await parseLeadImportFile('partial.xlsx', buf1);
    expect(p1.validCount).toBe(1);
    expect(p1.validRows[0]?.customerName).toBe('未知潜客');
    expect(p1.validRows[0]?.intentTag).toBeUndefined();
    expect(p1.validRows[0]?.sourceChannel).toBe('GEO_PAGE');
    expect(p1.validRows[0]?.contactNote).toBe('周末咨询');

    const wb2 = new ExcelJS.Workbook();
    const sheet2 = wb2.addWorksheet('Wide');
    sheet2.addRow(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', '客户称呼', '手机号']);
    sheet2.addRow(['x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', '宽表客户', '13900139088']);
    const buf2 = Buffer.from(await wb2.xlsx.writeBuffer());
    const p2 = await parseLeadImportFile('wide.xlsx', buf2);
    expect(p2.validCount).toBe(1);
    expect(p2.validRows[0]?.customerName).toBe('宽表客户');
    expect(p2.validRows[0]?.phone).toBe('13900139088');
  });
});
