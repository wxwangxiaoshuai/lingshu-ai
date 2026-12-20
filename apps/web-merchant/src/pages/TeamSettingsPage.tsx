import { captureContext } from '../session/browser-context';
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download } from 'lucide-react';
import QRCode from 'qrcode';
import type { StoreId } from '@lingshu/shared';
import {
  MERCHANT_SUB_ROLES,
  USER_ROLE_LABELS,
  type MerchantSubRole,
} from '@lingshu/shared/enums';
import {
  Button,
  DirectoryBlank,
  FormField,
  InlineCallout,
  Modal,
  PageSkeleton,
  PhoneInput,
  SelectInput,
  StatusMark,
  Surface,
  Text,
  TextInput,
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
import { TeamRoster } from './team-roster';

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
  const queryClient = useQueryClient();
  const current = captureContext();
  // 离线期间的写操作不可排队到下一个身份执行。
  function checked() {
    if (!current()) throw new DOMException('原操作已失效', 'AbortError');
    return merchantTeamApi;
  }
  const { tenant, stores: activeStores } = useMerchantSession();
  const isReadOnlyFrozen = Boolean(tenant?.isFrozen || tenant?.status === 'FROZEN_READONLY');

  const [activeTab, setActiveTab] = useState<'members' | 'requests'>('members');

  // 成员筛选
  const [keyword, setKeyword] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // 加入申请筛选
  const [requestStatusFilter, setRequestStatusFilter] = useState<'PENDING' | 'ALL'>('PENDING');

  // 添加/编辑成员弹窗
  const [memberModalOpen, setMemberModalOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<TeamMemberDto | null>(null);
  const [mobile, setMobile] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<MerchantSubRole>('store_operator');
  const [storeId, setStoreId] = useState<StoreId | ''>('');
  const [memberFormError, setMemberFormError] = useState<string | undefined>();

  // 邀请成员弹窗
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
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
      checked().listMembers({
        keyword: keyword.trim() || undefined,
        role: roleFilter || undefined,
        status: statusFilter || undefined,
      }),
  });

  const joinRequestsQuery = useQuery({
    queryKey: ['merchant-team-join-requests', requestStatusFilter],
    queryFn: () => checked().listJoinRequests(requestStatusFilter),
    enabled: activeTab === 'requests',
  });

  const invitesQuery = useQuery({
    queryKey: ['merchant-team-invites'],
    queryFn: () => checked().listInvites(),
    enabled: inviteModalOpen,
  });

  const invalidateTeam = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['merchant-team-members'] }),
      queryClient.invalidateQueries({ queryKey: ['merchant-team-join-requests'] }),
      queryClient.invalidateQueries({ queryKey: ['merchant-team-invites'] }),
    ]);
  };

  const openAddMemberModal = () => {
    setEditingMember(null);
    setMobile('');
    setDisplayName('');
    setRole('store_operator');
    setStoreId(activeStores[0]?.id ?? '');
    setMemberFormError(undefined);
    setMemberModalOpen(true);
  };

  const openEditMemberModal = (member: TeamMemberDto) => {
    setEditingMember(member);
    setMobile(member.mobile);
    setDisplayName(member.displayName);
    setRole(member.role === 'store_manager' ? 'store_manager' : 'store_operator');
    const matchedActive = Boolean(member.storeId && activeStores.some((s) => s.id === member.storeId));
    setStoreId(matchedActive && member.storeId ? member.storeId : (activeStores[0]?.id ?? ''));
    setMemberFormError(undefined);
    setMemberModalOpen(true);
  };

  const saveMemberMutation = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (editingMember) {
        return checked().updateMember(editingMember.id, {
          displayName: displayName.trim(),
          role,
          storeId: storeId as StoreId,
        });
      }
      return checked().createMember({
        mobile: mobile.trim(),
        displayName: displayName.trim(),
        role,
        storeId: storeId as StoreId,
      });
    },
    onSuccess: async (res) => {
      if (!current()) return;
      if (editingMember) {
        toast.success('成员信息已更新');
      } else if ('smsSent' in res && !res.smsSent) {
        toast.warning('账号已创建，但密码短信发送失败，请在列表中点击「重置密码」重发');
      } else {
        toast.success('成员已添加，初始密码已通过短信发送至员工手机');
      }
      setMemberModalOpen(false);
      await invalidateTeam();
    },
    onError: (err) => {
      if (!current()) return;
      setMemberFormError(err instanceof MerchantApiError ? err.message : '操作失败，请稍后重试');
    },
  });

  const disableMutation = useMutation({
    networkMode: 'always',
    mutationFn: (member: TeamMemberDto) => checked().disableMember(member.id),
    onSuccess: async () => {
      if (!current()) return;
      toast.success('成员已停用，在线会话已立即失效');
      setDisableTarget(null);
      await invalidateTeam();
    },
    onError: (err) => {
      if (!current()) return;
      toast.error(err instanceof MerchantApiError ? err.message : '停用失败，请稍后重试');
    },
  });

  const enableMutation = useMutation({
    networkMode: 'always',
    mutationFn: (member: TeamMemberDto) => checked().enableMember(member.id),
    onSuccess: async () => {
      if (!current()) return;
      toast.success('成员已启用');
      await invalidateTeam();
    },
    onError: (err) => {
      if (!current()) return;
      toast.error(err instanceof MerchantApiError ? err.message : '启用失败，请稍后重试');
    },
  });

  const resetPwdMutation = useMutation({
    networkMode: 'always',
    mutationFn: (member: TeamMemberDto) => checked().resetPassword(member.id),
    onSuccess: async (res) => {
      if (!current()) return;
      if (!res.smsSent) {
        toast.warning('密码已更换，短信发送失败。再次重置将生成新密码');
      } else {
        toast.success('新密码已发送至员工手机号，旧会话已强制下线');
      }
      setResetPwdTarget(null);
      await invalidateTeam();
    },
    onError: (err) => {
      if (!current()) return;
      toast.error(err instanceof MerchantApiError ? err.message : '暂时无法确认结果，请刷新成员列表');
    },
  });

  const createInviteMutation = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      const res = await checked().createInvite({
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
      if (!current()) return;
      setLatestInvite(data);
      toast.success('邀请链接已生成');
      await invalidateTeam();
    },
    onError: (err) => {
      if (!current()) return;
      toast.error(err instanceof MerchantApiError ? err.message : '生成邀请链接失败');
    },
  });

  const revokeInviteMutation = useMutation({
    networkMode: 'always',
    mutationFn: (invite: TeamInviteDto) => checked().revokeInvite(invite.id),
    onSuccess: async () => {
      if (!current()) return;
      toast.success('邀请链接已撤销');
      await invalidateTeam();
    },
    onError: (err) => {
      if (!current()) return;
      toast.error(err instanceof MerchantApiError ? err.message : '撤销失败');
    },
  });

  const approveMutation = useMutation({
    networkMode: 'always',
    mutationFn: (req: TeamJoinRequestDto) =>
      checked().approveJoinRequest(req.id, {
        role: approveRole,
        storeId: (approveStoreId || req.storeId) as StoreId,
      }),
    onSuccess: async (res) => {
      if (!current()) return;
      toast.success(res.smsSent ? '审批已通过，已短信通知员工登录' : '审批已通过，员工可直接凭手机号与所设密码登录');
      setApproveTarget(null);
      await invalidateTeam();
    },
    onError: (err) => {
      if (!current()) return;
      toast.error(err instanceof MerchantApiError ? err.message : '审批通过失败');
    },
  });

  const rejectMutation = useMutation({
    networkMode: 'always',
    mutationFn: (req: TeamJoinRequestDto) =>
      checked().rejectJoinRequest(req.id, rejectReason.trim() || undefined),
    onSuccess: async () => {
      if (!current()) return;
      toast.success('已拒绝该加入申请');
      setRejectTarget(null);
      setRejectReason('');
      await invalidateTeam();
    },
    onError: (err) => {
      if (!current()) return;
      toast.error(err instanceof MerchantApiError ? err.message : '拒绝操作失败');
    },
  });

  const handleSaveMember = (e: FormEvent) => {
    e.preventDefault();
    setMemberFormError(undefined);
    if (!editingMember && !MOBILE_RE.test(mobile.trim())) {
      setMemberFormError('请输入 11 位手机号');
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
      if (!current()) return;
      toast.success('邀请链接已复制到剪贴板');
    } catch {
      if (!current()) return;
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
    const message = membersQuery.error instanceof MerchantApiError
      ? membersQuery.error.message
      : '加载团队成员失败';
    return (
      <DirectoryBlank
        title={message}
        action={(
          <Button type="button" variant="secondary" onClick={() => void membersQuery.refetch()}>
            重试
          </Button>
        )}
      />
    );
  }

  const { items: members, pendingJoinRequestCount } = membersQuery.data;
  const isMultiStore = activeStores.length > 1;

  return (
    <div>
      <TeamRoster
        frozen={isReadOnlyFrozen}
        multiStore={isMultiStore}
        pendingCount={pendingJoinRequestCount}
        tab={activeTab}
        onTab={setActiveTab}
        onInvite={() => {
          setLatestInvite(null);
          setInviteModalOpen(true);
        }}
        onAdd={openAddMemberModal}
        keyword={keyword}
        onKeyword={setKeyword}
        roleFilter={roleFilter}
        onRoleFilter={setRoleFilter}
        statusFilter={statusFilter}
        onStatusFilter={setStatusFilter}
        onClearFilters={() => {
          setKeyword('');
          setRoleFilter('');
          setStatusFilter('');
        }}
        members={members}
        onEdit={openEditMemberModal}
        onDisable={setDisableTarget}
        onEnable={(member) => enableMutation.mutate(member)}
        enablingId={enableMutation.isPending ? enableMutation.variables?.id : undefined}
        onReset={setResetPwdTarget}
        requestFilter={requestStatusFilter}
        onRequestFilter={setRequestStatusFilter}
        requestsLoading={joinRequestsQuery.isPending}
        requests={joinRequestsQuery.data?.items ?? []}
        onApprove={(req) => {
          setApproveTarget(req);
          setApproveRole(req.role);
          const matchedActive = activeStores.some((store) => store.id === req.storeId);
          setApproveStoreId(matchedActive ? req.storeId : (activeStores[0]?.id ?? ''));
        }}
        onReject={(req) => {
          setRejectTarget(req);
          setRejectReason('');
        }}
        formatTime={formatDateTime}
      />


      {/* 添加 / 编辑成员弹窗 */}
      <Modal
        size="md"
        open={memberModalOpen}
        onOpenChange={(open) => {
          if (!saveMemberMutation.isPending) setMemberModalOpen(open);
        }}
        title={editingMember ? '编辑成员' : '添加成员'}
        description={editingMember ? '调整成员姓名、角色或所属营业中门店' : '直接开通门店员工账号，由系统短信下发初始密码'}
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={saveMemberMutation.isPending}
              onClick={() => setMemberModalOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              form="team-member-form"
              variant="primary"
              loading={saveMemberMutation.isPending}
            >
              {editingMember ? '保存修改' : '确认添加'}
            </Button>
          </>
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
                onValueChange={(v) => setRole(v as MerchantSubRole)}
                options={MERCHANT_SUB_ROLES.map((r) => ({
                  value: r,
                  label: USER_ROLE_LABELS[r],
                }))}
              />
            )}
          </FormField>

          <FormField label="所属营业中门店">
            {(control) => (
              <SelectInput
                {...control}
                disabled={saveMemberMutation.isPending}
                value={storeId}
                onValueChange={(v) => setStoreId(v as StoreId)}
                options={activeStores.map((st) => ({
                  value: st.id,
                  label: st.name,
                }))}
              />
            )}
          </FormField>

          {!editingMember ? (
            <InlineCallout tone="info">
              创建后系统将自动生成初始密码并短信发送至员工手机号，员工也可直接使用短信验证码登录。
            </InlineCallout>
          ) : null}
        </form>
      </Modal>

      {/* 邀请成员弹窗 */}
      <Modal
        size="lg"
        open={inviteModalOpen}
        onOpenChange={setInviteModalOpen}
        title="邀请成员"
        description="生成有效期内可多人使用的邀请链接与二维码，员工自助申请后由您审批开通"
      >
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="预设角色">
              {(control) => (
                <SelectInput
                  {...control}
                  value={inviteRole}
                  onValueChange={(v) => setInviteRole(v as MerchantSubRole)}
                  options={MERCHANT_SUB_ROLES.map((r) => ({
                    value: r,
                    label: USER_ROLE_LABELS[r],
                  }))}
                />
              )}
            </FormField>
            <FormField label="预设门店">
              {(control) => (
                <SelectInput
                  {...control}
                  value={inviteStoreId}
                  onValueChange={(v) => setInviteStoreId(v as StoreId)}
                  options={activeStores.map((st) => ({
                    value: st.id,
                    label: st.name,
                  }))}
                />
              )}
            </FormField>
          </div>
          <FormField label="链接有效期">
            {(control) => (
              <SelectInput
                {...control}
                value={String(inviteHours)}
                onValueChange={(v) => setInviteHours(Number(v) as 24 | 168 | 720)}
                options={[
                  { value: '24', label: '24 小时' },
                  { value: '168', label: '7 天（推荐）' },
                  { value: '720', label: '30 天' },
                ]}
              />
            )}
          </FormField>
          <div className="flex justify-end">
            <Button
              type="button"
              variant="primary"
              loading={createInviteMutation.isPending}
              disabled={!inviteStoreId || isReadOnlyFrozen}
              onClick={() => createInviteMutation.mutate()}
            >
              生成邀请链接
            </Button>
          </div>

          {latestInvite ? (
            <div className="org-invite-row">
              <div className="org-invite-copy">
                <strong>邀请链接 · {latestInvite.invite.storeName}</strong>
                <small className="break-all">{latestInvite.fullUrl}</small>
              </div>
              <div className="org-invite-side">
                <Surface tone="plain" radius="md" border="outline" className="size-20 shrink-0 p-1">
                  <img src={latestInvite.qrDataUrl} alt="团队邀请二维码" width={72} height={72} className="h-full w-full" />
                </Surface>
                <Button type="button" variant="brand-outline" size="sm" onClick={() => void handleCopyInviteLink(latestInvite.fullUrl)}>
                  <Copy className="size-3.5" aria-hidden="true" />
                  复制链接
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => handleDownloadQr(latestInvite.qrDataUrl, latestInvite.invite.storeName)}
                >
                  <Download className="size-3.5" aria-hidden="true" />
                  下载二维码
                </Button>
              </div>
            </div>
          ) : null}

          <div className="space-y-2">
            <Text as="h3" size="body" weight="semibold" tone="default">历史邀请链接</Text>
            {invitesQuery.isPending ? (
              <Text as="p" size="label" tone="muted">加载中…</Text>
            ) : (invitesQuery.data?.items.length ?? 0) === 0 ? (
              <Text as="p" size="label" tone="muted">暂无邀请链接记录</Text>
            ) : (
              <div className="org-invite-list">
                {invitesQuery.data?.items.map((inv) => {
                  const statusTone = inv.status === 'ACTIVE' ? 'live' : 'dim';
                  const statusLabel = inv.status === 'ACTIVE' ? '生效中' : inv.status === 'REVOKED' ? '已撤销' : '已过期';
                  return (
                    <div key={inv.id} className="org-invite-row">
                      <div className="org-invite-copy">
                        <strong>{inv.storeName} · {inv.roleLabel}</strong>
                        <small>有效期至 {formatDateTime(inv.expiresAt)} · 已提交 {inv.requestCount} 人</small>
                      </div>
                      <div className="org-invite-side">
                        <StatusMark tone={statusTone}>{statusLabel}</StatusMark>
                        {inv.status === 'ACTIVE' ? (
                          <Button
                            type="button"
                            variant="danger-outline"
                            size="sm"
                            loading={revokeInviteMutation.isPending && revokeInviteMutation.variables?.id === inv.id}
                            onClick={() => revokeInviteMutation.mutate(inv)}
                          >
                            撤销
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </Modal>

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
            <Button
              type="button"
              variant="secondary"
              disabled={disableMutation.isPending}
              onClick={() => setDisableTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={disableMutation.isPending}
              onClick={() => {
                if (disableTarget) disableMutation.mutate(disableTarget);
              }}
            >
              确认停用
            </Button>
          </div>
        }
      >
        <Text as="p" size="label" tone="muted">停用后该成员无法登录；后续可随时重新启用。</Text>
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
            <Button
              type="button"
              variant="secondary"
              disabled={resetPwdMutation.isPending}
              onClick={() => setResetPwdTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={resetPwdMutation.isPending}
              onClick={() => {
                if (resetPwdTarget) resetPwdMutation.mutate(resetPwdTarget);
              }}
            >
              确认重置并发送短信
            </Button>
          </div>
        }
      >
        <Text as="p" size="label" tone="muted">再次重置会使上一次生成的密码失效，系统不会展示密码明文。</Text>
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
            ? `通过后将为「${approveTarget.displayName}」正式开通「${USER_ROLE_LABELS[approveRole]}」账号（所属门店：${activeStores.find((s) => s.id === approveStoreId)?.name ?? approveTarget.storeName}）。`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={approveMutation.isPending}
              onClick={() => setApproveTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={approveMutation.isPending}
              onClick={() => {
                if (approveTarget) approveMutation.mutate(approveTarget);
              }}
            >
              确认通过
            </Button>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="最终角色">
            {(control) => (
              <SelectInput
                {...control}
                value={approveRole}
                onValueChange={(v) => setApproveRole(v as MerchantSubRole)}
                options={MERCHANT_SUB_ROLES.map((r) => ({
                  value: r,
                  label: USER_ROLE_LABELS[r],
                }))}
              />
            )}
          </FormField>
          <FormField label="最终所属门店">
            {(control) => (
              <SelectInput
                {...control}
                value={approveStoreId}
                onValueChange={(v) => setApproveStoreId(v as StoreId)}
                options={activeStores.map((st) => ({
                  value: st.id,
                  label: st.name,
                }))}
              />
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
        description={rejectTarget ? `拒绝「${rejectTarget.displayName}」的加入申请后，不会创建账号。` : undefined}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={rejectMutation.isPending}
              onClick={() => setRejectTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={rejectMutation.isPending}
              onClick={() => {
                if (rejectTarget) rejectMutation.mutate(rejectTarget);
              }}
            >
              确认拒绝
            </Button>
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
    </div>
  );
}
