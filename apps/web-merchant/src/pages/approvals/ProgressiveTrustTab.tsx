import type { ProgressiveTrustViewDto, StoreId } from '@lingshu/shared';
import { AlertDialog, ApprovalQueue, Button, toast, type ApprovalRuleRowData } from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import { merchantAgentApi } from '../../api/agent-api';

export interface ProgressiveTrustTabProps {
  readonly currentStoreId: StoreId | null;
}

/** 自动授权规则：连续原样通过后可开启，关闭即恢复人工确认 */
export function ProgressiveTrustTab({ currentStoreId }: ProgressiveTrustTabProps) {
  const [items, setItems] = useState<ProgressiveTrustViewDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmEnable, setConfirmEnable] = useState<ProgressiveTrustViewDto | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await merchantAgentApi.listProgressiveTrust();
      setItems(res.items);
      setError(null);
    } catch (err) {
      setItems([]);
      setError(err instanceof Error ? err.message : '自动授权规则加载失败，请重新加载。');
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
      setItems((prev) => prev.map((item) => (item.id === row.id ? { ...item, upgradedToAuto: nextUpgraded } : item)));
      toast.success(nextUpgraded ? '已开启同类操作自动执行' : '已撤回自动执行，恢复人工确认');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新自动授权规则失败');
    } finally {
      setBusyId(null);
      setConfirmEnable(null);
    }
  }

  const rules: ApprovalRuleRowData[] = items.map((row) => ({
    id: row.id,
    roleCode: row.agentCode ?? 'orchestrator',
    actorName: row.agentName,
    action: row.actionLabel,
    meta: row.storeName ?? '全企业',
    countLabel: `${row.consecutiveApprovedCount} 次`,
    modeLabel: row.upgradedToAuto ? 'L1 自动执行' : 'L2 人工确认',
    modeTone: row.upgradedToAuto ? 'good' : 'muted',
    enabled: row.upgradedToAuto,
    busy: busyId === row.id,
    onToggle: (checked) => {
      if (checked) setConfirmEnable(row);
      else void applyToggle(row, false);
    },
  }));

  const blank = items.length > 0 ? undefined : loading ? '正在加载自动授权规则…' : error ?? '暂无自动授权记录';

  return (
    <>
      <ApprovalQueue
        label="自动授权规则列表"
        variant="rules"
        headers={['数字员工', '业务动作', '连续原样通过', '当前模式', '自动执行']}
        note="同类操作连续 5 次原样通过后，可按门店开启自动执行。关闭后恢复人工确认。"
        loading={loading}
        blank={blank}
        blankDescription={items.length === 0 && !loading && !error ? '连续原样通过的操作会汇总在这里。' : undefined}
        blankTone={error && !loading ? 'err' : undefined}
        blankPlain={loading && items.length === 0}
        blankAction={error && !loading ? (
          <Button type="button" variant="secondary" onClick={() => void loadRules()}>重新加载</Button>
        ) : null}
        rules={rules}
      />
      <AlertDialog
        open={Boolean(confirmEnable)}
        onOpenChange={(open) => {
          if (!open) setConfirmEnable(null);
        }}
        title="开启同类操作自动执行？"
        description={`${confirmEnable?.storeName ?? '全企业'} · ${confirmEnable?.agentName ?? ''}执行「${confirmEnable?.actionLabel ?? ''}」时将不再等待人工确认，可随时撤回。`}
        confirmLabel="确认开启"
        loading={Boolean(busyId)}
        onConfirm={() => {
          if (confirmEnable) void applyToggle(confirmEnable, true);
        }}
      />
    </>
  );
}
