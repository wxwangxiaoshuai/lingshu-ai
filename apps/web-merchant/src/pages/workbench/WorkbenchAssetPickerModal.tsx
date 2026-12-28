import { useEffect, useState } from 'react';
import { Button, EmptyState, Modal, ScrollArea, StatusBadge, Text } from '@lingshu/ui';
import { Check } from 'lucide-react';
import { merchantFetch } from '../../api-client';

interface AssetListItemDto {
  readonly id: string;
  readonly title: string;
  readonly mediaType: 'IMAGE' | 'VIDEO' | 'AUDIO';
  readonly complianceLight?: string;
}

export interface WorkbenchAssetPickerModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (selected: readonly { readonly id: string; readonly title: string }[]) => void;
}

/** 工作台输入坞 `+` 菜单「从素材库挑选」居中轻选图弹窗 */
export function WorkbenchAssetPickerModal({
  open,
  onClose,
  onConfirm,
}: WorkbenchAssetPickerModalProps) {
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<readonly AssetListItemDto[]>([]);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);

  useEffect(() => {
    if (!open) return;
    setSelectedIds([]);
    setLoading(true);
    void merchantFetch<{ items?: AssetListItemDto[] }>('/api/v1/merchant/assets?page=1&pageSize=24')
      .then((res) => {
        const list = Array.isArray(res?.items) ? res.items : [];
        setItems(list.filter((it) => it.complianceLight !== 'BLOCKED'));
      })
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [open]);

  const toggle = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : prev.length >= 6 ? prev : [...prev, id],
    );
  };

  return (
    <Modal
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
      title="从素材库挑选"
      size="lg"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Text size="label" tone="muted">
            已选 {selectedIds.length} 项（单次最多选 6 项）
          </Text>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={selectedIds.length === 0}
              onClick={() => {
                const picked = items
                  .filter((it) => selectedIds.includes(it.id))
                  .map((it) => ({ id: it.id, title: it.title }));
                onConfirm(picked);
                onClose();
              }}
            >
              插入到对话框
            </Button>
          </div>
        </div>
      }
    >
      {loading ? (
        <div className="py-10 text-center">
          <Text size="label" tone="muted">正在加载门店素材…</Text>
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="素材库里还没有可用素材"
          description="可以先上传门店实拍图或短视频到素材库，以后对话时随时直接选用。"
        />
      ) : (
        <ScrollArea ariaLabel="门店素材列表" className="max-h-[55vh]">
          <div className="a2ui-asset-grid p-1">
            {items.map((item) => {
              const checked = selectedIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  role="checkbox"
                  tabIndex={0}
                  aria-checked={checked}
                  aria-label={`选择素材 ${item.title}`}
                  onClick={() => toggle(item.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      toggle(item.id);
                    }
                  }}
                  className={checked ? 'a2ui-asset-item a2ui-asset-item-on' : 'a2ui-asset-item'}
                >
                  <div className="relative aspect-[16/10] overflow-hidden">
                    <span className="a2ui-asset-check" aria-hidden="true">
                      {checked ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} /> : null}
                    </span>
                    {item.mediaType !== 'AUDIO' ? (
                      <img
                        src={`/api/v1/merchant/assets/${item.id}/preview${item.mediaType === 'VIDEO' ? '?cover=1' : ''}`}
                        alt={item.title}
                        width={260}
                        height={160}
                        loading="lazy"
                        className="size-full object-cover"
                      />
                    ) : (
                      <div className="grid h-full place-items-center">
                        <Text size="label" tone="muted">音频素材</Text>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <Text size="label" weight="medium" truncate>
                      {item.title}
                    </Text>
                    <StatusBadge tone="gray">
                      {item.mediaType === 'VIDEO' ? '视频' : item.mediaType === 'AUDIO' ? '音频' : '图片'}
                    </StatusBadge>
                  </div>
                </div>
              );
            })}
          </div>
        </ScrollArea>
      )}
    </Modal>
  );
}
