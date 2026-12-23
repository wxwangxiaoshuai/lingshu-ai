import { useEffect, useRef, useState } from 'react';
import { Button, FormField, Modal, SelectInput, Text, TextInput, toast } from '@lingshu/ui';
import { scrmApi, type ScrmChannelEntryDto, type ScrmConnectionSummaryDto } from './scrm.api';

interface ScrmChannelCodeModalProps {
  readonly open: boolean;
  readonly editing: ScrmChannelEntryDto | null;
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly defaultStoreId: string;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

/** 居中 Modal：新建或编辑企微活码与微信客服入口（零 Drawer，福利维护源） */
export function ScrmChannelCodeModal({
  open,
  editing,
  connection,
  defaultStoreId,
  onClose,
  onSaved,
}: ScrmChannelCodeModalProps) {
  const [entryType, setEntryType] = useState<'CONTACT_WAY' | 'KF_LINK'>('CONTACT_WAY');
  const [name, setName] = useState('');
  const [sourceChannel, setSourceChannel] = useState('DOUYIN');
  const [kfAccountId, setKfAccountId] = useState('');
  const [servicerUserId, setServicerUserId] = useState('');
  const [intentTag, setIntentTag] = useState('');
  const [promisedOffer, setPromisedOffer] = useState('');
  const [secretCode, setSecretCode] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setNameError(undefined);
    if (editing) {
      setEntryType(editing.entryType);
      setName(editing.name);
      setSourceChannel(editing.sourceChannel);
      setKfAccountId(editing.kfAccountId ?? '');
      setServicerUserId(editing.servicerWecomUserIdsJson[0] ?? '');
      setIntentTag(editing.intentTag ?? '');
      setPromisedOffer(editing.promisedOffer ?? '');
      setSecretCode(editing.secretCode ?? '');
    } else {
      setEntryType('CONTACT_WAY');
      setName('');
      setSourceChannel('DOUYIN');
      setKfAccountId(connection?.kfAccounts[0]?.id ?? '');
      setServicerUserId(connection?.members[0]?.wecomUserId ?? '');
      setIntentTag('');
      setPromisedOffer('');
      setSecretCode('');
    }
  }, [open, editing, connection]);

  const handleSubmit = async () => {
    if (!name.trim()) {
      setNameError('请填写入口名称');
      nameInputRef.current?.focus();
      return;
    }
    setNameError(undefined);
    setSaving(true);
    try {
      if (editing) {
        await scrmApi.updateChannelEntry(editing.id, {
          expectedVersion: editing.entryVersion,
          idempotencyKey: `ui_entry_${editing.id}_${Date.now()}`,
          name: name.trim(),
          sourceChannel,
          intentTag: intentTag.trim() || null,
          promisedOffer: promisedOffer.trim() || null,
          secretCode: secretCode.trim() || null,
        });
        toast.success('入口配置已更新并同步线索池归因规则');
      } else {
        await scrmApi.createChannelEntry({
          entryType,
          name: name.trim(),
          storeId: defaultStoreId as import('@lingshu/shared').StoreId,
          sourceChannel,
          kfAccountId:
            entryType === 'KF_LINK' && kfAccountId
              ? (kfAccountId as import('@lingshu/shared').WecomKfAccountId)
              : null,
          servicerWecomUserIds: servicerUserId ? [servicerUserId] : [],
          intentTag: intentTag.trim() || null,
          promisedOffer: promisedOffer.trim() || null,
          secretCode: secretCode.trim() || null,
        });
        toast.success('企微入口已创建');
      }
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(v) => !v && onClose()}
      title={editing ? '编辑企微入口与福利' : '新建活码或客服入口'}
      size="md"
    >
      <div className="flex flex-col gap-3">
        {!editing && (
          <FormField id="scrm-entry-type" label="入口类型">
            {(field) => (
              <SelectInput
                {...field}
                value={entryType}
                onValueChange={(v) => setEntryType(v as 'CONTACT_WAY' | 'KF_LINK')}
                options={[
                  { value: 'CONTACT_WAY', label: '企微好友活码（加好友发欢迎语）' },
                  { value: 'KF_LINK', label: '微信客服获客链接（免加好友 7×24 深聊）' },
                ]}
              />
            )}
          </FormField>
        )}

        <FormField id="scrm-entry-name" label="入口名称" error={nameError}>
          {(field) => (
            <TextInput
              {...field}
              ref={nameInputRef}
              name="entryName"
              autoComplete="off"
              placeholder="例如：抖音探店专享活码…"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (nameError) setNameError(undefined);
              }}
            />
          )}
        </FormField>

        <FormField id="scrm-entry-source" label="来源渠道">
          {(field) => (
            <SelectInput
              {...field}
              value={sourceChannel}
              onValueChange={setSourceChannel}
              options={[
                { value: 'DOUYIN', label: '抖音' },
                { value: 'XHS', label: '小红书' },
                { value: 'GEO_PAGE', label: 'GEO 名片页' },
                { value: 'OFFLINE', label: '线下门店物料' },
                { value: 'WECOM_PRIVATE', label: '私域自然流量' },
              ]}
            />
          )}
        </FormField>

        {!editing && entryType === 'KF_LINK' && connection && connection.kfAccounts.length > 0 && (
          <FormField id="scrm-entry-kf" label="关联微信客服账号">
            {(field) => (
              <SelectInput
                {...field}
                value={kfAccountId}
                onValueChange={setKfAccountId}
                options={connection.kfAccounts.map((k) => ({ value: k.id, label: k.name }))}
              />
            )}
          </FormField>
        )}

        {!editing && entryType === 'CONTACT_WAY' && connection && connection.members.length > 0 && (
          <FormField id="scrm-entry-servicer" label="接待员工">
            {(field) => (
              <SelectInput
                {...field}
                value={servicerUserId}
                onValueChange={setServicerUserId}
                options={connection.members.map((m) => ({ value: m.wecomUserId, label: m.name }))}
              />
            )}
          </FormField>
        )}

        <FormField id="scrm-entry-intent" label="来源意图标签（可选）">
          {(field) => (
            <TextInput
              {...field}
              name="intentTag"
              autoComplete="off"
              placeholder="例如：周末体验预约…"
              value={intentTag}
              onChange={(e) => setIntentTag(e.target.value)}
            />
          )}
        </FormField>

        <FormField
          id="scrm-entry-offer"
          label={`预约福利（清空则不发福利句 · ${promisedOffer.length}/120）`}
        >
          {(field) => (
            <TextInput
              {...field}
              name="promisedOffer"
              maxLength={120}
              autoComplete="off"
              placeholder="例如：到店免费体验检测一次…"
              value={promisedOffer}
              onChange={(e) => setPromisedOffer(e.target.value)}
            />
          )}
        </FormField>

        <FormField id="scrm-entry-secret" label="专属暗号（供公域内容合规挂载）">
          {(field) => (
            <TextInput
              {...field}
              name="secretCode"
              autoComplete="off"
              spellCheck={false}
              placeholder="例如：探店88…"
              value={secretCode}
              onChange={(e) => setSecretCode(e.target.value)}
            />
          )}
        </FormField>

        <div className="flex items-center justify-between gap-2 pt-2">
          <Text size="label" tone="muted">
            修改福利将自动同步至欢迎语预览与线索归因。
          </Text>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button variant="primary" loading={saving} onClick={handleSubmit}>
              {editing ? '保存修改' : '确认创建'}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
