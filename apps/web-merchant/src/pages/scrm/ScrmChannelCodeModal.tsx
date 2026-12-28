import { useEffect, useRef, useState } from 'react';
import type { StoreId, WecomKfAccountId } from '@lingshu/shared';
import {
  Accordion,
  Checkbox,
  FormField,
  Modal,
  ModalFormFooter,
  SelectInput,
  Surface,
  Switch,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { scrmApi, type ScrmChannelEntryDto, type ScrmConnectionSummaryDto } from './scrm.api';
import { scrmGroupsApi, type ScrmGroupItemDto } from './scrm-groups.api';

interface ScrmChannelCodeModalProps {
  readonly open: boolean;
  readonly editing: ScrmChannelEntryDto | null;
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly defaultStoreId: string;
  readonly onClose: () => void;
  readonly onSaved: (created?: ScrmChannelEntryDto) => void;
}

/** 居中 Modal：新建或编辑活码 / 客服入口 / 客户群活码 */
export function ScrmChannelCodeModal({
  open,
  editing,
  connection,
  defaultStoreId,
  onClose,
  onSaved,
}: ScrmChannelCodeModalProps) {
  const { stores } = useMerchantSession();
  const [entryType, setEntryType] = useState<'CONTACT_WAY' | 'KF_LINK' | 'GROUP_JOIN_WAY'>('CONTACT_WAY');
  const [name, setName] = useState('');
  const [storeId, setStoreId] = useState(defaultStoreId);
  const [sourceChannel, setSourceChannel] = useState('DOUYIN');
  const [kfAccountId, setKfAccountId] = useState('');
  const [servicerUserId, setServicerUserId] = useState('');
  const [groupOptions, setGroupOptions] = useState<readonly ScrmGroupItemDto[]>([]);
  const [selectedGroupChatIds, setSelectedGroupChatIds] = useState<string[]>([]);
  const [autoCreateRoom, setAutoCreateRoom] = useState(true);
  const [roomBaseName, setRoomBaseName] = useState('');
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
      setStoreId(editing.storeId);
      setSourceChannel(editing.sourceChannel);
      setKfAccountId(editing.kfAccountId ?? '');
      setServicerUserId(editing.servicerWecomUserIdsJson[0] ?? '');
      setIntentTag(editing.intentTag ?? '');
      setPromisedOffer(editing.promisedOffer ?? '');
      setSecretCode(editing.secretCode ?? '');
      return;
    }
    setEntryType('CONTACT_WAY');
    setName('');
    setStoreId(defaultStoreId);
    setSourceChannel('DOUYIN');
    setKfAccountId(connection?.kfAccounts[0]?.id ?? '');
    setServicerUserId(connection?.members[0]?.wecomUserId ?? '');
    setSelectedGroupChatIds([]);
    setAutoCreateRoom(true);
    setRoomBaseName('');
    setIntentTag('');
    setPromisedOffer('');
    setSecretCode('');
  }, [open, editing, connection, defaultStoreId]);

  useEffect(() => {
    if (!open || editing || entryType !== 'GROUP_JOIN_WAY') return;
    void scrmGroupsApi
      .listGroups({ storeId: storeId || undefined })
      .then((res) => {
        setGroupOptions(res.items);
        if (selectedGroupChatIds.length === 0 && res.items.length > 0) {
          setSelectedGroupChatIds(res.items.slice(0, 1).map((g) => g.chatId));
        }
      })
      .catch(() => setGroupOptions([]));
  }, [open, editing, entryType, storeId]);

  const toggleGroupChat = (chatId: string, checked: boolean) => {
    setSelectedGroupChatIds((prev) => {
      if (checked) {
        if (prev.length >= 5) {
          toast.error('单个客户群活码最多关联 5 个客户群');
          return prev;
        }
        return [...new Set([...prev, chatId])];
      }
      return prev.filter((id) => id !== chatId);
    });
  };

  const handleSubmit = async () => {
    if (!name.trim()) {
      setNameError('请填写入口名称');
      nameInputRef.current?.focus();
      return;
    }
    if (!editing && entryType === 'GROUP_JOIN_WAY' && selectedGroupChatIds.length === 0) {
      toast.error('请至少勾选 1 个客户群（最多 5 个）');
      return;
    }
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
        toast.success('入口已保存');
        onSaved();
      } else {
        const created = await scrmApi.createChannelEntry({
          entryType,
          name: name.trim(),
          storeId: storeId as StoreId,
          sourceChannel,
          kfAccountId: entryType === 'KF_LINK' && kfAccountId ? (kfAccountId as WecomKfAccountId) : null,
          servicerWecomUserIds: entryType !== 'GROUP_JOIN_WAY' && servicerUserId ? [servicerUserId] : [],
          ...(entryType === 'GROUP_JOIN_WAY'
            ? {
                groupChatIds: selectedGroupChatIds,
                autoCreateRoom,
                ...(autoCreateRoom && roomBaseName.trim() ? { roomBaseName: roomBaseName.trim() } : {}),
              }
            : {}),
          intentTag: intentTag.trim() || null,
          promisedOffer: promisedOffer.trim() || null,
          secretCode: secretCode.trim() || null,
        });
        toast.success('入口已保存');
        onSaved(created);
      }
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
      onOpenChange={(next) => !next && onClose()}
      title={editing ? '编辑入口' : '新建活码 / 入口'}
      size="md"
      viewport="stable"
      footer={
        <ModalFormFooter
          onCancel={onClose}
          onSubmit={() => void handleSubmit()}
          submitLabel={editing ? '保存修改' : '确认生成'}
          loading={saving}
        />
      }
    >
      <div className="flex flex-col gap-3">
        {!editing ? (
          <FormField id="scrm-entry-type" label="入口类型">
            {(field) => (
              <SelectInput
                {...field}
                value={entryType}
                onValueChange={(value) => setEntryType(value as 'CONTACT_WAY' | 'KF_LINK' | 'GROUP_JOIN_WAY')}
                options={[
                  { value: 'CONTACT_WAY', label: '企微好友活码' },
                  { value: 'KF_LINK', label: '微信客服入口' },
                  { value: 'GROUP_JOIN_WAY', label: '客户群活码（支持满员自动建群）' },
                ]}
              />
            )}
          </FormField>
        ) : null}
        <FormField id="scrm-entry-name" label="入口名称" error={nameError}>
          {(field) => (
            <TextInput
              {...field}
              ref={nameInputRef}
              name="entryName"
              autoComplete="off"
              placeholder="例如：春季保洁咨询…"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (nameError) setNameError(undefined);
              }}
            />
          )}
        </FormField>
        {stores.length > 1 ? (
          <FormField id="scrm-entry-store" label="归属门店">
            {(field) => (
              <SelectInput
                {...field}
                value={storeId}
                onValueChange={setStoreId}
                options={stores.map((store) => ({ value: store.id, label: store.name }))}
              />
            )}
          </FormField>
        ) : null}
        <FormField id="scrm-entry-source" label="来源场景">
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
        {!editing && entryType === 'GROUP_JOIN_WAY' ? (
          <>
            <FormField label={`关联客户群（已选 ${selectedGroupChatIds.length}/5 个）`}>
              {() => (
                <Surface tone="plain" border="hairline" radius="md" padding="sm">
                  <div className="flex max-h-36 flex-col gap-1.5 overflow-y-auto overscroll-contain">
                    {groupOptions.length === 0 ? (
                      <Text size="label" tone="muted">暂未同步到客户群，请先在「客户群」同步客户群</Text>
                    ) : (
                      groupOptions.map((g) => (
                        <Checkbox
                          key={g.chatId}
                          name={`groupJoin_${g.chatId}`}
                          checked={selectedGroupChatIds.includes(g.chatId)}
                          onCheckedChange={(checked) => toggleGroupChat(g.chatId, checked)}
                          label={`${g.name}（${g.memberCount}/200 人）`}
                        />
                      ))
                    )}
                  </div>
                </Surface>
              )}
            </FormField>
            <Switch
              name="autoCreateRoom"
              checked={autoCreateRoom}
              onCheckedChange={setAutoCreateRoom}
              label="群满 200 人自动建新群"
            />
            {autoCreateRoom && (
              <FormField id="scrm-room-base-name" label="自动建群名称前缀（选填）">
                {(field) => (
                  <TextInput
                    {...field}
                    name="roomBaseName"
                    autoComplete="off"
                    placeholder="例如：朝阳门店福利群…"
                    value={roomBaseName}
                    onChange={(e) => setRoomBaseName(e.target.value)}
                  />
                )}
              </FormField>
            )}
          </>
        ) : null}
        {!editing && entryType === 'KF_LINK' && connection && connection.kfAccounts.length > 0 ? (
          <FormField id="scrm-entry-kf" label="关联微信客服账号">
            {(field) => (
              <SelectInput
                {...field}
                value={kfAccountId}
                onValueChange={setKfAccountId}
                options={connection.kfAccounts.map((item) => ({ value: item.id, label: item.name }))}
              />
            )}
          </FormField>
        ) : null}
        {!editing && entryType !== 'GROUP_JOIN_WAY' && connection && connection.members.length > 0 ? (
          <FormField id="scrm-entry-servicer" label="接待人">
            {(field) => (
              <SelectInput
                {...field}
                value={servicerUserId}
                onValueChange={setServicerUserId}
                options={connection.members.map((item) => ({ value: item.wecomUserId, label: item.name }))}
              />
            )}
          </FormField>
        ) : null}
        {editing ? (
          <Text size="label" tone="muted">
            入口类型与绑定接待账号在创建后固定，如需更换请新建入口。
          </Text>
        ) : null}
        <Accordion
          type="single"
          items={[
            {
              value: 'attribution',
              title: '营销归因与福利设置（选填）',
              meta: [promisedOffer, intentTag, secretCode].filter((v) => v.trim()).length > 0 ? '已填写' : '可选',
              content: (
                <div className="flex flex-col gap-3">
                  <FormField id="scrm-entry-offer" label="承诺福利">
                    {(field) => (
                      <TextInput
                        {...field}
                        name="promisedOffer"
                        maxLength={120}
                        autoComplete="off"
                        placeholder="例如：首单立减 50 元…"
                        value={promisedOffer}
                        onChange={(e) => setPromisedOffer(e.target.value)}
                      />
                    )}
                  </FormField>
                  <FormField id="scrm-entry-intent" label="来源意图">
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
                  <FormField id="scrm-entry-secret" label="专属暗号">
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
                </div>
              ),
            },
          ]}
        />
        <Text size="label" tone="muted">
          好友活码用于添加顾问，微信客服入口支持免加好友咨询，客户群活码支持扫码自动拉群与满员续命。
        </Text>
      </div>
    </Modal>
  );
}
