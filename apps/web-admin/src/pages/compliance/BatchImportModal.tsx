import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import {
  COMPLIANCE_LIMITS,
  COMPLIANCE_MATCH_MODE_LABELS,
  COMPLIANCE_SEVERITY_LABELS,
  type ComplianceDictId,
} from '@lingshu/shared';
import {
  Button,
  Checkbox,
  DataTable,
  FormField,
  InlineCallout,
  LocalFilePicker,
  MetricCapsule,
  Modal,
  SegmentedControl,
  StatusBadge,
  Text,
  Textarea,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import {
  adminComplianceApi,
  type BatchImportSummaryDto,
} from '../../api/compliance-api';
import {
  buildWordImportCsvTemplate,
  parseWordImportContent,
  type ParsedWordImportRow,
} from './csv-word-parser';

type ImportMode = 'csv' | 'text';

export interface BatchImportModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly dictId: ComplianceDictId | null;
  readonly dictName: string;
  readonly onImported: () => Promise<void>;
}

const PREVIEW_COLUMNS: readonly DataTableColumn<ParsedWordImportRow>[] = [
  {
    key: 'rowNumber',
    header: '行号',
    numeric: true,
    cell: (r) => (
      <Text size="label" mono>
        {String(r.rowNumber)}
      </Text>
    ),
  },
  {
    key: 'word',
    header: '敏感词',
    cell: (r) => <Text size="body">{r.entry?.word ?? r.rawLine.slice(0, 24)}</Text>,
  },
  {
    key: 'meta',
    header: '级别 / 模式',
    cell: (r) =>
      r.entry ? (
        <Text size="label" tone="muted">
          {COMPLIANCE_SEVERITY_LABELS[r.entry.severity]} ·{' '}
          {COMPLIANCE_MATCH_MODE_LABELS[r.entry.matchMode]}
        </Text>
      ) : (
        <Text size="label" tone="muted">
          —
        </Text>
      ),
  },
  {
    key: 'status',
    header: '校验结果',
    cell: (r) =>
      r.errors.length === 0 ? (
        <StatusBadge tone="green">有效</StatusBadge>
      ) : (
        <Text size="label" tone="danger">
          {r.errors.join('；')}
        </Text>
      ),
  },
];

export function BatchImportModal({
  open,
  onOpenChange,
  dictId,
  dictName,
  onImported,
}: BatchImportModalProps) {
  const [mode, setMode] = useState<ImportMode>('csv');
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | undefined>();
  const [ignoreErrors, setIgnoreErrors] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [summary, setSummary] = useState<BatchImportSummaryDto | null>(null);

  const parsed = useMemo(() => parseWordImportContent(rawText), [rawText]);

  const resetAll = () => {
    setRawText('');
    setFileName(null);
    setFileError(undefined);
    setIgnoreErrors(false);
    setSummary(null);
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) resetAll();
    onOpenChange(nextOpen);
  };

  const handleSelectFile = (file: File) => {
    setFileError(undefined);
    setFileName(file.name);
    void file.text().then(
      (content) => setRawText(content),
      () => setFileError('读取本地文件失败，请确认文件为 UTF-8 编码'),
    );
  };

  const handleDownloadTemplate = () => {
    const blob = new Blob([buildWordImportCsvTemplate()], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'platform-compliance-words-template.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const canSubmit =
    Boolean(dictId) &&
    parsed.validEntries.length > 0 &&
    !parsed.exceedsLimit &&
    (parsed.errorCount === 0 || ignoreErrors);

  const handleImport = async () => {
    if (!dictId || !canSubmit) return;
    setSubmitting(true);
    try {
      const res = await adminComplianceApi.batchImportEntries(dictId, parsed.validEntries);
      setSummary(res);
      toast.success(`导入完成：新增 ${res.created} 条，更新 ${res.updated} 条`);
      await onImported();
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={handleClose}
      size="lg"
      title={`批量导入词条 · ${dictName}`}
      description={`支持 CSV 文件上传或多行文本粘贴，单次最多导入 ${COMPLIANCE_LIMITS.BATCH_IMPORT_MAX} 条。`}
      footer={
        summary ? (
          <div className="flex justify-end">
            <Button variant="primary" onClick={() => handleClose(false)}>
              完成
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" onClick={() => handleClose(false)} disabled={submitting}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!canSubmit}
              loading={submitting}
              onClick={() => void handleImport()}
            >
              确认导入（{parsed.validEntries.length} 条）
            </Button>
          </div>
        )
      }
    >
      {summary ? (
        <div className="grid grid-cols-3 gap-3">
          <MetricCapsule label="新增词条" value={String(summary.created)} highlight />
          <MetricCapsule label="更新词条" value={String(summary.updated)} />
          <MetricCapsule label="跳过重复/无效" value={String(summary.skipped)} />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              aria-label="批量导入方式"
              value={mode}
              onValueChange={(next) => {
                setMode(next);
                setRawText('');
                setFileName(null);
                setFileError(undefined);
              }}
              options={[
                { value: 'csv', label: 'CSV 文件上传' },
                { value: 'text', label: '多行文本粘贴' },
              ]}
            />
            <Button variant="text" size="sm" onClick={handleDownloadTemplate}>
              <Download className="h-4 w-4" aria-hidden="true" />
              下载 CSV 模板
            </Button>
          </div>

          {mode === 'csv' ? (
            <LocalFilePicker
              accept={['.csv', 'text/csv']}
              maxSizeBytes={2 * 1024 * 1024}
              label="点击选择或拖拽 UTF-8 CSV 文件"
              hint="列序：敏感词,级别,匹配模式,分类,建议替换词,法规依据,允许白名单,安全短语(分号分隔)"
              selectedFileName={fileName}
              error={fileError}
              onSelect={handleSelectFile}
              onReject={(reason) => setFileError(reason)}
              onClear={() => {
                setFileName(null);
                setRawText('');
                setFileError(undefined);
              }}
            />
          ) : (
            <FormField
              label="粘贴词条内容"
              description="每行一条：可仅填敏感词，或用英文逗号分隔 6–8 列（支持中文级别与匹配模式）"
            >
              {(c) => (
                <Textarea
                  {...c}
                  rows={6}
                  placeholder={'全网第一,强制拦截,包含匹配,绝对化用语,口碑领先,广告法第九条\n史无前例'}
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                />
              )}
            </FormField>
          )}

          {parsed.exceedsLimit ? (
            <InlineCallout tone="error">
              超出单次导入上限：当前共解析 {parsed.rows.length} 行，超过单次最大{' '}
              {COMPLIANCE_LIMITS.BATCH_IMPORT_MAX} 条限制，请分批导入。
            </InlineCallout>
          ) : null}

          {parsed.rows.length > 0 ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="label" tone="muted">
                  预览汇总：有效 <Text mono>{parsed.validEntries.length}</Text> 条 · 异常{' '}
                  <Text mono tone={parsed.errorCount > 0 ? 'danger' : 'default'}>
                    {parsed.errorCount}
                  </Text>{' '}
                  条（最多展示前 50 行预览）
                </Text>
                {parsed.errorCount > 0 ? (
                  <Checkbox
                    checked={ignoreErrors}
                    onCheckedChange={(v) => setIgnoreErrors(v === true)}
                    label="仅导入有效行（忽略异常行）"
                  />
                ) : null}
              </div>

              <div className="max-h-64 overflow-auto">
                <DataTable
                  label="批量导入校验预览表"
                  columns={PREVIEW_COLUMNS}
                  rows={parsed.rows.slice(0, 50)}
                  getRowKey={(r) => String(r.rowNumber)}
                />
              </div>
            </div>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
