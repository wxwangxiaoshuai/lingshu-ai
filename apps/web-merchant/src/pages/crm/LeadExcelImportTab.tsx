import { useState } from 'react';
import type {
  LeadImportPreviewResponseDto,
  LeadImportPreviewRowDto,
  StoreId,
} from '@lingshu/shared';
import {
  Button,
  DataTable,
  InlineCallout,
  LocalFilePicker,
  StatusBadge,
  Text,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { Download } from 'lucide-react';
import { merchantLeadApi, type ImportLeadsCsvResponseDto } from './lead-api';
import { readFileAsBase64 } from './lead-ui-helpers';

const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPT_LIST = [
  '.xlsx',
  '.csv',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
] as const;

export interface LeadExcelImportTabProps {
  readonly defaultStoreId?: StoreId;
  readonly onImported: () => void;
  readonly onClose: () => void;
}

export function LeadExcelImportTab({
  defaultStoreId,
  onImported,
  onClose,
}: LeadExcelImportTabProps) {
  const [downloading, setDownloading] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [pickerError, setPickerError] = useState<string | undefined>(undefined);
  const [preview, setPreview] = useState<LeadImportPreviewResponseDto | null>(null);
  const [result, setResult] = useState<ImportLeadsCsvResponseDto | null>(null);

  async function handleDownloadTemplate() {
    setDownloading(true);
    try {
      const blob = await merchantLeadApi.downloadImportTemplate();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '畅营家线索导入模板.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      toast.success('已开始下载中文 Excel 模板');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '下载模板失败');
    } finally {
      setDownloading(false);
    }
  }

  async function handleSelectFile(file: File) {
    setPickerError(undefined);
    setResult(null);
    setPreview(null);
    setSelectedFileName(file.name);
    if (file.name.toLowerCase().endsWith('.xls')) {
      setPickerError('暂不支持旧版 .xls 格式，请用 Excel 或 WPS 另存为 .xlsx 后重新上传');
      return;
    }
    setParsing(true);
    try {
      const fileBase64 = await readFileAsBase64(file);
      const res = await merchantLeadApi.previewImportFile({
        fileName: file.name,
        fileBase64,
      });
      setPreview(res);
    } catch (err) {
      setPickerError(err instanceof Error ? err.message : '解析表格文件失败');
    } finally {
      setParsing(false);
    }
  }

  function handleClear() {
    setSelectedFileName(null);
    setPickerError(undefined);
    setPreview(null);
    setResult(null);
  }

  async function handleConfirmImport() {
    if (!preview || preview.validRows.length === 0) return;
    setConfirming(true);
    try {
      const res = await merchantLeadApi.confirmImportRows({
        storeId: defaultStoreId,
        rows: [...preview.validRows],
        idempotencyPrefix: `xlsx_${Date.now()}`,
      });
      setResult(res);
      toast.success(`导入完成：新建 ${res.createdCount} 条，合并 ${res.mergedCount} 条`);
      onImported();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量导入失败');
    } finally {
      setConfirming(false);
    }
  }

  const columns: DataTableColumn<LeadImportPreviewRowDto>[] = [
    { key: 'rowNumber', header: '行号', numeric: true, cell: (r) => <Text size="label" mono>{r.rowNumber}</Text> },
    { key: 'customerName', header: '客户称呼', cell: (r) => <Text size="label" weight="medium">{r.customerName}</Text> },
    {
      key: 'contact',
      header: '手机号 / 联系方式',
      cell: (r) => <Text size="label" mono>{r.phone ?? r.contactNote ?? '—'}</Text>,
    },
    { key: 'channel', header: '来源渠道', cell: (r) => <Text size="label">{r.sourceChannelLabel}</Text> },
    { key: 'intent', header: '意向', cell: (r) => <Text size="label">{r.intentLevel} 级</Text> },
    {
      key: 'status',
      header: '校验结果',
      cell: (r) =>
        r.error ? (
          <StatusBadge tone="red">{r.error}</StatusBadge>
        ) : r.warning ? (
          <StatusBadge tone="orange">{r.warning}</StatusBadge>
        ) : (
          <StatusBadge tone="green">可导入</StatusBadge>
        ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="label" tone="muted">
          支持 .xlsx / .csv 文件，单次最多 500 条、5MB 以内；渠道可直接填写中文名称（如「AI 品牌名片页」「手动录入」）。
        </Text>
        <Button size="sm" variant="secondary" loading={downloading} onClick={() => void handleDownloadTemplate()}>
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          下载中文 Excel 模板
        </Button>
      </div>

      <LocalFilePicker
        variant="dropzone"
        accept={ACCEPT_LIST}
        maxSizeBytes={MAX_BYTES}
        disabled={parsing || confirming}
        label={parsing ? '正在解析并校验表格…' : '拖拽 Excel (.xlsx) 或 CSV 文件到此处，或点击选择'}
        hint="批量导入默认不自动唤醒数字员工，避免并发提醒刷屏"
        selectedFileName={selectedFileName}
        error={pickerError}
        onSelect={(file) => void handleSelectFile(file)}
        onClear={handleClear}
        onReject={(reason) => setPickerError(reason)}
      />

      {preview ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="body">
              共解析 <Text as="span" mono weight="semibold">{preview.totalRows}</Text> 行：
              有效 <Text as="span" mono weight="semibold">{preview.validCount}</Text> 行，
              有误 <Text as="span" mono weight="semibold">{preview.invalidCount}</Text> 行
              {preview.invalidCount > 0 ? '（确认导入时将自动跳过有误行）' : ''}
            </Text>
            <Button size="sm" variant="text" onClick={handleClear}>
              重新上传
            </Button>
          </div>
          <DataTable
            label="线索导入预检预览"
            columns={columns}
            rows={preview.previewRows}
            getRowKey={(r) => String(r.rowNumber)}
            getRowTone={(r) => (r.error ? 'danger' : r.warning ? 'warning' : undefined)}
          />
          {preview.totalRows > preview.previewRows.length ? (
            <Text size="label" tone="muted" as="div">
              仅展示前 {preview.previewRows.length} 行预览，确认后将导入全部 {preview.validCount} 条有效线索。
            </Text>
          ) : null}
        </div>
      ) : null}

      {result ? (
        <InlineCallout tone={result.failedRows.length > 0 ? 'warn' : 'info'}>
          <div className="space-y-1">
            <Text size="label" weight="medium" as="div">
              导入结果：新建 {result.createdCount} 条，自动合并同身份老客 {result.mergedCount} 条
              {result.failedRows.length > 0 ? `，失败 ${result.failedRows.length} 条` : ''}。
            </Text>
            {result.failedRows.slice(0, 5).map((r) => (
              <Text key={r.rowNumber} size="label" as="div">
                第 {r.rowNumber} 行：{r.reason}
              </Text>
            ))}
          </div>
        </InlineCallout>
      ) : null}

      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onClose}>
          关闭
        </Button>
        {preview && !result ? (
          <Button
            variant="primary"
            loading={confirming}
            disabled={preview.validCount === 0}
            onClick={() => void handleConfirmImport()}
          >
            确认导入 {preview.validCount} 条有效线索
          </Button>
        ) : null}
      </div>
    </div>
  );
}
