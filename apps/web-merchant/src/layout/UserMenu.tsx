import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ChevronDown, Info, LogOut } from 'lucide-react';
import { AboutDialog, Avatar, Button, Divider, Icon, Popover, StatusBadge, Text } from '@lingshu/ui';
import { MERCHANT_ROLE_LABELS, useMerchantSession } from '../session/merchant-session';
import { PlanLedgerSummaryCard } from './PlanLedgerSummaryCard';

/** 产品版本：构建期由 Vite define 注入，缺省回退 package 版本 */
const APP_VERSION = '0.1.0';

/** 头像弹层：身份、套餐与账本摘要（D-09）、关于灵枢、退出登录 */
export function UserMenu() {
  const { user, tenant, logout } = useMerchantSession();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  if (!user) return null;

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        align="end"
        contentClassName="w-60"
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="md"
            aria-label={`账号菜单：${user.name}`}
            className="gap-1.5 pl-1 pr-2"
          >
            <Avatar name={user.name} size="sm" />
            <Text size="label" weight="medium" tone="default" className="hidden max-w-28 sm:inline" truncate>
              {user.name}
            </Text>
            <Icon tone="subtle">
              <ChevronDown className="hidden h-3.5 w-3.5 sm:block" strokeWidth={1.75} />
            </Icon>
          </Button>
        }
      >
        <div className="space-y-2 p-1">
          <div className="space-y-1 px-2">
            <Text as="div" weight="semibold" truncate>{user.name}</Text>
            <StatusBadge tone="blue">{MERCHANT_ROLE_LABELS[user.role]}</StatusBadge>
            {tenant ? <Text as="div" size="label" tone="muted" truncate>{tenant.name}</Text> : null}
          </div>
          <PlanLedgerSummaryCard />
          <Divider />
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setOpen(false);
              setAboutOpen(true);
            }}
            className="h-auto w-full justify-start gap-2 px-2 py-1.5"
          >
            <Info className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>关于灵枢</span>
          </Button>
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setOpen(false);
              void logout().then(() => navigate('/login', { replace: true }));
            }}
            className="h-auto w-full justify-start gap-2 px-2 py-1.5"
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>退出登录</span>
          </Button>
        </div>
      </Popover>
      <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} version={APP_VERSION} />
    </>
  );
}
