import { useState } from 'react';
import {
  LEGAL_CONTRACT_TYPE_LABELS,
  LEGAL_COPY,
  LEGAL_LEDGER_MAX_NODES,
  LEGAL_LEDGER_NODE_TYPE_LABELS,
  type FileId,
  type LegalContractType,
  type LegalFileFormat,
  type LegalLedgerNodeInput,
  type LegalLedgerNodeType,
} from '@lingshu/shared';
import {
  Button,
  FileUploader,
  InlineCallout,
  Modal,
  SegmentedControl,
  SelectInput,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
  type UploadedFile,
} from '@lingshu/ui';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { merchantLegalApi } from '../../api/legal-api';
import { useFileUpload } from '../../hooks/use-file-upload';

const LEGAL_CONTRACT_ACCEPT: readonly string[] = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/jpeg',
  'image/png',
  'image/webp',
];
const LEGAL_CONTRACT_MAX_BYTES = 20 * 1024 * 1024;
const LEGAL_CONTRACT_MAX_FILES = 20;

function inferLegalFileFormat(files: readonly UploadedFile[]): LegalFileFormat {
  if (files.length === 0) return 'DOCX';
  const first = files[0]!;
  if (first.mimeType === 'application/pdf' || first.name.toLowerCase().endsWith('.pdf')) return 'PDF';
  if (files.every((f) => Boolean(f.mimeType?.startsWith('image/')))) return 'IMAGE_SET';
  return 'DOCX';
}

export interface LedgerEntryModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

/** 903 合同履约台账录入居中弹窗（支持历史合同文件上传/文本 AI 抽要素核对入账与 0 分极简手工补录，严禁抽屉） */
export function LedgerEntryModal({ open, onClose, onSaved }: LedgerEntryModalProps) {
  const [entryMode, setEntryMode] = useState<'MANUAL' | 'UPLOAD_AI'>('MANUAL');
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
  const [rawText, setRawText] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const contractUpload = useFileUpload({ bizDomain: 'legal', bizScene: 'contract_doc' });

  const [title, setTitle] = useState('');
  const [contractType, setContractType] = useState<LegalContractType>('LEASE');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [amountText, setAmountText] = useState('');
  const [effectiveDate, setEffectiveDate] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [autoRenew, setAutoRenew] = useState(false);
  const [autoRenewNoticeDays, setAutoRenewNoticeDays] = useState('30');
  const [notes, setNotes] = useState('');
  const [nodes, setNodes] = useState<LegalLedgerNodeInput[]>([]);

  const handleExtract = async () => {
    if (uploadedFiles.length === 0 && !rawText.trim()) {
      toast.error('请先上传历史合同原件（PDF/Word/拍照图片）或粘贴合同正文');
      return;
    }
    setExtracting(true);
    try {
      const res = await merchantLegalApi.extractLedgerFromFiles({
        fileFormat: inferLegalFileFormat(uploadedFiles),
        sourceFileIds: uploadedFiles.map((f) => f.fileId as FileId),
        rawText: rawText.trim() || undefined,
      });
      setTitle(res.title);
      setContractType(res.contractType);
      setCounterpartyName(res.counterpartyName);
      setAmountText(res.amountText ?? '');
      setEffectiveDate(res.effectiveDate ?? '');
      setExpiryDate(res.expiryDate ?? '');
      setAutoRenew(res.autoRenew);
      setAutoRenewNoticeDays(res.autoRenewNoticeDays ? String(res.autoRenewNoticeDays) : '30');
      setNodes([...res.suggestedNodes]);
      toast.success(
        res.degraded
          ? '已通过规则提取基础要素，请核对下方字段后保存'
          : `要素提取完成（消耗 ${res.chargedPoints} 积分），请核对后保存`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '自动提取失败，您可继续手工录入');
    } finally {
      setExtracting(false);
    }
  };

  const handleAddNode = () => {
    if (nodes.length >= LEGAL_LEDGER_MAX_NODES) {
      toast.error(`单份合同最多配置 ${LEGAL_LEDGER_MAX_NODES} 个履约节点`);
      return;
    }
    setNodes([
      ...nodes,
      {
        nodeType: 'PAYMENT_DUE',
        label: `收付款节点 ${nodes.length + 1}`,
        dueDate: expiryDate || new Date().toISOString().slice(0, 10),
      },
    ]);
  };

  const handleSubmit = async () => {
    if (!title.trim() || !counterpartyName.trim()) {
      toast.error('请填写合同名称和签约相对方名称');
      return;
    }
    setSaving(true);
    try {
      await merchantLegalApi.createLedger({
        sourceType: entryMode === 'UPLOAD_AI' ? 'UPLOAD_AI' : 'MANUAL',
        title: title.trim(),
        contractType,
        counterpartyName: counterpartyName.trim(),
        amountText: amountText.trim() || null,
        effectiveDate: effectiveDate || null,
        expiryDate: expiryDate || null,
        autoRenew,
        autoRenewNoticeDays: autoRenew ? Number(autoRenewNoticeDays) || 30 : null,
        sourceFileIds: uploadedFiles.map((f) => f.fileId as FileId),
        notes: notes.trim() || null,
        nodes,
      });
      toast.success('已录入合同履约台账，系统将在到期前 30/15/7 天主动提醒');
      setUploadedFiles([]);
      setRawText('');
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存台账失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="录入合同履约台账"
      size="lg"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void handleSubmit()}>
            保存并开启主动预警
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <SegmentedControl
          aria-label="选择录入方式"
          value={entryMode}
          onValueChange={(v) => setEntryMode(v as 'MANUAL' | 'UPLOAD_AI')}
          options={[
            { value: 'MANUAL', label: '极简手工补录（0 积分）' },
            { value: 'UPLOAD_AI', label: '历史合同 AI 抽要素' },
          ]}
        />

        {entryMode === 'UPLOAD_AI' && (
          <div className="space-y-3">
            <InlineCallout tone="info">
              <Text size="label">{LEGAL_COPY.LEDGER_EXTRACT_HINT}</Text>
            </InlineCallout>
            <FileUploader
              label="上传历史已签合同原件（支持 PDF / Word .docx / 拍照图片，最多 20 个，单文件 ≤ 20 MB）"
              accept={LEGAL_CONTRACT_ACCEPT}
              maxSizeBytes={LEGAL_CONTRACT_MAX_BYTES}
              maxCount={LEGAL_CONTRACT_MAX_FILES}
              value={uploadedFiles}
              onUpload={async (file, attempt, onProgress, signal) => {
                const uploaded = await contractUpload(file, attempt, onProgress, signal);
                setUploadedFiles((curr) => [...curr, uploaded]);
                return uploaded;
              }}
              onRemove={(fileId) =>
                setUploadedFiles((curr) => curr.filter((item) => item.fileId !== fileId))
              }
            />
            <Textarea
              name="ledgerExtractRawText"
              rows={3}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              aria-label="历史合同正文（可选粘贴补充）"
              placeholder="也可直接粘贴已签历史合同正文，AI 将自动识别双方、金额、到期日与自动续约节点回填到下方供核对…"
            />
            <div className="flex justify-end">
              <Button variant="primary" size="sm" loading={extracting} onClick={() => void handleExtract()}>
                <Sparkles size={14} aria-hidden="true" />
                AI 识别并预填要素
              </Button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="space-y-1">
            <Text size="label" weight="medium">合同名称 *</Text>
            <TextInput
              controlSize="md"
              name="ledgerTitle"
              aria-label="合同名称"
              autoComplete="off"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="如：静安旗舰店商铺租赁合同…"
            />
          </div>
          <div className="space-y-1">
            <Text size="label" weight="medium">签约相对方名称 *</Text>
            <TextInput
              controlSize="md"
              name="ledgerCounterparty"
              aria-label="签约相对方名称"
              autoComplete="off"
              value={counterpartyName}
              onChange={(e) => setCounterpartyName(e.target.value)}
              placeholder="如：上海XX商业管理有限公司…"
            />
          </div>
          <div className="space-y-1">
            <Text size="label" weight="medium">合同类型</Text>
            <SelectInput
              aria-label="合同类型"
              value={contractType}
              onValueChange={(v) => setContractType(v as LegalContractType)}
              options={Object.entries(LEGAL_CONTRACT_TYPE_LABELS).map(([value, label]) => ({
                value,
                label,
              }))}
            />
          </div>
          <div className="space-y-1">
            <Text size="label" weight="medium">合同金额说明</Text>
            <TextInput
              controlSize="md"
              name="ledgerAmountText"
              aria-label="合同金额说明"
              autoComplete="off"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              placeholder="如：月租 28,000 元 / 总价 18 万元…"
            />
          </div>
          <div className="space-y-1">
            <Text size="label" weight="medium">生效日期</Text>
            <TextInput
              controlSize="md"
              name="ledgerEffectiveDate"
              aria-label="生效日期"
              type="date"
              value={effectiveDate}
              onChange={(e) => setEffectiveDate(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Text size="label" weight="medium">到期日期（留空标记为待补充）</Text>
            <TextInput
              controlSize="md"
              name="ledgerExpiryDate"
              aria-label="到期日期"
              type="date"
              value={expiryDate}
              onChange={(e) => setExpiryDate(e.target.value)}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <Switch checked={autoRenew} onCheckedChange={setAutoRenew} aria-label="包含自动续约条款" />
            <Text size="label">包含自动续约条款</Text>
          </div>
          {autoRenew && (
            <div className="flex items-center gap-2">
              <Text size="label" tone="muted">提前解约通知天数</Text>
              <TextInput
                controlSize="md"
                name="autoRenewNoticeDays"
                aria-label="提前解约通知天数"
                autoComplete="off"
                type="number"
                value={autoRenewNoticeDays}
                onChange={(e) => setAutoRenewNoticeDays(e.target.value)}
                className="w-24"
              />
            </div>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Text size="label" weight="semibold">自定义履约关键节点（{nodes.length} / {LEGAL_LEDGER_MAX_NODES}）</Text>
            <Button variant="secondary" size="sm" onClick={handleAddNode}>
              <Plus size={14} aria-hidden="true" />
              添加收付款/质保节点
            </Button>
          </div>
          {nodes.map((node, idx) => (
            <div key={idx} className="grid grid-cols-1 gap-2 md:grid-cols-12">
              <div className="md:col-span-4">
                <SelectInput
                  aria-label="节点类型"
                  value={node.nodeType}
                  onValueChange={(v) => {
                    const next = [...nodes];
                    next[idx] = { ...node, nodeType: v as LegalLedgerNodeType };
                    setNodes(next);
                  }}
                  options={Object.entries(LEGAL_LEDGER_NODE_TYPE_LABELS).map(([value, label]) => ({
                    value,
                    label,
                  }))}
                />
              </div>
              <div className="md:col-span-4">
                <TextInput
                  controlSize="md"
                  aria-label="节点名称"
                  autoComplete="off"
                  value={node.label}
                  onChange={(e) => {
                    const next = [...nodes];
                    next[idx] = { ...node, label: e.target.value };
                    setNodes(next);
                  }}
                  placeholder="节点名称…"
                />
              </div>
              <div className="md:col-span-3">
                <TextInput
                  controlSize="md"
                  aria-label="节点截止日期"
                  type="date"
                  value={node.dueDate}
                  onChange={(e) => {
                    const next = [...nodes];
                    next[idx] = { ...node, dueDate: e.target.value };
                    setNodes(next);
                  }}
                />
              </div>
              <div className="flex items-center justify-end md:col-span-1">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="移除该节点"
                  onClick={() => setNodes(nodes.filter((_, i) => i !== idx))}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </Button>
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-1">
          <Text size="label" weight="medium">备注说明</Text>
          <Textarea
            name="ledgerNotes"
            aria-label="备注说明"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="补充关键履约注意事项（可选）…"
          />
        </div>
      </div>
    </Modal>
  );
}
