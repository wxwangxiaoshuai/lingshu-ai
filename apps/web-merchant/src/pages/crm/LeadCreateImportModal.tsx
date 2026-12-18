import { useState } from 'react';
import {
  BUILTIN_LEAD_SOURCE_CHANNELS,
  LEAD_INTENT_LEVEL_LABELS,
  LEAD_INTENT_LEVELS,
  type LeadIntentLevel,
  type StoreId,
} from '@lingshu/shared';
import {
  Button,
  FormField,
  InlineCallout,
  Modal,
  SelectInput,
  Switch,
  Text,
  Textarea,
  TextInput,
  UnderlineTabs,
  toast,
} from '@lingshu/ui';
import { merchantLeadApi, type ImportLeadsCsvResponseDto } from './lead-api';

interface LeadCreateImportModalProps {
  readonly open: boolean;
  readonly defaultStoreId?: StoreId;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}

export function LeadCreateImportModal({
  open,
  defaultStoreId,
  onClose,
  onCreated,
}: LeadCreateImportModalProps) {
  const [tab, setTab] = useState<'single' | 'csv'>('single');
  const [submitting, setSubmitting] = useState(false);

  // 单条录入状态
  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [contactNote, setContactNote] = useState('');
  const [sourceChannel, setSourceChannel] = useState('DIRECT_MANUAL');
  const [intentLevel, setIntentLevel] = useState<LeadIntentLevel>('B');
  const [intentTag, setIntentTag] = useState('');
  const [promisedOffer, setPromisedOffer] = useState('');
  const [autoHandoff, setAutoHandoff] = useState(true);

  // CSV 批量导入状态
  const [csvContent, setCsvContent] = useState('');
  const [csvResult, setCsvResult] = useState<ImportLeadsCsvResponseDto | null>(null);

  async function handleSingleSubmit() {
    setSubmitting(true);
    try {
      const res = await merchantLeadApi.createLead({
        storeId: defaultStoreId,
        customerName: customerName.trim() || undefined,
        phone: phone.trim() || undefined,
        contactNote: contactNote.trim() || undefined,
        sourceChannel,
        intentLevel,
        intentTag: intentTag.trim() || undefined,
        promisedOffer: promisedOffer.trim() || undefined,
        autoHandoff,
      });
      toast.success(res.isMerged ? '已自动合拢至既有同身份线索' : '线索已录入');
      setCustomerName('');
      setPhone('');
      setContactNote('');
      setIntentTag('');
      setPromisedOffer('');
      onCreated();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '录入线索失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCsvSubmit() {
    if (!csvContent.trim()) {
      toast.error('请粘贴 CSV 文本内容');
      return;
    }
    setSubmitting(true);
    try {
      const res = await merchantLeadApi.importCsv({
        storeId: defaultStoreId,
        csvContent,
      });
      setCsvResult(res);
      toast.success(`导入完成：新建 ${res.createdCount} 条，合拢 ${res.mergedCount} 条`);
      onCreated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'CSV 批量导入失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="录入线索"
      size="md"
    >
      <div className="space-y-4">
        <UnderlineTabs
          ariaLabel="录入线索方式"
          value={tab}
          onChange={(v) => setTab(v as 'single' | 'csv')}
          items={[
            { value: 'single', label: '单条录入' },
            { value: 'csv', label: 'CSV 批量导入（上限 500 行）' },
          ]}
        />

        {tab === 'single' ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="客户称呼">
                {(ctrl) => (
                  <TextInput
                    {...ctrl}
                    name="customerName"
                    autoComplete="off"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="如 王女士…"
                  />
                )}
              </FormField>
              <FormField label="手机号（选填，至少留 1 项联系方式）">
                {(ctrl) => (
                  <TextInput
                    {...ctrl}
                    name="phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="off"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="11 位手机号…"
                  />
                )}
              </FormField>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="来源渠道">
                {(ctrl) => (
                  <SelectInput
                    id={ctrl.id}
                    value={sourceChannel}
                    onValueChange={setSourceChannel}
                    options={Object.entries(BUILTIN_LEAD_SOURCE_CHANNELS).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                  />
                )}
              </FormField>
              <FormField label="意向等级">
                {(ctrl) => (
                  <SelectInput
                    id={ctrl.id}
                    value={intentLevel}
                    onValueChange={(v) => setIntentLevel(v as LeadIntentLevel)}
                    options={LEAD_INTENT_LEVELS.map((lv) => ({
                      value: lv,
                      label: LEAD_INTENT_LEVEL_LABELS[lv],
                    }))}
                  />
                )}
              </FormField>
            </div>
            <FormField label="核心意图标签（选填）">
              {(ctrl) => (
                <TextInput
                  {...ctrl}
                  name="intentTag"
                  autoComplete="off"
                  value={intentTag}
                  onChange={(e) => setIntentTag(e.target.value)}
                  placeholder="如 隐形矫正 / 种植牙价格咨询…"
                />
              )}
            </FormField>
            <FormField label="承诺福利/活动权益（选填）">
              {(ctrl) => (
                <TextInput
                  {...ctrl}
                  name="promisedOffer"
                  autoComplete="off"
                  value={promisedOffer}
                  onChange={(e) => setPromisedOffer(e.target.value)}
                  placeholder="如 到店免费口扫评估…"
                />
              )}
            </FormField>
            <FormField label="补充联系方式或备注（无手机号时必填）">
              {(ctrl) => (
                <TextInput
                  {...ctrl}
                  name="contactNote"
                  autoComplete="off"
                  value={contactNote}
                  onChange={(e) => setContactNote(e.target.value)}
                  placeholder="如 微信号 / 小红书主页昵称…"
                />
              )}
            </FormField>
            <div className="flex items-center justify-between pt-1">
              <Text size="label">保存后自动触发跨 Agent 线索交接</Text>
              <Switch
                checked={autoHandoff}
                aria-label="保存后自动触发跨 Agent 线索交接"
                onCheckedChange={setAutoHandoff}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={onClose}>取消</Button>
              <Button variant="primary" loading={submitting} onClick={() => void handleSingleSubmit()}>
                保存线索
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <InlineCallout tone="info">
              <Text size="label">
                列顺序：姓名,手机号,意图标签,意向等级(A/B/C),来源渠道编码,补充备注。批量导入默认不自动触发数字员工交接以防并发风暴。
              </Text>
            </InlineCallout>
            <FormField label="粘贴 CSV 内容（最多 500 行）">
              {(ctrl) => (
                <Textarea
                  {...ctrl}
                  rows={7}
                  value={csvContent}
                  onChange={(e) => setCsvContent(e.target.value)}
                  placeholder={'姓名,手机号,意图标签,意向等级,来源渠道,备注\n王女士,13800138000,隐形矫正,A,GEO_PAGE,周末到店'}
                />
              )}
            </FormField>
            {csvResult && csvResult.failedRows.length > 0 ? (
              <InlineCallout tone="warn">
                <div className="space-y-1">
                  <Text size="label" weight="medium" as="div">
                    以下 {csvResult.failedRows.length} 行导入失败：
                  </Text>
                  {csvResult.failedRows.slice(0, 5).map((r) => (
                    <Text key={r.rowNumber} size="label" as="div">
                      第 {r.rowNumber} 行：{r.reason}
                    </Text>
                  ))}
                </div>
              </InlineCallout>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={onClose}>关闭</Button>
              <Button variant="primary" loading={submitting} onClick={() => void handleCsvSubmit()}>
                开始导入
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
