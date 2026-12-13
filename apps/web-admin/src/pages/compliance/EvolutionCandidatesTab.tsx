import { useCallback, useEffect, useState } from 'react';
import {
  REWRITE_CANDIDATE_SOURCE_LABELS,
  REWRITE_CANDIDATE_STATUS_LABELS,
  REWRITE_CANDIDATE_STATUSES,
  type RewriteCandidateStatus,
} from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  Modal,
  Pagination,
  SegmentedControl,
  SplitCompareLayout,
  StatusBadge,
  Tag,
  Text,
  Textarea,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import {
  adminComplianceApi,
  type EvolutionCandidateDto,
} from '../../api/compliance-api';

const STATUS_OPTIONS = REWRITE_CANDIDATE_STATUSES.map((s) => ({
  value: s,
  label: REWRITE_CANDIDATE_STATUS_LABELS[s],
}));

function formatAcceptRate(accepted: number, rejected: number): string {
  const total = accepted + rejected;
  if (total === 0) return '—';
  return `${((accepted / total) * 100).toFixed(1)}%`;
}

export function EvolutionCandidatesTab() {
  const [status, setStatus] = useState<RewriteCandidateStatus>('CANDIDATE');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [rows, setRows] = useState<readonly EvolutionCandidateDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const [decisionTarget, setDecisionTarget] = useState<{
    row: EvolutionCandidateDto;
    action: 'PROMOTE' | 'REJECT';
  } | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadCandidates = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const res = await adminComplianceApi.listEvolutionCandidates({ page, pageSize, status });
      setRows(res.items);
      setTotal(res.pagination.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载进化候选列表失败');
      handleAdminApiError(err);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, status]);

  useEffect(() => {
    void loadCandidates();
  }, [loadCandidates]);

  const handleConfirmDecision = async () => {
    if (!decisionTarget) return;
    setSubmitting(true);
    try {
      await adminComplianceApi.decideEvolutionCandidate(decisionTarget.row.id, {
        action: decisionTarget.action,
        reason: reason.trim() || undefined,
      });
      toast.success(
        decisionTarget.action === 'PROMOTE'
          ? '已采纳晋升至平台静态改写库并热刷新'
          : '已驳回该候选替换词',
      );
      setDecisionTarget(null);
      setReason('');
      await loadCandidates();
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const columns: readonly DataTableColumn<EvolutionCandidateDto>[] = [
    {
      key: 'pair',
      header: '原敏感词 → 候选替换词',
      sticky: 'left',
      cell: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Tag tone="red">{r.normalizedWord}</Tag>
          <Text size="label" tone="muted">
            →
          </Text>
          <Tag tone="green">{r.candidateReplacement}</Tag>
        </div>
      ),
    },
    {
      key: 'source',
      header: '来源',
      cell: (r) => <Tag tone="gray">{REWRITE_CANDIDATE_SOURCE_LABELS[r.source]}</Tag>,
    },
    {
      key: 'acceptRate',
      header: '采纳率（采纳/拒绝）',
      numeric: true,
      cell: (r) => (
        <div className="space-y-0.5">
          <Text as="div" size="body" mono weight="medium">
            {formatAcceptRate(r.acceptedCount, r.rejectedCount)}
          </Text>
          <Text as="div" size="label" mono tone="muted">
            {r.acceptedCount} / {r.rejectedCount}
          </Text>
        </div>
      ),
    },
    {
      key: 'wilson',
      header: 'Wilson 置信分',
      numeric: true,
      cell: (r) => (
        <Text size="body" mono>
          {(r.wilsonScoreBps / 100).toFixed(2)}%
        </Text>
      ),
    },
    {
      key: 'tenants',
      header: '覆盖租户数',
      numeric: true,
      cell: (r) => (
        <Text size="body" mono>
          {String(r.distinctTenantCount)}
        </Text>
      ),
    },
    {
      key: 'decisionReason',
      header: '决策说明',
      cell: (r) => (
        <Text
          size="label"
          tone="muted"
          className="block max-w-[220px] truncate"
          title={r.decisionReason ?? undefined}
        >
          {r.decisionReason ?? '—'}
        </Text>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (r) => (
        <StatusBadge
          tone={
            r.status === 'ACTIVE'
              ? 'green'
              : r.status === 'REJECTED'
                ? 'red'
                : r.status === 'CANDIDATE'
                  ? 'blue'
                  : 'gray'
          }
        >
          {REWRITE_CANDIDATE_STATUS_LABELS[r.status]}
        </StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      align: 'right',
      cell: (r) =>
        r.status === 'CANDIDATE' ? (
          <div className="flex items-center justify-end gap-1.5">
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                setReason('');
                setDecisionTarget({ row: r, action: 'PROMOTE' });
              }}
            >
              采纳晋升
            </Button>
            <Button
              type="button"
              variant="danger-outline"
              size="sm"
              onClick={() => {
                setReason('');
                setDecisionTarget({ row: r, action: 'REJECT' });
              }}
            >
              驳回
            </Button>
          </div>
        ) : (
          <Text size="label" tone="muted">
            已处理
          </Text>
        ),
    },
  ];

  const isPromote = decisionTarget?.action === 'PROMOTE';

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <SegmentedControl
          aria-label="按进化候选状态筛选"
          value={status}
          onValueChange={(next) => {
            setStatus(next);
            setPage(1);
          }}
          options={STATUS_OPTIONS}
        />
      </div>

      {!loading && !error && rows.length === 0 ? (
        <EmptyState
          title={
            status === 'CANDIDATE'
              ? '暂无待审批的改写进化候选'
              : `暂无「${REWRITE_CANDIDATE_STATUS_LABELS[status]}」状态的进化候选`
          }
          description="跨租户高采纳率的改写建议经脱敏聚合后将自动进入待审批池。"
        />
      ) : (
        <>
          <DataTable
            label="改写进化候选审批列表"
            columns={columns}
            rows={rows}
            getRowKey={(r) => r.id}
            loading={loading}
            error={error}
            onRetry={() => void loadCandidates()}
          />
          <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={setPage}
            onPageSizeChange={(nextSize) => {
              setPageSize(nextSize);
              setPage(1);
            }}
          />
        </>
      )}

      <Modal
        open={decisionTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDecisionTarget(null);
        }}
        size="md"
        title={isPromote ? '确认采纳并晋升为平台静态替换词？' : '确认驳回该改写进化候选？'}
        description={
          decisionTarget
            ? isPromote
              ? `「${decisionTarget.row.normalizedWord}」→「${decisionTarget.row.candidateReplacement}」晋升后将立即生效，优先通过静态规则完成低成本替换。`
              : `驳回「${decisionTarget.row.normalizedWord}」→「${decisionTarget.row.candidateReplacement}」后，该候选不再向全平台推广。`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setDecisionTarget(null)}
              disabled={submitting}
            >
              取消
            </Button>
            <Button
              variant={isPromote ? 'primary' : 'danger'}
              loading={submitting}
              onClick={() => void handleConfirmDecision()}
            >
              {isPromote ? '采纳晋升' : '确认驳回'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {decisionTarget ? (
            <SplitCompareLayout
              left={{
                title: '原风险词',
                badge: <Tag tone="red">待替换</Tag>,
                content: (
                  <div className="space-y-1">
                    <Text as="p" size="section" weight="semibold">
                      {decisionTarget.row.normalizedWord}
                    </Text>
                    <Text as="p" size="label" tone="muted">
                      跨租户采纳 {decisionTarget.row.acceptedCount} 次（覆盖 {decisionTarget.row.distinctTenantCount} 家租户）
                    </Text>
                  </div>
                ),
              }}
              right={{
                title: '建议安全替换词',
                badge: <Tag tone="green">{isPromote ? '拟晋升静态词' : '拟驳回'}</Tag>,
                content: (
                  <div className="space-y-1">
                    <Text as="p" size="section" weight="semibold" tone="brand">
                      {decisionTarget.row.candidateReplacement}
                    </Text>
                    <Text as="p" size="label" tone="muted">
                      {isPromote ? '晋升后优先通过静态规则低成本替换' : '驳回后不再向全平台推广该建议'}
                    </Text>
                  </div>
                ),
              }}
            />
          ) : null}
          <FormField label="审批理由（可选，最多 300 字）">
            {(c) => (
              <Textarea
                {...c}
                rows={3}
                maxLength={300}
                placeholder={isPromote ? '例如：通用表达准确自然，适合全平台静态替换' : '例如：语义存在行业局限，不适合全平台推广'}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
          </FormField>
        </div>
      </Modal>
    </div>
  );
}
