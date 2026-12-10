import type { ProgressiveTrustViewDto, StoreId } from '@lingshu/shared';
import { AlertDialog, DataTable, StatusBadge, Switch, Text, toast, type DataTableColumn } from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import { merchantAgentApi } from '../../api/agent-api';

export interface ProgressiveTrustTabProps {
  readonly isMultiStore: boolean;
  readonly currentStoreId: StoreId | null;
}

/** 自动授权规则 Tab：管理门店级 L2 渐进授权升级与一键撤回 */
export function ProgressiveTrustTab({ isMultiStore, currentStoreId }: ProgressiveTrustTabProps) {
  const [items, setItems] = useState<ProgressiveTrustViewDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [confirmEnable, setConfirmEnable] = useState<ProgressiveTrustViewDto | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await merchantAgentApi.listProgressiveTrust();
      setItems(res.items);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载自动授权规则失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRules();
  }, [loadRules, currentStoreId]);

  async function applyToggle(row: ProgressiveTrustViewDto, nextUpgraded: boolean) {
    setBusyId(row.id);
    try {
      await merchantAgentApi.setProgressiveTrust({
        storeId: (row.storeId as StoreId | null) ?? undefined,
        agentCode: row.agentCode ?? 'orchestrator',
        actionType: row.actionType,
        upgradedToAuto: nextUpgraded,
      });
      setItems((prev) =>
        prev.map((item) => (item.id === row.id ? { ...item, upgradedToAuto: nextUpgraded } : item)),
      );
      toast.success(nextUpgraded ? '已开启同类操作自动执行' : '已撤回自动执行，恢复人工确认');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新自动授权规则失败');
    } finally {
      setBusyId(null);
      setConfirmEnable(null);
    }
  }

  const columns: DataTableColumn<ProgressiveTrustViewDto>[] = [
    {
      key: 'agentName',
      header: '数字员工',
      cell: (row) => <Text size="label" weight="medium">{row.agentName}</Text>,
    },
    {
      key: 'actionLabel',
      header: '业务动作',
      cell: (row) => <Text size="label">{row.actionLabel}</Text>,
    },
    ...(isMultiStore
      ? [
          {
            key: 'storeName',
            header: '生效门店',
            cell: (row: ProgressiveTrustViewDto) => <Text size="label">{row.storeName ?? '全企业'}</Text>,
          } satisfies DataTableColumn<ProgressiveTrustViewDto>,
        ]
      : []),
    {
      key: 'count',
      header: '连续原样通过次数',
      align: 'right',
      numeric: true,
      cell: (row) => (
        <Text size="label" mono>
          {row.consecutiveApprovedCount} 次
        </Text>
      ),
    },
    {
      key: 'status',
      header: '当前模式',
      cell: (row) => (
        <StatusBadge tone={row.upgradedToAuto ? 'green' : 'gray'}>
          {row.upgradedToAuto ? 'L1 自动执行' : 'L2 人工确认'}
        </StatusBadge>
      ),
    },
    {
      key: 'toggle',
      header: '自动执行',
      align: 'right',
      sticky: 'right',
      cell: (row) => (
        <Switch
          aria-label={`切换 ${row.agentName} ${row.actionLabel} 自动执行`}
          checked={row.upgradedToAuto}
          disabled={busyId === row.id}
          onCheckedChange={(checked) => {
            if (checked) {
              setConfirmEnable(row);
            } else {
              void applyToggle(row, false);
            }
          }}
        />
      ),
    },
  ];

  return (
    <>
      <DataTable
        label="自动授权规则列表"
        columns={columns}
        rows={items}
        getRowKey={(row) => row.id}
        loading={loading}
        emptyText="暂无自动授权记录（同类 L2 操作连续 5 次原样批准后可开启自动执行）"
      />

      <AlertDialog
        open={Boolean(confirmEnable)}
        onOpenChange={(open) => {
          if (!open) setConfirmEnable(null);
        }}
        title="开启同类操作自动执行？"
        description={`开启后，「${confirmEnable?.agentName ?? ''}」执行「${confirmEnable?.actionLabel ?? ''}」时将不再弹窗等待人工确认，您可随时在此关闭撤回。`}
        confirmLabel="确认开启自动执行"
        loading={Boolean(busyId)}
        onConfirm={() => {
          if (confirmEnable) void applyToggle(confirmEnable, true);
        }}
      />
    </>
  );
}
