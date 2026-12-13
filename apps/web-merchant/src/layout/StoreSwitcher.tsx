import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Check, ChevronsUpDown, Plus, Store } from 'lucide-react';
import { hasPermission } from '@lingshu/shared/permissions';
import { Button, Icon, Popover, Text } from '@lingshu/ui';
import { canSwitchOrManageStore, useMerchantSession } from '../session/merchant-session';

/**
 * 顶栏门店切换：单店且无管理权限时不渲染（「单店默认折叠门店概念」），
 * 多店或有管理权限时显示当前门店并可切换。
 */
export function StoreSwitcher() {
  const { user, stores, currentStoreId, setCurrentStoreId } = useMerchantSession();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  if (!user || stores.length === 0) return null;
  if (!canSwitchOrManageStore(user.role, stores)) return null;

  const currentStore = stores.find((s) => s.id === currentStoreId) ?? stores[0]!;
  const canManageStores = hasPermission(user.role, 'store.manage');

  /** 单店租户下折叠多余切店下拉，仅以只读方式展示当前门店名称（BR-04） */
  if (stores.length <= 1) {
    return (
      <div className="flex max-w-48 items-center gap-1.5 px-2 py-1" title={currentStore.name}>
        <Icon tone="brand"><Store className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" /></Icon>
        <Text size="label" weight="medium" truncate>{currentStore.name}</Text>
      </div>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      contentClassName="w-[228px]"
      trigger={
        <Button
          type="button"
          variant="subtle"
          size="md"
          title={currentStore.name}
          aria-label={`切换门店，当前为 ${currentStore.name}`}
          className="max-w-56 gap-1.5 px-2.5"
        >
          <Icon tone="brand"><Store className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} /></Icon>
          <Text size="label" weight="medium" truncate>{currentStore.name}</Text>
          <Icon tone="subtle"><ChevronsUpDown className="h-3 w-3 shrink-0" strokeWidth={1.75} /></Icon>
        </Button>
      }
    >
      <div className="space-y-1">
        <Text as="div" size="label" tone="muted" weight="medium" className="px-2 py-1">切换当前门店</Text>
        {stores.map((store) => {
          const selected = store.id === currentStore.id;
          return (
            <Button
              key={store.id}
              type="button"
              variant="text"
              size="sm"
              title={store.name}
              onClick={() => {
                setCurrentStoreId(store.id);
                setOpen(false);
              }}
              className="h-auto w-full justify-between gap-2 px-2.5 py-2 text-left"
            >
              <Text truncate weight={selected ? 'medium' : 'normal'} tone={selected ? 'brand' : 'default'}>
                {store.name}
              </Text>
              {selected ? <Icon tone="brand"><Check className="h-3.5 w-3.5" strokeWidth={2} /></Icon> : null}
            </Button>
          );
        })}
        {canManageStores ? (
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setOpen(false);
              void navigate('/settings/stores');
            }}
            className="h-auto w-full justify-start gap-1.5 px-2.5 py-1.5"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>管理门店</span>
          </Button>
        ) : null}
      </div>
    </Popover>
  );
}
