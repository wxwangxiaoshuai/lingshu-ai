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
  Modal,
  SelectInput,
  Switch,
  Text,
  TextInput,
  UnderlineTabs,
  toast,
} from '@lingshu/ui';
import { LeadExcelImportTab } from './LeadExcelImportTab';
import { merchantLeadApi } from './lead-api';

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
  const [tab, setTab] = useState<'single' | 'excel'>('single');
  const [submitting, setSubmitting] = useState(false);

  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [contactNote, setContactNote] = useState('');
  const [sourceChannel, setSourceChannel] = useState('DIRECT_MANUAL');
  const [intentLevel, setIntentLevel] = useState<LeadIntentLevel>('B');
  const [intentTag, setIntentTag] = useState('');
  const [promisedOffer, setPromisedOffer] = useState('');
  const [autoHandoff, setAutoHandoff] = useState(true);
  const [contactError, setContactError] = useState<string | undefined>(undefined);

  async function handleSingleSubmit() {
    if (!phone.trim() && !contactNote.trim()) {
      setContactError('手机号与补充联系方式至少填写一项');
      return;
    }
    setContactError(undefined);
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
      toast.success(res.isMerged ? '已自动合并至同身份老客线索' : '线索已录入');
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

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="录入 / 导入线索"
      size="lg"
      viewport="stable"
    >
      <div className="space-y-4">
        <UnderlineTabs
          ariaLabel="录入线索方式"
          value={tab}
          onChange={(v) => setTab(v as 'single' | 'excel')}
          items={[
            { value: 'single', label: '单条录入' },
            { value: 'excel', label: 'Excel / CSV 批量导入' },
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
              <FormField label="手机号（选填，至少留 1 项联系方式）" error={contactError}>
                {(ctrl) => (
                  <TextInput
                    {...ctrl}
                    name="phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="off"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      if (contactError) setContactError(undefined);
                    }}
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
            <FormField label="核心意向词（选填）">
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
                  onChange={(e) => {
                    setContactNote(e.target.value);
                    if (contactError) setContactError(undefined);
                  }}
                  placeholder="如 微信号 / 小红书主页昵称…"
                />
              )}
            </FormField>
            <div className="flex items-center justify-between pt-1">
              <Text size="label">保存后自动派发给数字员工准备首响破冰</Text>
              <Switch
                checked={autoHandoff}
                aria-label="保存后自动派发给数字员工准备首响破冰"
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
          <LeadExcelImportTab
            defaultStoreId={defaultStoreId}
            onImported={onCreated}
            onClose={onClose}
          />
        )}
      </div>
    </Modal>
  );
}
