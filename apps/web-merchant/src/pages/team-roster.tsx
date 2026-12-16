import type { ReactNode } from 'react';
import { Link2, Plus } from 'lucide-react';
import {
  Button,
  DirectoryBlank,
  DirectoryCell,
  DirectoryIdentity,
  DirectoryNotice,
  DirectoryRow,
  DirectorySheet,
  DirectoryToolbar,
  PageSkeleton,
  SegmentedControl,
  SelectInput,
  StatusMark,
  Text,
  TextInput,
} from '@lingshu/ui';
import type { TeamJoinRequestDto, TeamMemberDto } from '../api-client';

function memberInitial(name: string): string {
  return Array.from(name.trim())[0] ?? '员';
}

function requestStatus(status: TeamJoinRequestDto['status']): { tone: 'warn' | 'live' | 'dim'; label: string } {
  if (status === 'PENDING') return { tone: 'warn', label: '待审核' };
  if (status === 'APPROVED') return { tone: 'live', label: '已通过' };
  return { tone: 'dim', label: '已拒绝' };
}

export function TeamRoster(props: {
  readonly frozen: boolean;
  readonly multiStore: boolean;
  readonly pendingCount: number;
  readonly tab: 'members' | 'requests';
  readonly onTab: (tab: 'members' | 'requests') => void;
  readonly onInvite: () => void;
  readonly onAdd: () => void;
  readonly keyword: string;
  readonly onKeyword: (value: string) => void;
  readonly roleFilter: string;
  readonly onRoleFilter: (value: string) => void;
  readonly statusFilter: string;
  readonly onStatusFilter: (value: string) => void;
  readonly onClearFilters: () => void;
  readonly members: readonly TeamMemberDto[];
  readonly onEdit: (member: TeamMemberDto) => void;
  readonly onDisable: (member: TeamMemberDto) => void;
  readonly onEnable: (member: TeamMemberDto) => void;
  readonly enablingId?: string;
  readonly onReset: (member: TeamMemberDto) => void;
  readonly requestFilter: 'PENDING' | 'ALL';
  readonly onRequestFilter: (value: 'PENDING' | 'ALL') => void;
  readonly requestsLoading: boolean;
  readonly requests: readonly TeamJoinRequestDto[];
  readonly onApprove: (request: TeamJoinRequestDto) => void;
  readonly onReject: (request: TeamJoinRequestDto) => void;
  readonly formatTime: (iso: string) => string;
}) {
  const peopleVariant = props.multiStore ? 'people' : 'people-compact';
  const peopleColumns = props.multiStore
    ? ['姓名 / 手机号', '角色', '所属门店', '状态', '操作']
    : ['姓名 / 手机号', '角色', '状态', '操作'];
  const filtered = Boolean(props.keyword || props.roleFilter || props.statusFilter);

  return (
    <div>
      {props.frozen ? <DirectoryNotice>企业账户已冻结，当前仅可查看。</DirectoryNotice> : null}
      <DirectoryToolbar
        leading={(
          <>
            <SegmentedControl
              aria-label="团队管理视图切换"
              size="sm"
              value={props.tab}
              onValueChange={(value) => props.onTab(value as 'members' | 'requests')}
              options={[
                { value: 'members', label: '成员列表' },
                {
                  value: 'requests',
                  label: props.pendingCount > 0 ? `加入申请 · ${props.pendingCount}` : '加入申请',
                },
              ]}
            />
          </>
        )}
        actions={(
          <>
            <Button type="button" variant="brand-outline" disabled={props.frozen} onClick={props.onInvite}>
              <Link2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
              邀请成员
            </Button>
            <Button type="button" variant="primary" disabled={props.frozen} onClick={props.onAdd}>
              <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
              添加成员
            </Button>
          </>
        )}
      />

      {props.tab === 'members' ? (
        <MemberList
          variant={peopleVariant}
          columns={peopleColumns}
          multiStore={props.multiStore}
          filtered={filtered}
          members={props.members}
          frozen={props.frozen}
          keyword={props.keyword}
          roleFilter={props.roleFilter}
          statusFilter={props.statusFilter}
          enablingId={props.enablingId}
          onKeyword={props.onKeyword}
          onRoleFilter={props.onRoleFilter}
          onStatusFilter={props.onStatusFilter}
          onClearFilters={props.onClearFilters}
          onEdit={props.onEdit}
          onDisable={props.onDisable}
          onEnable={props.onEnable}
          onReset={props.onReset}
        />
      ) : (
        <RequestList
          variant={peopleVariant}
          columns={props.multiStore
            ? ['申请人', '角色', '所属门店', '状态', '操作']
            : ['申请人', '角色', '状态', '操作']}
          multiStore={props.multiStore}
          frozen={props.frozen}
          loading={props.requestsLoading}
          requests={props.requests}
          requestFilter={props.requestFilter}
          formatTime={props.formatTime}
          onRequestFilter={props.onRequestFilter}
          onInvite={props.onInvite}
          onApprove={props.onApprove}
          onReject={props.onReject}
        />
      )}
    </div>
  );
}

function FilterRow(props: {
  readonly keyword: string;
  readonly roleFilter: string;
  readonly statusFilter: string;
  readonly filtered: boolean;
  readonly onKeyword: (value: string) => void;
  readonly onRoleFilter: (value: string) => void;
  readonly onStatusFilter: (value: string) => void;
  readonly onClear: () => void;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div className="w-60">
        <TextInput
          aria-label="搜索成员姓名或手机号"
          name="member-search"
          autoComplete="off"
          spellCheck={false}
          placeholder="搜索姓名或手机号"
          value={props.keyword}
          onChange={(event) => props.onKeyword(event.target.value)}
        />
      </div>
      <div className="w-36">
        <SelectInput
          aria-label="按角色筛选"
          value={props.roleFilter}
          onValueChange={props.onRoleFilter}
          options={[
            { value: '', label: '全部角色' },
            { value: 'tenant_owner', label: '企业主理人' },
            { value: 'store_manager', label: '店长' },
            { value: 'store_operator', label: '门店运营' },
          ]}
        />
      </div>
      <div className="w-32">
        <SelectInput
          aria-label="按账号状态筛选"
          value={props.statusFilter}
          onValueChange={props.onStatusFilter}
          options={[
            { value: '', label: '全部状态' },
            { value: 'ACTIVE', label: '正常' },
            { value: 'DISABLED', label: '已停用' },
          ]}
        />
      </div>
      {props.filtered ? (
        <Button type="button" variant="link" size="sm" onClick={props.onClear}>清空筛选</Button>
      ) : null}
    </div>
  );
}

function MemberList(props: {
  readonly variant: 'people' | 'people-compact';
  readonly columns: readonly string[];
  readonly multiStore: boolean;
  readonly filtered: boolean;
  readonly members: readonly TeamMemberDto[];
  readonly frozen: boolean;
  readonly keyword: string;
  readonly roleFilter: string;
  readonly statusFilter: string;
  readonly enablingId?: string;
  readonly onKeyword: (value: string) => void;
  readonly onRoleFilter: (value: string) => void;
  readonly onStatusFilter: (value: string) => void;
  readonly onClearFilters: () => void;
  readonly onEdit: (member: TeamMemberDto) => void;
  readonly onDisable: (member: TeamMemberDto) => void;
  readonly onEnable: (member: TeamMemberDto) => void;
  readonly onReset: (member: TeamMemberDto) => void;
}) {
  return (
    <div>
      <FilterRow
        keyword={props.keyword}
        roleFilter={props.roleFilter}
        statusFilter={props.statusFilter}
        filtered={props.filtered}
        onKeyword={props.onKeyword}
        onRoleFilter={props.onRoleFilter}
        onStatusFilter={props.onStatusFilter}
        onClear={props.onClearFilters}
      />
      {props.members.length === 0 ? (
        <DirectoryBlank
          title={props.filtered ? '没有匹配的成员' : '暂无团队成员'}
          action={props.filtered ? (
            <Button type="button" variant="secondary" onClick={props.onClearFilters}>清空筛选</Button>
          ) : undefined}
        />
      ) : (
        <DirectorySheet label="团队成员列表" variant={props.variant} columns={props.columns}>
          {props.members.map((member) => (
            <DirectoryRow key={member.id}>
              <DirectoryCell>
                <DirectoryIdentity
                  shape="circle"
                  mark={memberInitial(member.displayName)}
                  title={member.displayName}
                  badge={member.role === 'tenant_owner' ? '主理人' : undefined}
                  meta={member.mobile}
                />
              </DirectoryCell>
              <DirectoryCell>{member.roleLabel}</DirectoryCell>
              {props.multiStore ? (
                <DirectoryCell>
                  {member.storeName ?? '—'}
                  {member.storeStatus === 'FROZEN' ? <Text tone="warning">（已冻结）</Text> : null}
                </DirectoryCell>
              ) : null}
              <DirectoryCell>
                <StatusMark tone={member.status === 'ACTIVE' ? 'live' : 'dim'}>
                  {member.status === 'ACTIVE' ? '正常' : '已停用'}
                </StatusMark>
                {member.passwordNotice === 'FAILED' && <Text as="div" size="label" tone="warning">旧密码已失效，新密码短信未发出。</Text>}
                {member.passwordNotice === 'PENDING' && <Text as="div" size="label" tone="warning">密码短信结果待确认</Text>}
              </DirectoryCell>
              <DirectoryCell ops>
                {member.role === 'tenant_owner' ? (
                  <Text tone="muted">本人</Text>
                ) : (
                  <MemberActions
                    member={member}
                    frozen={props.frozen}
                    enabling={props.enablingId === member.id}
                    onEdit={props.onEdit}
                    onDisable={props.onDisable}
                    onEnable={props.onEnable}
                    onReset={props.onReset}
                  />
                )}
              </DirectoryCell>
            </DirectoryRow>
          ))}
        </DirectorySheet>
      )}
    </div>
  );
}

function MemberActions(props: {
  readonly member: TeamMemberDto;
  readonly frozen: boolean;
  readonly enabling: boolean;
  readonly onEdit: (member: TeamMemberDto) => void;
  readonly onDisable: (member: TeamMemberDto) => void;
  readonly onEnable: (member: TeamMemberDto) => void;
  readonly onReset: (member: TeamMemberDto) => void;
}) {
  const stopped = props.member.status !== 'ACTIVE';
  return (
    <>
      <Button type="button" variant="brand-outline" size="sm" disabled={props.frozen} onClick={() => props.onEdit(props.member)}>
        编辑
      </Button>
      {stopped ? null : (
        <Button type="button" variant="brand-outline" size="sm" disabled={props.frozen} onClick={() => props.onReset(props.member)}>
          {props.member.passwordNotice === 'FAILED' ? '再次重置' : '重置密码'}
        </Button>
      )}
      {stopped ? (
        <Button
          type="button"
          variant="brand-outline"
          size="sm"
          disabled={props.frozen || props.enabling}
          loading={props.enabling}
          onClick={() => props.onEnable(props.member)}
        >
          启用成员
        </Button>
      ) : (
        <Button type="button" variant="danger-outline" size="sm" disabled={props.frozen} onClick={() => props.onDisable(props.member)}>
          停用成员
        </Button>
      )}
    </>
  );
}

function RequestList(props: {
  readonly variant: 'people' | 'people-compact';
  readonly columns: readonly string[];
  readonly multiStore: boolean;
  readonly frozen: boolean;
  readonly loading: boolean;
  readonly requests: readonly TeamJoinRequestDto[];
  readonly requestFilter: 'PENDING' | 'ALL';
  readonly formatTime: (iso: string) => string;
  readonly onRequestFilter: (value: 'PENDING' | 'ALL') => void;
  readonly onInvite: () => void;
  readonly onApprove: (request: TeamJoinRequestDto) => void;
  readonly onReject: (request: TeamJoinRequestDto) => void;
}) {
  let body: ReactNode;
  if (props.loading) {
    body = <PageSkeleton variant="table" label="正在加载加入申请" />;
  } else if (props.requests.length === 0) {
    body = (
      <DirectoryBlank
        title="暂无待审核加入申请"
        action={(
          <Button type="button" variant="brand-outline" disabled={props.frozen} onClick={props.onInvite}>
            <Link2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
            生成邀请链接
          </Button>
        )}
      />
    );
  } else {
    body = (
      <DirectorySheet label="加入申请列表" variant={props.variant} columns={props.columns}>
        {props.requests.map((request) => {
          const status = requestStatus(request.status);
          return (
            <DirectoryRow key={request.id}>
              <DirectoryCell>
                <DirectoryIdentity
                  shape="circle"
                  mark={memberInitial(request.displayName)}
                  title={request.displayName}
                  meta={request.mobile}
                />
              </DirectoryCell>
              <DirectoryCell>{request.roleLabel}</DirectoryCell>
              {props.multiStore ? <DirectoryCell>{request.storeName}</DirectoryCell> : null}
              <DirectoryCell>
                <div>
                  <StatusMark tone={status.tone}>{status.label}</StatusMark>
                  <Text as="p" size="label" tone="muted">{props.formatTime(request.createdAt)}</Text>
                </div>
              </DirectoryCell>
              <DirectoryCell ops>
                {request.status === 'PENDING' ? (
                  <>
                    <Button type="button" variant="brand-outline" size="sm" disabled={props.frozen} onClick={() => props.onApprove(request)}>
                      通过
                    </Button>
                    <Button type="button" variant="danger-outline" size="sm" disabled={props.frozen} onClick={() => props.onReject(request)}>
                      拒绝
                    </Button>
                  </>
                ) : (
                  <Text size="label" tone="muted">
                    {request.rejectReason ? `原因：${request.rejectReason}` : request.reviewedAt ? props.formatTime(request.reviewedAt) : '—'}
                  </Text>
                )}
              </DirectoryCell>
            </DirectoryRow>
          );
        })}
      </DirectorySheet>
    );
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SelectInput
          aria-label="筛选加入申请状态"
          value={props.requestFilter}
          onValueChange={(value) => props.onRequestFilter(value as 'PENDING' | 'ALL')}
          options={[
            { value: 'PENDING', label: '待审核' },
            { value: 'ALL', label: '全部记录' },
          ]}
        />
      </div>
      {body}
    </div>
  );
}
