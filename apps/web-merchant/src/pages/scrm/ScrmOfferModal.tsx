import { useEffect, useState } from 'react';
import { FormField, Modal, ModalFormFooter, Text, TextInput, toast } from '@lingshu/ui';
import { scrmApi, type ScrmChannelEntryDto } from './scrm.api';

interface ScrmOfferModalProps {
  readonly entry: ScrmChannelEntryDto | null;
  readonly storeName: string;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

/** 欢迎语快捷入口：只改活码承诺福利，与活码工坊共用同一字段 */
export function ScrmOfferModal({ entry, storeName, onClose, onSaved }: ScrmOfferModalProps) {
  const [offer, setOffer] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setOffer(entry?.promisedOffer ?? '');
  }, [entry]);

  const handleSave = async () => {
    if (!entry) return;
    setSaving(true);
    try {
      await scrmApi.updateChannelEntry(entry.id, {
        expectedVersion: entry.entryVersion,
        idempotencyKey: `ui_offer_${entry.id}_${Date.now()}`,
        promisedOffer: offer.trim() || null,
      });
      toast.success('已更新活码福利');
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存福利失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(entry)}
      onOpenChange={(open) => !open && onClose()}
      title="编辑活码福利"
      size="md"
      footer={
        <ModalFormFooter
          onCancel={onClose}
          onSubmit={() => void handleSave()}
          submitLabel="保存福利"
          loading={saving}
        />
      }
    >
      <div className="flex flex-col gap-3">
        <Text size="body">{entry ? `${entry.name} · ${storeName}` : ''}</Text>
        <FormField id="scrm-offer-benefit" label="承诺福利（选填）">
          {(field) => (
            <TextInput
              {...field}
              name="benefit"
              autoComplete="off"
              maxLength={120}
              placeholder="例如：到店礼…"
              value={offer}
              onChange={(e) => setOffer(e.target.value)}
            />
          )}
        </FormField>
        <Text size="label" tone="muted">
          与「活码与入口」中的设置同步。修改只影响此后扫码的新好友。留空时不发送福利句，系统不会自动发券。
        </Text>
      </div>
    </Modal>
  );
}
