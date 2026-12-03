import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Info, LogOut } from 'lucide-react';
import { AboutDialog, Avatar, Button, Popover, StatusBadge, Text } from '@lingshu/ui';
import { useAdminSession } from '../session/admin-session';

const ADMIN_ROLE_LABELS: Record<string, string> = {
  platform_admin: '平台管理员',
  platform_ops: '平台运营',
  platform_risk: '平台风控',
};

const APP_VERSION = '0.1.0';

/** 管理员头像弹层：身份、关于灵枢、退出登录 */
export function AdminUserMenu() {
  const { user, logout } = useAdminSession();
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
        contentClassName="w-52"
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`管理员菜单：${user.name}`}
            className="h-8 gap-2 px-1.5"
          >
            <Avatar name={user.name} size="sm" />
            <Text className="hidden max-w-24 sm:inline" truncate>{user.name}</Text>
          </Button>
        }
      >
        <div className="space-y-2 p-1">
          <div className="space-y-1 px-2">
            <Text as="div" weight="semibold" truncate>{user.name}</Text>
            <StatusBadge tone="blue">{ADMIN_ROLE_LABELS[user.role] ?? '平台管理员'}</StatusBadge>
          </div>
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
