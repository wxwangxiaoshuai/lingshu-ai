import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Check, ChevronsUpDown, Plus, Store } from 'lucide-react';
import { hasPermission } from '@lingshu/shared/permissions';
import { Button, Popover, Tooltip } from '@lingshu/ui';
import { canSwitchOrManageStore, useMerchantSession } from '../session/merchant-session';

export function StoreSwitcher(props: { collapsed: boolean }) {
  const { user, stores, currentStoreId, setCurrentStoreId } = useMerchantSession();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  if (!user || stores.length === 0) return null;

  const currentStore = stores.find((s) => s.id === currentStoreId) ?? stores[0]!;
  const interactive = canSwitchOrManageStore(user.role, stores);
  const canManageStores = hasPermission(user.role, 'store.manage');

  if (!interactive) {
    if (props.collapsed) {
      return (
        <Tooltip content={`当前门店：${currentStore.name}`}>
          <div
            aria-label={`当前门店：${currentStore.name}`}
            className="flex h-9 w-full items-center justify-center rounded-lg bg-surface-subtle text-brand-action"
          >
            <Store className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </div>
        </Tooltip>
      );
    }

    return (
      <Tooltip content={currentStore.name}>
        <div
          title={currentStore.name}
          className="flex items-center gap-2 rounded-lg bg-surface-subtle px-2.5 py-2"
        >
          <Store className="h-4 w-4 shrink-0 text-brand-action" strokeWidth={1.75} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-label font-medium text-content">{currentStore.name}</div>
            {currentStore.city ? (
              <div className="truncate text-[11px] text-content-muted">{currentStore.city}</div>
            ) : null}
          </div>
        </div>
      </Tooltip>
    );
  }

  const trigger = props.collapsed ? (
    <Button
      type="button"
      variant="ghost"
      aria-label={`切换门店，当前为 ${currentStore.name}`}
      title={currentStore.name}
      className="h-9 w-full bg-surface-subtle px-0 text-brand-action hover:bg-surface-hover hover:text-brand-action"
    >
      <Store className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
    </Button>
  ) : (
    <Button
      type="button"
      variant="secondary"
      aria-label={`切换门店，当前为 ${currentStore.name}`}
      title={currentStore.name}
      className="h-auto w-full justify-start gap-2 bg-surface-subtle px-2.5 py-2 text-left hover:border-brand/50 hover:bg-surface"
    >
      <Store className="h-4 w-4 shrink-0 text-brand-action" strokeWidth={1.75} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-label font-medium text-content">{currentStore.name}</div>
        {currentStore.city ? (
          <div className="truncate text-[11px] text-content-muted">{currentStore.city}</div>
        ) : null}
      </div>
      <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-content-muted" strokeWidth={1.75} aria-hidden="true" />
    </Button>
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
      tooltip={props.collapsed ? `切换门店：${currentStore.name}` : currentStore.name}
      align="start"
      contentClassName="w-[228px]"
    >
      <div className="space-y-1">
        <div className="px-2 py-1 text-label font-medium text-content-muted">切换当前门店</div>
        {stores.map((store) => {
          const selected = store.id === currentStore.id;
          return (
            <Tooltip key={store.id} content={store.name}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                title={store.name}
                onClick={() => {
                  setCurrentStoreId(store.id);
                  setOpen(false);
                }}
                className={`h-auto w-full justify-between gap-2 px-2.5 py-2 text-left ${
                  selected
                    ? 'bg-surface-selected font-medium text-brand-action hover:bg-surface-selected hover:text-brand-action'
                    : 'text-content'
                }`}
              >
                <span className="min-w-0 truncate">{store.name}</span>
                {selected ? <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" /> : null}
              </Button>
            </Tooltip>
          );
        })}
        {canManageStores ? (
          <div className="border-t border-hairline pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(false);
                void navigate('/settings/stores');
              }}
              className="h-auto w-full justify-start gap-1.5 px-2.5 py-1.5 text-brand-action hover:text-brand-action"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>管理门店</span>
            </Button>
          </div>
        ) : null}
      </div>
    </Popover>
  );
}
