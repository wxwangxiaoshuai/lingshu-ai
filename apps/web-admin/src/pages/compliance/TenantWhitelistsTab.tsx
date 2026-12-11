import { useCallback, useEffect, useState } from 'react';
import { TenantIdSchema } from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  Pagination,
  StatusBadge,
  Switch,
  Text,
  TextInput,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import {
  adminComplianceApi,
  type ComplianceWordEntryDto,
} from '../../api/compliance-api';
import { QualificationPreviewModal } from './QualificationPreviewModal';
import { RevokeWhitelistModal } from './RevokeWhitelistModal';
import { resolveWhitelistStatus } from './whitelist-status';

function formatDate(iso: string | null): string {
  if (!iso) return '长期有效';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('zh-CN');
}

export function TenantWhitelistsTab() {
  const [tenantInput, setTenantInput] = useState('');
  const [appliedTenantId, setAppliedTenantId] = useState<string | undefined>();
  const [tenantError, setTenantError] = useState<string | undefined>();
  const [expiredOnly, setExpiredOnly] = useState(false);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [rows, setRows] = useState<readonly ComplianceWordEntryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const [previewTarget, setPreviewTarget] = useState<ComplianceWordEntryDto | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ComplianceWordEntryDto | null>(null);

  const loadWhitelists = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const res = await adminComplianceApi.listTenantWhitelists({
        page,
        pageSize,
        tenantId: appliedTenantId,
        expiredOnly,
      });
      setRows(res.items);
      setTotal(res.pagination.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载租户白名单失败');
      handleAdminApiError(err);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, appliedTenantId, expiredOnly]);

  useEffect(() => {
    void loadWhitelists();
  }, [loadWhitelists]);

  const handleSearchTenant = () => {
    const trimmed = tenantInput.trim();
    if (!trimmed) {
      setTenantError(undefined);
      setAppliedTenantId(undefined);
      setPage(1);
      return;
    }
    // DR-06：非空先用 TenantIdSchema 预检，避免直接触发后端 422
    const parsed = TenantIdSchema.safeParse(trimmed);
    if (!parsed.success) {
      setTenantError('请输入完整租户 ID（格式如 tn_01j…）');
      return;
    }
    setTenantError(undefined);
    setAppliedTenantId(parsed.data);
    setPage(1);
  };

  const columns: readonly DataTableColumn<ComplianceWordEntryDto>[] = [
    {
      key: 'tenantId',
      header: '租户 ID',
      sticky: 'left',
      cell: (r) => (
        <Text size="label" mono>
          {r.tenantId ?? '—'}
        </Text>
      ),
    },
    {
      key: 'word',
      header: '白名单词',
      cell: (r) => (
        <Text size="body" weight="medium">
          {r.word}
        </Text>
      ),
    },
    {
      key: 'qualificationNote',
      header: '资质说明',
      cell: (r) => (
        <Text
          size="label"
          tone="muted"
          className="block max-w-[240px] truncate"
          title={r.qualificationNote ?? undefined}
        >
          {r.qualificationNote ?? '—'}
        </Text>
      ),
    },
    {
      key: 'qualificationFile',
      header: '资质凭证',
      cell: (r) =>
        r.qualificationFileId ? (
          <Button variant="text" size="sm" onClick={() => setPreviewTarget(r)}>
            查看凭证
          </Button>
        ) : (
          <Text size="label" tone="muted">
            未上传
          </Text>
        ),
    },
    {
      key: 'expiresAt',
      header: '有效期至',
      cell: (r) => (
        <Text size="label" mono tone="muted">
          {formatDate(r.expiresAt)}
        </Text>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (r) => {
        const status = resolveWhitelistStatus(r);
        if (status === 'revoked') {
          return <StatusBadge tone="gray">已停用/已撤回</StatusBadge>;
        }
        if (status === 'expired') {
          return <StatusBadge tone="red">已过期</StatusBadge>;
        }
        return <StatusBadge tone="green">生效中</StatusBadge>;
      },
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      align: 'right',
      cell: (r) =>
        r.isActive ? (
          <Button variant="danger-outline" size="sm" onClick={() => setRevokeTarget(r)}>
            撤回
          </Button>
        ) : (
          <Text size="label" tone="muted">
            已撤回
          </Text>
        ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-64">
            <FormField label="按租户 ID 精确筛选" error={tenantError}>
              {(c) => (
                <TextInput
                  {...c}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="输入完整租户 ID（如 tn_…）"
                  value={tenantInput}
                  onChange={(e) => setTenantInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSearchTenant();
                  }}
                />
              )}
            </FormField>
          </div>
          <Button type="button" variant="primary" onClick={handleSearchTenant}>
            查询
          </Button>
        </div>

        <Switch
          checked={expiredOnly}
          onCheckedChange={(checked) => {
            setExpiredOnly(checked);
            setPage(1);
          }}
          label="仅看已过期白名单"
        />
      </div>

      {!loading && !error && rows.length === 0 ? (
        <EmptyState
          title="暂无符合条件的租户持证白名单"
          description="商家提交的持证白名单申请将汇总在此供平台风控巡检。"
        />
      ) : (
        <>
          <DataTable
            label="租户白名单巡检列表"
            columns={columns}
            rows={rows}
            getRowKey={(r) => r.id}
            loading={loading}
            error={error}
            onRetry={() => void loadWhitelists()}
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

      <QualificationPreviewModal
        open={previewTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewTarget(null);
        }}
        entryId={previewTarget?.id ?? null}
        wordLabel={previewTarget?.word ?? ''}
      />

      <RevokeWhitelistModal
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        target={revokeTarget}
        onRevoked={loadWhitelists}
      />
    </div>
  );
}
