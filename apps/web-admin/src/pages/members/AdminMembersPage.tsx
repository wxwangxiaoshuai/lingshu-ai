import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdminMemberListItemDto, UserStatus } from '@lingshu/shared';
import {
  Button,
  DataTable,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  OpsEntityCell,
  OpsStateDot,
  PageContainer,
  Pagination,
  SelectInput,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { adminMembersApi } from '../../api/admin-members-api';
import { handleAdminApiError } from '../../api-client';
import { useAdminSession } from '../../session/admin-session';
import {
  AdminMemberConfirmDialog,
  AdminMemberCreateModal,
  AdminMemberSecretModal,
  type MemberConfirmAction,
} from './AdminMemberModals';

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'ACTIVE', label: '正常' },
  { value: 'DISABLED', label: '已停用' },
];

function formatMemberTime(iso: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

function confirmCopy(action: MemberConfirmAction): { title: string; description: string; confirmLabel: string; tone?: 'danger' } {
  const name = action.member.displayName;
  if (action.kind === 'disable') {
    return {
      title: `停用 ${name}？`,
      description: '停用后该账号立即无法登录，已登录会话也会被下线。',
      confirmLabel: '停用成员',
      tone: 'danger',
    };
  }
  if (action.kind === 'enable') {
    return { title: `启用 ${name}？`, description: '启用后该账号可以重新登录管理端。', confirmLabel: '启用成员' };
  }
  if (action.kind === 'reset') {
    return {
      title: `重置 ${name} 的密码？`,
      description: '重置后会生成新的初始密码，对方当前登录会立即失效。',
      confirmLabel: '重置密码',
      tone: 'danger',
    };
  }
  return {
    title: `强制下线 ${name}？`,
    description: '该账号当前所有管理端会话会立即失效，需要重新登录。',
    confirmLabel: '强制下线',
    tone: 'danger',
  };
}

export function AdminMembersPage() {
  const session = useAdminSession();
  const queryClient = useQueryClient();
  const [draftQ, setDraftQ] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'' | UserStatus>('');
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ name: string; password: string } | null>(null);
  const [confirm, setConfirm] = useState<MemberConfirmAction | null>(null);

  const list = useQuery({
    queryKey: ['admin-members', session.user?.id, q, status, page],
    queryFn: () => adminMembersApi.list({ q: q || undefined, status: status || undefined, page, pageSize: 20 }),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['admin-members'] });

  const createMutation = useMutation({
    mutationFn: adminMembersApi.create,
    onSuccess: (result) => {
      setCreateOpen(false);
      setCreateError(null);
      setSecret({ name: result.member.displayName, password: result.initialPassword });
      void refresh();
    },
    onError: (err) => handleAdminApiError(err, { onFallback: (message) => setCreateError(message) }),
  });

  const actionMutation = useMutation({
    mutationFn: async (action: MemberConfirmAction) => {
      if (action.kind === 'disable') return adminMembersApi.disable(action.member.id);
      if (action.kind === 'enable') return adminMembersApi.enable(action.member.id);
      if (action.kind === 'reset') return adminMembersApi.resetPassword(action.member.id);
      return adminMembersApi.kick(action.member.id);
    },
    onSuccess: (result, action) => {
      setConfirm(null);
      if (action.kind === 'reset' && result && 'initialPassword' in result) {
        setSecret({ name: action.member.displayName, password: result.initialPassword });
      } else if (action.kind === 'kick') {
        toast.success('已强制下线该成员');
      } else {
        toast.success(action.kind === 'disable' ? '成员已停用' : '成员已启用');
      }
      void refresh();
    },
    onError: (err) => handleAdminApiError(err),
  });

  const columns: readonly DataTableColumn<AdminMemberListItemDto>[] = useMemo(
    () => [
      {
        key: 'member',
        header: '成员',
        cell: (row) => <OpsEntityCell markName={row.displayName} name={row.displayName} sub={row.id} />,
      },
      {
        key: 'mobile',
        header: '登录手机号',
        cell: (row) => <Text size="label" mono>{row.mobileMasked}</Text>,
      },
      {
        key: 'status',
        header: '状态',
        cell: (row) => <OpsStateDot tone={row.status === 'ACTIVE' ? 'ok' : 'dim'}>{row.statusLabel}</OpsStateDot>,
      },
      {
        key: 'createdAt',
        header: '开通时间',
        cell: (row) => <Text size="label" mono>{formatMemberTime(row.createdAt)}</Text>,
      },
      {
        key: 'ops',
        header: '操作',
        sticky: 'right',
        cell: (row) =>
          row.isSelf ? (
            <Text size="label">当前账号</Text>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="text" size="sm" aria-label={`更多操作：${row.displayName}`}>
                  更多
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-36">
                {row.status === 'ACTIVE' ? (
                  <DropdownMenuItem onSelect={() => setConfirm({ kind: 'disable', member: row })}>停用</DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={() => setConfirm({ kind: 'enable', member: row })}>启用</DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => setConfirm({ kind: 'reset', member: row })}>重置密码</DropdownMenuItem>
                {row.status === 'ACTIVE' ? (
                  <DropdownMenuItem onSelect={() => setConfirm({ kind: 'kick', member: row })}>强制下线</DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ),
      },
    ],
    [],
  );

  const items = list.data?.items ?? [];
  const total = list.data?.pagination.total ?? 0;

  return (
    <PageContainer
      title="成员管理"
      description="维护可登录管理端的平台管理员账号。"
      width="workspace"
      actions={
        <Button type="button" variant="primary" onClick={() => setCreateOpen(true)}>
          添加成员
        </Button>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <TextInput
          name="member-q"
          autoComplete="off"
          value={draftQ}
          onChange={(event) => setDraftQ(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              setQ(draftQ.trim());
              setPage(1);
            }
          }}
          placeholder="搜索姓名或手机号"
          aria-label="搜索姓名或手机号"
        />
        <SelectInput
          value={status}
          onValueChange={(value) => {
            setStatus(value === 'ACTIVE' || value === 'DISABLED' ? value : '');
            setPage(1);
          }}
          options={STATUS_OPTIONS}
          aria-label="状态"
        />
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setQ(draftQ.trim());
            setPage(1);
          }}
        >
          查询
        </Button>
      </div>

      {list.isError ? (
        <EmptyState title="成员列表加载失败" description="请稍后重试，或刷新页面。" />
      ) : items.length === 0 && !list.isLoading ? (
        <EmptyState
          title={q || status ? '没有符合条件的成员' : '还没有其他成员'}
          description="添加平台管理员后，对方即可登录管理端。"
        />
      ) : (
        <>
          <DataTable
            label="成员列表"
            columns={columns}
            rows={items}
            getRowKey={(row) => row.id}
            loading={list.isLoading}
            emptyText="没有符合条件的成员"
          />
          <Pagination page={page} pageSize={20} total={total} onPageChange={setPage} />
        </>
      )}

      <AdminMemberCreateModal
        open={createOpen}
        loading={createMutation.isPending}
        error={createError}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) setCreateError(null);
        }}
        onSubmit={(input) => createMutation.mutate(input)}
      />
      <AdminMemberSecretModal
        open={Boolean(secret)}
        memberName={secret?.name ?? ''}
        password={secret?.password ?? ''}
        onClose={() => setSecret(null)}
      />
      {confirm ? (
        <AdminMemberConfirmDialog
          open
          {...confirmCopy(confirm)}
          loading={actionMutation.isPending}
          onOpenChange={(open) => {
            if (!open) setConfirm(null);
          }}
          onConfirm={() => actionMutation.mutate(confirm)}
        />
      ) : null}
    </PageContainer>
  );
}
