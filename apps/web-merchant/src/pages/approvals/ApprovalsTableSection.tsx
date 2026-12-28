import {
  type HitlApprovalStatus,
  type HitlApprovalViewDto,
  type HitlLevel,
  type StoreId,
} from '@lingshu/shared';
import { ApprovalQueue, Button, Divider, Icon, Pagination, SelectInput, Text, TextInput, type ApprovalQueueRowData, type ApprovalQueueTone, type FeedbackArtTone } from '@lingshu/ui';
import { RefreshCw, Search, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import type { StoreSummary } from '../../session/merchant-session';

function formatRemainingTtl(expiresAtIso: string, status: HitlApprovalStatus): { readonly label: string; readonly urgent: boolean } {
  if (status !== 'PENDING') return { label: '—', urgent: false };
  const diffMs = new Date(expiresAtIso).getTime() - Date.now();
  if (diffMs <= 0) return { label: '已超时', urgent: true };
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) return { label: `剩 ${mins} 分钟`, urgent: true };
  const hours = Math.floor(mins / 60);
  return { label: `剩 ${hours} 小时`, urgent: false };
}

function levelCode(level: HitlLevel): string {
  if (level === 'L1_AUTO') return 'L1';
  if (level === 'L3_STRONG_APPROVAL') return 'L3';
  return 'L2';
}

function rowStatus(status: HitlApprovalStatus): { readonly label: string; readonly tone: ApprovalQueueTone } {
  if (status === 'APPROVED' || status === 'APPROVED_WITH_EDITS') return { label: '已通过', tone: 'good' };
  if (status === 'REJECTED') return { label: '已驳回', tone: 'urgent' };
  if (status === 'EXPIRED') return { label: '已超时', tone: 'muted' };
  if (status === 'CANCELLED') return { label: '已取消', tone: 'muted' };
  return { label: '待审批', tone: 'muted' };
}

function pointsLabel(level: HitlLevel, points: number | null): string {
  const rank = levelCode(level);
  return points === null ? rank : `${rank} · ${points} 点`;
}

export interface ApprovalsTableSectionProps {
  readonly items: readonly HitlApprovalViewDto[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly loading: boolean;
  readonly error: string | null;
  readonly mode: 'pending' | 'all' | 'mine';
  readonly isMultiStore: boolean;
  readonly isOwner: boolean;
  readonly stores: readonly StoreSummary[];
  readonly selectedStoreId: string;
  readonly selectedStatus: string;
  readonly keyword: string;
  readonly onStoreChange: (storeId: StoreId | '') => void;
  readonly onStatusChange: (status: HitlApprovalStatus | '') => void;
  readonly onKeywordChange: (val: string) => void;
  readonly onPageChange: (page: number) => void;
  readonly onRefresh: () => void;
  readonly onOpenDetail: (item: HitlApprovalViewDto) => void;
}

interface QueueBlank {
  readonly text: string;
  readonly description?: string;
  readonly icon?: ReactNode;
  readonly tone?: FeedbackArtTone;
  readonly plain?: boolean;
}

function queueBlank(props: ApprovalsTableSectionProps): QueueBlank | undefined {
  if (props.items.length > 0) return undefined;
  if (props.loading) return { text: '正在加载审批记录…', plain: true };
  if (props.error) return { text: props.error, tone: 'err' };
  const unfiltered = !props.keyword.trim() && !props.selectedStoreId && !props.selectedStatus;
  if (!unfiltered) {
    return {
      text: '没有符合条件的审批记录',
      description: '试试调整搜索或筛选条件。',
      icon: <Search className="h-5 w-5" strokeWidth={1.6} aria-hidden="true" />,
    };
  }
  if (props.mode === 'pending') {
    return { text: '当前没有待审批事项', description: '需要你确认的操作会出现在这里。' };
  }
  if (props.mode === 'mine') {
    return { text: '当前没有你发起的审批', description: '你提交的审批会出现在这里。' };
  }
  return { text: '当前没有审批记录', description: '处理过的审批会留在这里。' };
}

function toRow(row: HitlApprovalViewDto, mode: ApprovalsTableSectionProps['mode'], onOpen: (item: HitlApprovalViewDto) => void): ApprovalQueueRowData {
  const pending = mode === 'pending';
  const ttl = formatRemainingTtl(row.expiresAt, row.status);
  const settled = rowStatus(row.status);
  return {
    id: row.id,
    title: row.title,
    meta: `${row.storeName ?? '全企业'} · ${row.requestedByName}发起`,
    roleCode: row.agentCode,
    actorName: row.agentName,
    metric: pointsLabel(row.level, row.estimatedCreditPoints),
    state: pending ? ttl.label : settled.label,
    tone: pending ? (ttl.urgent ? 'urgent' : 'muted') : settled.tone,
    action: row.canDecide && row.status === 'PENDING' ? '立即审批' : '查看详情',
    onOpen: () => onOpen(row),
  };
}

/** 审批队列：搜索、门店与状态筛选，空列表不保留表头 */
export function ApprovalsTableSection(props: ApprovalsTableSectionProps) {
  const rows = props.items.map((item) => toRow(item, props.mode, props.onOpenDetail));
  const blank = queueBlank(props);
  return (
    <div className="flex flex-col gap-3">
      <ApprovalQueue
        label="审批记录列表"
        headers={['审批事项', '数字员工', '等级 / 积分', props.mode === 'pending' ? '剩余有效期' : '状态', '操作']}
        loading={props.loading}
        blank={blank?.text}
        blankDescription={blank?.description}
        blankIcon={blank?.icon}
        blankTone={blank?.tone}
        blankPlain={blank?.plain}
        rows={rows}
        toolbar={
          <>
            <div className="ops-search">
              <TextInput
                aria-label="搜索审批"
                name="approval-search"
                autoComplete="off"
                placeholder="搜索操作标题或摘要…"
                controlSize="md"
                prefixIcon={<Search className="h-3.5 w-3.5" aria-hidden="true" />}
                value={props.keyword}
                onChange={(event) => props.onKeywordChange(event.target.value)}
              />
            </div>
            {props.isMultiStore && props.isOwner ? (
              <div className="ops-select">
                <SelectInput
                  aria-label="所属门店"
                  name="approval-store"
                  controlSize="md"
                  value={props.selectedStoreId}
                  onValueChange={(value) => props.onStoreChange(value as StoreId | '')}
                  options={[{ value: '', label: '全部门店' }, ...props.stores.map((store) => ({ value: store.id, label: store.name }))]}
                />
              </div>
            ) : null}
            {props.mode === 'pending' ? null : (
              <div className="ops-select">
                <SelectInput
                  aria-label="审批状态"
                  name="approval-status"
                  controlSize="md"
                  value={props.selectedStatus}
                  onValueChange={(value) => props.onStatusChange(value as HitlApprovalStatus | '')}
                  options={[
                    { value: '', label: '全部状态' },
                    { value: 'PENDING', label: '待审批' },
                    { value: 'APPROVED', label: '已通过' },
                    { value: 'APPROVED_WITH_EDITS', label: '已微调通过' },
                    { value: 'REJECTED', label: '已驳回' },
                    { value: 'EXPIRED', label: '已超时' },
                    { value: 'CANCELLED', label: '已取消' },
                  ]}
                />
              </div>
            )}
            <Button type="button" variant="secondary" onClick={props.onRefresh} disabled={props.loading}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              刷新
            </Button>
          </>
        }
      />
      {props.total > props.pageSize ? (
        <QueuePager page={props.page} pageSize={props.pageSize} total={props.total} onPageChange={props.onPageChange} />
      ) : null}

      {!props.loading && !props.error && props.items.length === 0 && !props.keyword && !props.selectedStatus && !props.selectedStoreId ? (
        <div className="mt-6 flex flex-col gap-5">
          <Divider />
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <Icon tone="brand">
                <ShieldCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </Icon>
              <Text size="body" weight="semibold">分级风控护栏</Text>
              <Text size="label" tone="muted">· 关键决定始终由你拍板</Text>
            </div>
            <Text size="label" tone="subtle">风控护栏运行中</Text>
          </div>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Text size="label" tone="brand" mono weight="medium">01 · 自动执行</Text>
              <Text size="body" weight="semibold">日常查数与草稿</Text>
              <Text as="p" size="label" tone="muted" className="leading-relaxed">
                数据体检、竞品雷达、合规初检与文案草稿自动完成，不打扰你。
              </Text>
            </div>
            <div className="flex flex-col gap-1.5">
              <Text size="label" tone="warning" mono weight="medium">02 · 必须审批</Text>
              <Text size="body" weight="semibold">对外发布与群发</Text>
              <Text as="p" size="label" tone="muted" className="leading-relaxed">
                公域发稿、企微客户群发、名片公开上线等对外动作，必须在此一键放行。
              </Text>
            </div>
            <div className="flex flex-col gap-1.5">
              <Text size="label" tone="warning" mono weight="medium">03 · 人工接管</Text>
              <Text size="body" weight="semibold">底价与敏感外呼</Text>
              <Text as="p" size="label" tone="muted" className="leading-relaxed">
                涉及底价承诺、批量外呼或高额消耗时自动拦截并通知老板确认。
              </Text>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function QueuePager(props: { readonly page: number; readonly pageSize: number; readonly total: number; readonly onPageChange: (page: number) => void }) {
  return <Pagination page={props.page} pageSize={props.pageSize} total={props.total} onPageChange={props.onPageChange} />;
}
