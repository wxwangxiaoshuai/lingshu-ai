import { useState } from 'react';
import { useNavigate } from 'react-router';
import { HelpCircle, LogOut } from 'lucide-react';
import { AboutDialog, Avatar, Button, Popover, Text } from '@lingshu/ui';
import { MERCHANT_ROLE_LABELS, useMerchantSession } from '../session/merchant-session';
import { PlanLedgerSummaryCard } from './PlanLedgerSummaryCard';

/** 产品版本：构建期由 Vite define 注入，缺省回退 package 版本 */
const APP_VERSION = '0.1.0';

/** 头像弹层：对齐 merchant-shell.js 32px 纯圆触发器 + 40px 头部 + 蓝青套餐积分卡 */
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
        contentClassName="w-72 p-2.5"
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`账号菜单：${user.name}`}
            className="p-0.5"
          >
            <Avatar name={user.name} size="md" />
          </Button>
        }
      >
        <div className="space-y-2">
          <div className="flex items-center gap-3 p-2">
            <Avatar name={user.name} size="lg" />
            <div className="min-w-0 flex-1">
              <Text as="div" weight="semibold" truncate>{user.name}</Text>
              <Text as="div" size="label" tone="muted" truncate>
                {tenant ? `${tenant.name} · ` : ''}{MERCHANT_ROLE_LABELS[user.role]}
              </Text>
            </div>
          </div>
          <PlanLedgerSummaryCard onNavigate={() => setOpen(false)} />
          <div className="space-y-0.5 pt-1">
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                setOpen(false);
                setAboutOpen(true);
              }}
              className="h-auto w-full justify-start gap-2.5 px-2.5 py-2"
            >
              <HelpCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              <span>关于畅营家</span>
            </Button>
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                setOpen(false);
                void logout().then(() => navigate('/login', { replace: true }));
              }}
              className="h-auto w-full justify-start gap-2.5 px-2.5 py-2"
            >
              <LogOut className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              <span>退出登录</span>
            </Button>
          </div>
        </div>
      </Popover>
      <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} version={APP_VERSION} />
    </>
  );
}
