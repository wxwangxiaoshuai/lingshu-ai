import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Info, LogOut } from 'lucide-react';
import { AboutDialog, Avatar, Button, Divider, Popover, Text } from '@lingshu/ui';
import { useAdminSession } from '../session/admin-session';

const ADMIN_ROLE_LABELS: Record<string, string> = {
  platform_admin: '平台管理员',
  platform_ops: '平台运营',
  platform_risk: '平台风控',
};

const APP_VERSION = '0.1.0';

/** 手机号脱敏：13800138000 → 138 **** 8000 */
function maskMobile(mobile: string | undefined): string | null {
  const digits = mobile?.replace(/\D/g, '') ?? '';
  if (digits.length < 7) return null;
  return `${digits.slice(0, 3)} **** ${digits.slice(-4)}`;
}

/** 管理员头像弹层：身份头 + 关于灵枢 + 退出登录（对齐 admin.html menuHead） */
export function AdminUserMenu() {
  const { user, logout } = useAdminSession();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  if (!user) return null;

  const roleLabel = ADMIN_ROLE_LABELS[user.role] ?? '平台管理员';
  const masked = maskMobile(user.mobile);
  const identityLine = masked ? `${roleLabel} · ${masked}` : roleLabel;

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
            size="icon"
            aria-label={`管理员菜单：${user.name}`}
            className="p-0.5"
          >
            <Avatar name={user.name} size="md" />
          </Button>
        }
      >
        <div className="space-y-1 p-1">
          <div className="space-y-0.5 px-2.5 pb-1 pt-1">
            <Text as="div" weight="semibold" truncate>{user.name}</Text>
            <Text as="div" size="label" tone="muted">{identityLine}</Text>
          </div>
          <Divider />
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setOpen(false);
              setAboutOpen(true);
            }}
            className="h-auto w-full justify-start gap-2 px-2.5 py-2"
          >
            <Info className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>关于畅营家</span>
          </Button>
          <Button
            type="button"
            variant="danger-ghost"
            size="sm"
            onClick={() => {
              setOpen(false);
              void logout().then(() => navigate('/login', { replace: true }));
            }}
            className="h-auto w-full justify-start gap-2 px-2.5 py-2"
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
