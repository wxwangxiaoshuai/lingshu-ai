import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, Link2, MoreHorizontal, Plus } from 'lucide-react';
import QRCode from 'qrcode';
import type { StoreId } from '@lingshu/shared';
import {
  MERCHANT_SUB_ROLES,
  USER_ROLE_LABELS,
  type MerchantSubRole,
} from '@lingshu/shared/enums';
import {
  Drawer,
  EmptyState,
  FeishuButton,
  FormField,
  InlineCallout,
  LarkCard,
  LightTable,
  Modal,
  PageSkeleton,
  PhoneInput,
  Popover,
  SelectInput,
  StatusBadge,
  TextInput,
  UnderlineTabs,
  toast,
} from '@lingshu/ui';
import {
  MerchantApiError,
  merchantTeamApi,
  type TeamInviteDto,
  type TeamJoinRequestDto,
  type TeamMemberDto,
} from '../api-client';
import { useMerchantSession } from '../session/merchant-session';

const MOBILE_RE = /^1[3-9]\d{9}$/;

function formatDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function TeamSettingsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { tenant, stores: activeStores } = useMerchantSession();
  const isReadOnlyFrozen = Boolean(tenant?.isFrozen || tenant?.status === 'FROZEN_READONLY');

  const [activeTab, setActiveTab] = useState<'members' | 'requests'>('members');

  // 成员筛选
  const [keyword, setKeyword] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // 加入申请筛选
  const [requestStatusFilter, setRequestStatusFilter] = useState<'PENDING' | 'ALL'>('PENDING');

  // 添加/编辑成员抽屉
  const [memberDrawerOpen, setMemberDrawerOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<TeamMemberDto | null>(null);
  const [mobile, setMobile] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<MerchantSubRole>('store_operator');
  const [storeId, setStoreId] = useState<StoreId | ''>('');
  const [memberFormError, setMemberFormError] = useState<string | undefined>();

  // 邀请成员抽屉
  const [inviteDrawerOpen, setInviteDrawerOpen] = useState(false);
  const [inviteRole, setInviteRole] = useState<MerchantSubRole>('store_operator');
  const [inviteStoreId, setInviteStoreId] = useState<StoreId | ''>('');
  const [inviteHours, setInviteHours] = useState<24 | 168 | 720>(168);
  const [latestInvite, setLatestInvite] = useState<{ invite: TeamInviteDto; fullUrl: string; qrDataUrl: string } | null>(null);

  // 弹窗状态
  const [disableTarget, setDisableTarget] = useState<TeamMemberDto | null>(null);
  const [resetPwdTarget, setResetPwdTarget] = useState<TeamMemberDto | null>(null);
  const [approveTarget, setApproveTarget] = useState<TeamJoinRequestDto | null>(null);
  const [approveRole, setApproveRole] = useState<MerchantSubRole>('store_operator');
  const [approveStoreId, setApproveStoreId] = useState<StoreId | ''>('');
  const [rejectTarget, setRejectTarget] = useState<TeamJoinRequestDto | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [quotaModalMsg, setQuotaModalMsg] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  useEffect(() => {
    if (!storeId && activeStores[0]) {
      setStoreId(activeStores[0].id);
    }
    if (!inviteStoreId && activeStores[0]) {
      setInviteStoreId(activeStores[0].id);
    }
  }, [activeStores, storeId, inviteStoreId]);

  const membersQuery = useQuery({
    queryKey: ['merchant-team-members', keyword, roleFilter, statusFilter],
    queryFn: () =>
      merchantTeamApi.listMembers({
        keyword: keyword.trim() || undefined,
        role: roleFilter || undefined,
        status: statusFilter || undefined,
      }),
  });

  const joinRequestsQuery = useQuery({
    queryKey: ['merchant-team-join-requests', requestStatusFilter],
    queryFn: () => merchantTeamApi.listJoinRequests(requestStatusFilter),
    enabled: activeTab === 'requests',
  });

  const invitesQuery = useQuery({
    queryKey: ['merchant-team-invites'],
    queryFn: () => merchantTeamApi.listInvites(),
    enabled: inviteDrawerOpen,
  });

  const invalidateTeam = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['merchant-team-members'] }),
      queryClient.invalidateQueries({ queryKey: ['merchant-team-join-requests'] }),
      queryClient.invalidateQueries({ queryKey: ['merchant-team-invites'] }),
    ]);
  };

  const openAddMemberDrawer = () => {
    setEditingMember(null);
    setMobile('');
    setDisplayName('');
    setRole('store_operator');
    setStoreId(activeStores[0]?.id ?? '');
    setMemberFormError(undefined);
    setMemberDrawerOpen(true);
  };

  const openEditMemberDrawer = (member: TeamMemberDto) => {
    setEditingMember(member);
    setMobile(member.mobile);
    setDisplayName(member.displayName);
    setRole(member.role === 'store_manager' ? 'store_manager' : 'store_operator');
    const matchedActive = Boolean(member.storeId && activeStores.some((s) => s.id === member.storeId));
    setStoreId(matchedActive && member.storeId ? member.storeId : (activeStores[0]?.id ?? ''));
    setMemberFormError(undefined);
    setMemberDrawerOpen(true);
  };

  const saveMemberMutation = useMutation({
    mutationFn: async () => {
      if (editingMember) {
        return merchantTeamApi.updateMember(editingMember.id, {
          displayName: displayName.trim(),
          role,
          storeId: storeId as StoreId,
        });
      }
      return merchantTeamApi.createMember({
        mobile: mobile.trim(),
        displayName: displayName.trim(),
        role,
        storeId: storeId as StoreId,
      });
    },
    onSuccess: async (res) => {
      if (editingMember) {
        toast.success('成员信息已更新');
      } else if ('smsSent' in res && !res.smsSent) {
        toast.warning('账号已创建，但密码短信发送失败，请在列表中点击「重置密码」重发');
      } else {
        toast.success('成员已添加，初始密码已通过短信发送至员工手机');
      }
      setMemberDrawerOpen(false);
      await invalidateTeam();
    },
    onError: (err) => {
      if (err instanceof MerchantApiError && err.code === 'QUOTA_EXCEEDED') {
        setMemberDrawerOpen(false);
        setQuotaModalMsg(err.message);
        return;
      }
      setMemberFormError(err instanceof MerchantApiError ? err.message : '操作失败，请稍后重试');
    },
  });

  const disableMutation = useMutation({
    mutationFn: (member: TeamMemberDto) => merchantTeamApi.disableMember(member.id),
    onSuccess: async () => {
      toast.success('成员已停用，在线会话已立即失效');
      setDisableTarget(null);
      await invalidateTeam();
    },
    onError: (err) => {
      toast.error(err instanceof MerchantApiError ? err.message : '停用失败，请稍后重试');
    },
  });

  const enableMutation = useMutation({
    mutationFn: (member: TeamMemberDto) => merchantTeamApi.enableMember(member.id),
    onSuccess: async () => {
      toast.success('成员已启用');
      await invalidateTeam();
    },
    onError: (err) => {
      if (err instanceof MerchantApiError && err.code === 'QUOTA_EXCEEDED') {
        setQuotaModalMsg(err.message);
        return;
      }
      toast.error(err instanceof MerchantApiError ? err.message : '启用失败，请稍后重试');
    },
  });

  const resetPwdMutation = useMutation({
    mutationFn: (member: TeamMemberDto) => merchantTeamApi.resetPassword(member.id),
    onSuccess: (res) => {
      if (!res.smsSent) {
        toast.warning('密码已重置并强制下线，但通知短信发送失败，请稍后重试');
      } else {
        toast.success('新密码已发送至员工手机号，旧会话已强制下线');
      }
      setResetPwdTarget(null);
    },
    onError: (err) => {
      toast.error(err instanceof MerchantApiError ? err.message : '重置密码失败，请稍后重试');
    },
  });

  const createInviteMutation = useMutation({
    mutationFn: async () => {
      const res = await merchantTeamApi.createInvite({
        role: inviteRole,
        storeId: inviteStoreId as StoreId,
        expiresInHours: inviteHours,
      });
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const fullUrl = `${origin}${res.invitePath}`;
      const qrDataUrl = await QRCode.toDataURL(fullUrl, { width: 200, margin: 2 });
      return { invite: res.invite, fullUrl, qrDataUrl };
    },
    onSuccess: async (data) => {
      setLatestInvite(data);
      toast.success('邀请链接已生成');
      await invalidateTeam();
    },
    onError: (err) => {
      toast.error(err instanceof MerchantApiError ? err.message : '生成邀请链接失败');
    },
  });

  const revokeInviteMutation = useMutation({
    mutationFn: (invite: TeamInviteDto) => merchantTeamApi.revokeInvite(invite.id),
    onSuccess: async () => {
      toast.success('邀请链接已撤销');
      await invalidateTeam();
    },
    onError: (err) => {
      toast.error(err instanceof MerchantApiError ? err.message : '撤销失败');
    },
  });

  const approveMutation = useMutation({
    mutationFn: (req: TeamJoinRequestDto) =>
      merchantTeamApi.approveJoinRequest(req.id, {
        role: approveRole,
        storeId: (approveStoreId || req.storeId) as StoreId,
      }),
    onSuccess: async (res) => {
      toast.success(res.smsSent ? '审批已通过，已短信通知员工登录' : '审批已通过，员工可直接凭手机号与所设密码登录');
      setApproveTarget(null);
      await invalidateTeam();
    },
    onError: (err) => {
      if (err instanceof MerchantApiError && err.code === 'QUOTA_EXCEEDED') {
        setApproveTarget(null);
        setQuotaModalMsg(err.message);
        return;
      }
      toast.error(err instanceof MerchantApiError ? err.message : '审批通过失败');
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (req: TeamJoinRequestDto) =>
      merchantTeamApi.rejectJoinRequest(req.id, rejectReason.trim() || undefined),
    onSuccess: async () => {
      toast.success('已拒绝该加入申请');
      setRejectTarget(null);
      setRejectReason('');
      await invalidateTeam();
    },
    onError: (err) => {
      toast.error(err instanceof MerchantApiError ? err.message : '拒绝操作失败');
    },
  });

  const handleSaveMember = (e: FormEvent) => {
    e.preventDefault();
    setMemberFormError(undefined);
    if (!editingMember && !MOBILE_RE.test(mobile.trim())) {
      setMemberFormError('请输入正确的 11 位手机号');
      return;
    }
    const trimmedName = displayName.trim();
    if (trimmedName.length < 2 || trimmedName.length > 20) {
      setMemberFormError('姓名需为 2~20 字');
      return;
    }
    if (!storeId) {
      setMemberFormError('请选择所属营业中门店');
      return;
    }
    saveMemberMutation.mutate();
  };

  const handleCopyInviteLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('邀请链接已复制到剪贴板');
    } catch {
      toast.info('请手动复制上方邀请链接');
    }
  };

  const handleDownloadQr = (qrDataUrl: string, storeName: string) => {
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `lingshu-invite-${storeName}.png`;
    a.click();
  };

  if (membersQuery.isPending) {
    return <PageSkeleton variant="table" label="正在加载团队成员列表" />;
  }

  if (membersQuery.isError) {
    return (
      <LarkCard className="space-y-3">
        <InlineCallout tone="error">
          {membersQuery.error instanceof MerchantApiError
            ? membersQuery.error.message
            : '加载团队成员失败，请稍后重试'}
        </InlineCallout>
        <div>
          <FeishuButton type="button" variant="secondary" onClick={() => void membersQuery.refetch()}>
            重试
          </FeishuButton>
        </div>
      </LarkCard>
    );
  }

  const { items: members, quota, pendingJoinRequestCount } = membersQuery.data;
  const isSubAccountFull = quota.activeCount >= quota.maxSubAccounts;

  return (
    <div className="space-y-4">
      <LarkCard className="space-y-3 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-body">
            <span className="text-content-muted">
              启用中子账号{' '}
              <strong className="font-mono font-semibold text-content">
                {quota.activeCount} / {quota.maxSubAccounts}
              </strong>{' '}
              人（不含企业主理人） · {quota.planName}
            </span>
            {isSubAccountFull ? (
              <Link to="/settings/billing" className="text-label font-medium text-warning hover:underline">
                升级套餐
              </Link>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={isReadOnlyFrozen}
              onClick={() => {
                setLatestInvite(null);
                setInviteDrawerOpen(true);
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <Link2 className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                <span>邀请成员</span>
              </span>
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="primary"
              disabled={isReadOnlyFrozen}
              onClick={openAddMemberDrawer}
            >
              <span className="inline-flex items-center gap-1.5">
                <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                <span>添加成员</span>
              </span>
            </FeishuButton>
          </div>
        </div>

        <div className="flex items-center gap-4 border-t border-hairline pt-3">
          <UnderlineTabs
            ariaLabel="团队管理视图切换"
            value={activeTab}
            onChange={setActiveTab}
            items={[
              { value: 'members', label: '成员列表' },
              {
                value: 'requests',
                label: pendingJoinRequestCount > 0 ? `加入申请 (${pendingJoinRequestCount})` : '加入申请',
              },
            ]}
          />
        </div>
      </LarkCard>

      {activeTab === 'members' ? (
        <LarkCard className="overflow-hidden p-0">
          <div className="flex flex-wrap items-center gap-3 border-b border-hairline px-5 py-3.5">
            <div className="w-60">
              <TextInput
                aria-label="搜索成员姓名或手机号"
                placeholder="搜索姓名或手机号"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
            </div>
            <div className="w-36">
              <SelectInput
                aria-label="按角色筛选"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
              >
                <option value="">全部角色</option>
                <option value="tenant_owner">企业主理人</option>
                <option value="store_manager">店长</option>
                <option value="store_operator">门店运营</option>
              </SelectInput>
            </div>
            <div className="w-32">
              <SelectInput
                aria-label="按账号状态筛选"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="">全部状态</option>
                <option value="ACTIVE">正常</option>
                <option value="DISABLED">已停用</option>
              </SelectInput>
            </div>
            {(keyword || roleFilter || statusFilter) ? (
              <button
                type="button"
                className="text-label font-medium text-brand hover:underline"
                onClick={() => {
                  setKeyword('');
                  setRoleFilter('');
                  setStatusFilter('');
                }}
              >
                清空筛选
              </button>
            ) : null}
          </div>

          {members.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="未找到符合条件的成员"
                description="请调整搜索关键词或筛选条件。"
                action={
                  <FeishuButton
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setKeyword('');
                      setRoleFilter('');
                      setStatusFilter('');
                    }}
                  >
                    清空筛选
                  </FeishuButton>
                }
              />
            </div>
          ) : (
            <LightTable label="团队成员列表">
              <thead className="bg-surface-subtle text-content-muted">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">姓名</th>
                  <th scope="col" className="px-5 py-3 font-medium">手机号</th>
                  <th scope="col" className="px-5 py-3 font-medium">角色</th>
                  <th scope="col" className="px-5 py-3 font-medium">所属门店</th>
                  <th scope="col" className="px-5 py-3 font-medium">状态</th>
                  <th scope="col" className="px-5 py-3 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {members.map((m) => (
                  <tr key={m.id} className="h-12 hover:bg-surface-subtle/50">
                    <td className="px-5 font-medium text-content">
                      <div className="flex items-center gap-2">
                        <span>{m.displayName}</span>
                        {m.role === 'tenant_owner' ? <StatusBadge tone="blue">主理人</StatusBadge> : null}
                      </div>
                    </td>
                    <td className="px-5 font-mono text-content-muted">{m.mobile}</td>
                    <td className="px-5 text-content">{m.roleLabel}</td>
                    <td className="px-5 text-content-muted">
                      <span>{m.storeName ?? '—'}</span>
                      {m.storeStatus === 'FROZEN' ? (
                        <span className="ml-1.5 text-warning">（已冻结）</span>
                      ) : null}
                    </td>
                    <td className="px-5">
                      <StatusBadge tone={m.status === 'ACTIVE' ? 'green' : 'gray'}>
                        {m.status === 'ACTIVE' ? '正常' : '已停用'}
                      </StatusBadge>
                    </td>
                    <td className="px-5 text-right">
                      {m.role === 'tenant_owner' ? (
                        <span className="text-content-muted">—</span>
                      ) : (
                        <div className="inline-flex items-center justify-end gap-2">
                          <FeishuButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isReadOnlyFrozen}
                            onClick={() => openEditMemberDrawer(m)}
                          >
                            编辑
                          </FeishuButton>
                          {m.status === 'ACTIVE' ? (
                            <FeishuButton
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={isReadOnlyFrozen}
                              onClick={() => setDisableTarget(m)}
                            >
                              停用
                            </FeishuButton>
                          ) : (
                            <FeishuButton
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={isReadOnlyFrozen}
                              loading={enableMutation.isPending && enableMutation.variables?.id === m.id}
                              onClick={() => enableMutation.mutate(m)}
                            >
                              启用
                            </FeishuButton>
                          )}
                          <Popover
                            open={openMenuId === m.id}
                            onOpenChange={(open) => setOpenMenuId(open ? m.id : null)}
                            align="end"
                            contentClassName="w-32 p-1"
                            trigger={
                              <button
                                type="button"
                                disabled={isReadOnlyFrozen}
                                aria-label={`更多操作：${m.displayName}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-outline bg-surface text-content-muted transition-colors hover:bg-surface-hover hover:text-content disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                              </button>
                            }
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                setResetPwdTarget(m);
                              }}
                              className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-label font-medium text-content transition-colors hover:bg-surface-hover"
                            >
                              重置密码
                            </button>
                          </Popover>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </LightTable>
          )}
        </LarkCard>
      ) : (
        <LarkCard className="overflow-hidden p-0">
          <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
            <div className="flex items-center gap-2">
              <FeishuButton
                type="button"
                variant={requestStatusFilter === 'PENDING' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setRequestStatusFilter('PENDING')}
              >
                待审批
              </FeishuButton>
              <FeishuButton
                type="button"
                variant={requestStatusFilter === 'ALL' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setRequestStatusFilter('ALL')}
              >
                全部记录
              </FeishuButton>
            </div>
          </div>

          {joinRequestsQuery.isPending ? (
            <div className="p-5">
              <PageSkeleton variant="table" label="正在加载加入申请" />
            </div>
          ) : (joinRequestsQuery.data?.items.length ?? 0) === 0 ? (
            <div className="p-6">
              <EmptyState
                title="暂无待审批加入申请"
                description="您可以生成邀请链接或二维码分享至工作群，员工提交后将出现在此处。"
                action={
                  <FeishuButton
                    type="button"
                    variant="secondary"
                    disabled={isReadOnlyFrozen}
                    onClick={() => setInviteDrawerOpen(true)}
                  >
                    生成邀请链接
                  </FeishuButton>
                }
              />
            </div>
          ) : (
            <LightTable label="加入申请列表">
              <thead className="bg-surface-subtle text-content-muted">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">申请人</th>
                  <th scope="col" className="px-5 py-3 font-medium">手机号</th>
                  <th scope="col" className="px-5 py-3 font-medium">申请角色</th>
                  <th scope="col" className="px-5 py-3 font-medium">所属门店</th>
                  <th scope="col" className="px-5 py-3 font-medium">提交时间</th>
                  <th scope="col" className="px-5 py-3 font-medium">状态</th>
                  <th scope="col" className="px-5 py-3 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {joinRequestsQuery.data?.items.map((req) => (
                  <tr key={req.id} className="h-12 hover:bg-surface-subtle/50">
                    <td className="px-5 font-medium text-content">{req.displayName}</td>
                    <td className="px-5 font-mono text-content-muted">{req.mobile}</td>
                    <td className="px-5 text-content">{req.roleLabel}</td>
                    <td className="px-5 text-content-muted">{req.storeName}</td>
                    <td className="px-5 font-mono text-content-muted">{formatDateTime(req.createdAt)}</td>
                    <td className="px-5">
                      <StatusBadge
                        tone={req.status === 'PENDING' ? 'orange' : req.status === 'APPROVED' ? 'green' : 'gray'}
                      >
                        {req.status === 'PENDING' ? '待审批' : req.status === 'APPROVED' ? '已通过' : '已拒绝'}
                      </StatusBadge>
                    </td>
                    <td className="px-5 text-right">
                      {req.status === 'PENDING' ? (
                        <div className="inline-flex items-center justify-end gap-2">
                          <FeishuButton
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={isReadOnlyFrozen}
                            onClick={() => {
                              setApproveTarget(req);
                              setApproveRole(req.role);
                              const matchedActive = activeStores.some((s) => s.id === req.storeId);
                              setApproveStoreId(matchedActive ? req.storeId : (activeStores[0]?.id ?? ''));
                            }}
                          >
                            通过
                          </FeishuButton>
                          <FeishuButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isReadOnlyFrozen}
                            onClick={() => {
                              setRejectTarget(req);
                              setRejectReason('');
                            }}
                          >
                            拒绝
                          </FeishuButton>
                        </div>
                      ) : (
                        <span className="text-label text-content-muted">
                          {req.rejectReason ? `原因：${req.rejectReason}` : req.reviewedAt ? formatDateTime(req.reviewedAt) : '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </LightTable>
          )}
        </LarkCard>
      )}

      {/* 添加 / 编辑成员抽屉 */}
      <Drawer
        mode="form"
        open={memberDrawerOpen}
        onOpenChange={(open) => {
          if (!saveMemberMutation.isPending) setMemberDrawerOpen(open);
        }}
        title={editingMember ? '编辑成员' : '添加成员'}
        description={editingMember ? '调整成员姓名、角色或所属营业中门店' : '直接开通门店员工账号，由系统短信下发初始密码'}
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={saveMemberMutation.isPending}
              onClick={() => setMemberDrawerOpen(false)}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="submit"
              form="team-member-form"
              variant="primary"
              loading={saveMemberMutation.isPending}
            >
              {editingMember ? '保存修改' : '确认添加'}
            </FeishuButton>
          </div>
        }
      >
        <form id="team-member-form" onSubmit={handleSaveMember} className="space-y-4" noValidate>
          {memberFormError ? <InlineCallout tone="error">{memberFormError}</InlineCallout> : null}

          <FormField label="手机号">
            {(control) => (
              <PhoneInput
                {...control}
                disabled={Boolean(editingMember) || saveMemberMutation.isPending}
                placeholder="请输入 11 位大陆手机号"
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
              />
            )}
          </FormField>

          <FormField label="姓名">
            {(control) => (
              <TextInput
                {...control}
                maxLength={20}
                disabled={saveMemberMutation.isPending}
                placeholder="请输入 2~20 字成员姓名"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            )}
          </FormField>

          <FormField label="角色" description="店长可审批本店任务与管理经营数据，门店运营负责日常执行">
            {(control) => (
              <SelectInput
                {...control}
                disabled={saveMemberMutation.isPending}
                value={role}
                onChange={(e) => setRole(e.target.value as MerchantSubRole)}
              >
                {MERCHANT_SUB_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {USER_ROLE_LABELS[r]}
                  </option>
                ))}
              </SelectInput>
            )}
          </FormField>

          <FormField label="所属营业中门店">
            {(control) => (
              <SelectInput
                {...control}
                disabled={saveMemberMutation.isPending}
                value={storeId}
                onChange={(e) => setStoreId(e.target.value as StoreId)}
              >
                {activeStores.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </SelectInput>
            )}
          </FormField>

          {!editingMember ? (
            <InlineCallout tone="info">
              创建后系统将自动生成初始密码并短信发送至员工手机号，员工也可直接使用短信验证码登录。
            </InlineCallout>
          ) : null}
        </form>
      </Drawer>

      {/* 邀请成员抽屉 */}
      <Drawer
        mode="form"
        open={inviteDrawerOpen}
        onOpenChange={setInviteDrawerOpen}
        title="邀请成员"
        description="生成有效期内可多人使用的邀请链接与二维码，员工自助申请后由您审批开通"
      >
        <div className="space-y-5">
          {isSubAccountFull ? (
            <InlineCallout tone="warn">
              当前子账号配额已满（{quota.activeCount} / {quota.maxSubAccounts}），仍可发送邀请收集申请；审批通过前需升级套餐或停用闲置账号。
            </InlineCallout>
          ) : null}

          <div className="space-y-3 rounded-xl border border-outline p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="预设角色">
                {(control) => (
                  <SelectInput
                    {...control}
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as MerchantSubRole)}
                  >
                    {MERCHANT_SUB_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {USER_ROLE_LABELS[r]}
                      </option>
                    ))}
                  </SelectInput>
                )}
              </FormField>
              <FormField label="预设门店">
                {(control) => (
                  <SelectInput
                    {...control}
                    value={inviteStoreId}
                    onChange={(e) => setInviteStoreId(e.target.value as StoreId)}
                  >
                    {activeStores.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </SelectInput>
                )}
              </FormField>
            </div>
            <FormField label="链接有效期">
              {(control) => (
                <SelectInput
                  {...control}
                  value={String(inviteHours)}
                  onChange={(e) => setInviteHours(Number(e.target.value) as 24 | 168 | 720)}
                >
                  <option value="24">24 小时</option>
                  <option value="168">7 天（推荐）</option>
                  <option value="720">30 天</option>
                </SelectInput>
              )}
            </FormField>
            <FeishuButton
              type="button"
              variant="primary"
              loading={createInviteMutation.isPending}
              disabled={!inviteStoreId || isReadOnlyFrozen}
              onClick={() => createInviteMutation.mutate()}
              className="w-full"
            >
              生成邀请链接
            </FeishuButton>
          </div>

          {latestInvite ? (
            <div className="space-y-3 rounded-xl border border-outline bg-surface-subtle p-4">
              <div className="text-label font-medium text-content">最新生成的邀请链接与二维码</div>
              <div className="flex flex-col items-center gap-3 sm:flex-row">
                <img
                  src={latestInvite.qrDataUrl}
                  alt="团队邀请二维码"
                  className="h-36 w-36 rounded-lg border border-outline bg-surface p-1.5"
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="break-all rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-label text-content">
                    {latestInvite.fullUrl}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <FeishuButton
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => void handleCopyInviteLink(latestInvite.fullUrl)}
                    >
                      <span className="inline-flex items-center gap-1">
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>复制链接</span>
                      </span>
                    </FeishuButton>
                    <FeishuButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => handleDownloadQr(latestInvite.qrDataUrl, latestInvite.invite.storeName)}
                    >
                      <span className="inline-flex items-center gap-1">
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>下载二维码</span>
                      </span>
                    </FeishuButton>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          <div className="space-y-2">
            <h3 className="text-body font-semibold text-content">历史邀请链接</h3>
            {invitesQuery.isPending ? (
              <p className="text-label text-content-muted">加载中…</p>
            ) : (invitesQuery.data?.items.length ?? 0) === 0 ? (
              <p className="text-label text-content-muted">暂无邀请链接记录</p>
            ) : (
              <div className="divide-y divide-hairline rounded-xl border border-outline">
                {invitesQuery.data?.items.map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 text-label font-medium text-content">
                        <span>{inv.storeName}</span>
                        <span>·</span>
                        <span>{inv.roleLabel}</span>
                        <StatusBadge
                          tone={inv.status === 'ACTIVE' ? 'green' : inv.status === 'REVOKED' ? 'gray' : 'orange'}
                        >
                          {inv.status === 'ACTIVE' ? '生效中' : inv.status === 'REVOKED' ? '已撤销' : '已过期'}
                        </StatusBadge>
                      </div>
                      <div className="text-label text-content-muted">
                        有效期至 {formatDateTime(inv.expiresAt)} · 已提交 {inv.requestCount} 人
                      </div>
                    </div>
                    {inv.status === 'ACTIVE' ? (
                      <FeishuButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        loading={revokeInviteMutation.isPending && revokeInviteMutation.variables?.id === inv.id}
                        onClick={() => revokeInviteMutation.mutate(inv)}
                      >
                        撤销
                      </FeishuButton>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Drawer>

      {/* 停用成员确认弹窗 */}
      <Modal
        open={disableTarget !== null}
        onOpenChange={(open) => {
          if (!open && !disableMutation.isPending) setDisableTarget(null);
        }}
        title="确认停用该成员？"
        description={
          disableTarget
            ? `停用后，成员「${disableTarget.displayName}」的所有在线会话将立即失效，且无法再登录系统。`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={disableMutation.isPending}
              onClick={() => setDisableTarget(null)}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="danger"
              loading={disableMutation.isPending}
              onClick={() => {
                if (disableTarget) disableMutation.mutate(disableTarget);
              }}
            >
              确认停用
            </FeishuButton>
          </div>
        }
      >
        <p className="text-label text-content-muted">停用成员将释放 1 个启用中子账号配额，后续可随时重新启用。</p>
      </Modal>

      {/* 重置密码确认弹窗 */}
      <Modal
        open={resetPwdTarget !== null}
        onOpenChange={(open) => {
          if (!open && !resetPwdMutation.isPending) setResetPwdTarget(null);
        }}
        title="确认重置该成员密码？"
        description={
          resetPwdTarget
            ? `系统将为「${resetPwdTarget.displayName}」重新生成登录密码并短信发送至其手机号，同时强制下线该成员当前在线会话。`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={resetPwdMutation.isPending}
              onClick={() => setResetPwdTarget(null)}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="primary"
              loading={resetPwdMutation.isPending}
              onClick={() => {
                if (resetPwdTarget) resetPwdMutation.mutate(resetPwdTarget);
              }}
            >
              确认重置并发送短信
            </FeishuButton>
          </div>
        }
      >
        <p className="text-label text-content-muted">出于安全考虑，系统不会向您展示新密码明文。</p>
      </Modal>

      {/* 审批通过弹窗 */}
      <Modal
        open={approveTarget !== null}
        onOpenChange={(open) => {
          if (!open && !approveMutation.isPending) setApproveTarget(null);
        }}
        title="确认通过加入申请？"
        description={
          approveTarget
            ? `通过后将为「${approveTarget.displayName}」正式开通「${USER_ROLE_LABELS[approveRole]}」账号（所属门店：${activeStores.find((s) => s.id === approveStoreId)?.name ?? approveTarget.storeName}），并占用 1 个子账号配额。`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={approveMutation.isPending}
              onClick={() => setApproveTarget(null)}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="primary"
              loading={approveMutation.isPending}
              onClick={() => {
                if (approveTarget) approveMutation.mutate(approveTarget);
              }}
            >
              确认通过
            </FeishuButton>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="最终角色">
            {(control) => (
              <SelectInput
                {...control}
                value={approveRole}
                onChange={(e) => setApproveRole(e.target.value as MerchantSubRole)}
              >
                {MERCHANT_SUB_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {USER_ROLE_LABELS[r]}
                  </option>
                ))}
              </SelectInput>
            )}
          </FormField>
          <FormField label="最终所属门店">
            {(control) => (
              <SelectInput
                {...control}
                value={approveStoreId}
                onChange={(e) => setApproveStoreId(e.target.value as StoreId)}
              >
                {activeStores.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </SelectInput>
            )}
          </FormField>
        </div>
      </Modal>

      {/* 审批拒绝弹窗 */}
      <Modal
        open={rejectTarget !== null}
        onOpenChange={(open) => {
          if (!open && !rejectMutation.isPending) setRejectTarget(null);
        }}
        title="确认拒绝该加入申请？"
        description={rejectTarget ? `拒绝「${rejectTarget.displayName}」的加入申请后，不会创建账号也不占用配额。` : undefined}
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={rejectMutation.isPending}
              onClick={() => setRejectTarget(null)}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="danger"
              loading={rejectMutation.isPending}
              onClick={() => {
                if (rejectTarget) rejectMutation.mutate(rejectTarget);
              }}
            >
              确认拒绝
            </FeishuButton>
          </div>
        }
      >
        <FormField label="拒绝原因（选填，最多 100 字）">
          {(control) => (
            <TextInput
              {...control}
              maxLength={100}
              placeholder="如：岗位暂满或信息有误"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
            />
          )}
        </FormField>
      </Modal>

      {/* 子账号配额超限弹窗 */}
      <Modal
        open={quotaModalMsg !== null}
        onOpenChange={(open) => {
          if (!open) setQuotaModalMsg(null);
        }}
        title="子账号配额已达上限"
        description={quotaModalMsg ?? undefined}
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton type="button" variant="secondary" onClick={() => setQuotaModalMsg(null)}>
              我知道了
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="primary"
              onClick={() => {
                setQuotaModalMsg(null);
                void navigate('/settings/billing');
              }}
            >
              前往升级套餐
            </FeishuButton>
          </div>
        }
      >
        <p className="text-label text-content-muted">
          当前已启用{' '}
          <strong className="font-mono text-content">
            {quota.activeCount} / {quota.maxSubAccounts}
          </strong>{' '}
          名子账号（{quota.planName}）。升级套餐或停用闲置账号后即可继续添加或审批通过。
        </p>
      </Modal>
    </div>
  );
}
