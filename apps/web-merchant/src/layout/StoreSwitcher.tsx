import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Check, ChevronDown, ChevronRight, Store } from 'lucide-react';
import { hasPermission } from '@lingshu/shared/permissions';
import { Button, Divider, Icon, Popover, Text } from '@lingshu/ui';
import { canSwitchOrManageStore, useMerchantSession } from '../session/merchant-session';

/**
 * 顶栏门店切换：对齐 merchant-shell.js 扁平样式 + 右侧分隔线；
 * 单店且无管理权限时只读展示企业/门店名，多店支持切换与直达门店管理。
 */
export function StoreSwitcher() {
  const { user, tenant, stores, currentStoreId, setCurrentStoreId } = useMerchantSession();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  if (!user || stores.length === 0) return null;
  if (!canSwitchOrManageStore(user.role, stores)) return null;

  const currentStore = stores.find((s) => s.id === currentStoreId) ?? stores[0]!;
  const canManageStores = hasPermission(user.role, 'store.manage');

  /** 单店租户下折叠多余切店下拉，仅以只读方式展示当前门店名称（BR-04） */
  if (stores.length <= 1) {
    return (
      <div className="hidden items-center gap-2 pr-1 min-[841px]:flex">
        <div className="flex max-w-48 items-center gap-1.5 px-1.5 py-1" title={currentStore.name}>
          <Icon tone="muted"><Store className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" /></Icon>
          <Text size="label" weight="medium" truncate>{currentStore.name}</Text>
        </div>
        <Divider orientation="vertical" />
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1 pr-1">
      <Popover
        open={open}
        onOpenChange={setOpen}
        align="end"
        contentClassName="w-64 p-2"
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            title={currentStore.name}
            aria-label={`切换门店，当前为 ${currentStore.name}`}
            className="max-w-56 gap-1.5 px-2 max-[840px]:gap-0 max-[840px]:px-1"
          >
            <Icon tone="muted"><Store className="h-4 w-4 shrink-0" strokeWidth={1.75} /></Icon>
            <span className="hidden min-w-0 items-center gap-1 truncate min-[841px]:flex">
              {tenant ? <Text size="label" tone="muted" truncate>{tenant.name} ·</Text> : null}
              <Text size="label" weight="semibold" truncate>{currentStore.name}</Text>
            </span>
            <span className="hidden min-[841px]:inline-flex"><Icon tone="subtle"><ChevronDown className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} /></Icon></span>
          </Button>
        }
      >
        <div className="space-y-1">
          <Text as="div" weight="semibold" className="px-2.5 py-1">切换门店</Text>
          {tenant ? (
            <Text as="div" size="label" tone="muted" className="px-2.5 pb-1">{tenant.name}</Text>
          ) : null}
          {stores.map((store) => {
            const selected = store.id === currentStore.id;
            return (
              <Button
                key={store.id}
                type="button"
                variant={selected ? 'subtle' : 'text'}
                size="sm"
                title={store.name}
                onClick={() => {
                  setCurrentStoreId(store.id);
                  setOpen(false);
                }}
                className="h-auto w-full justify-between gap-2 px-2.5 py-2 text-left"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon tone={selected ? 'brand' : 'subtle'}>
                    <Store className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                  </Icon>
                  <Text truncate weight={selected ? 'semibold' : 'normal'} tone={selected ? 'brand' : 'default'}>
                    {store.name}
                  </Text>
                </span>
                {selected ? <Icon tone="success"><Check className="h-4 w-4" strokeWidth={2} /></Icon> : null}
              </Button>
            );
          })}
          {canManageStores ? (
            <>
              <Divider />
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => {
                  setOpen(false);
                  void navigate('/settings/stores');
                }}
                className="h-auto w-full justify-between px-2.5 py-2"
              >
                <span>门店管理</span>
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </>
          ) : null}
        </div>
      </Popover>
      <Divider orientation="vertical" />
    </div>
  );
}
