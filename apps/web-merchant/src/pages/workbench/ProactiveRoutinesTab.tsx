import {
  ROUTINE_RUN_STATUS_LABELS,
  ROUTINE_STATUS_LABELS,
  ROUTINE_TYPE_LABELS,
  formatChinaShortDateTime,
  hasPermission,
  type CreateProactiveRoutineInput,
  type ProactiveRoutineDto,
  type ProactiveRoutineId,
  type ProactiveRoutineRunDto,
  type RoutineType,
  type StoreId,
  type UpdateProactiveRoutineInput,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  EmptyState,
  SegmentedControl,
  StatusBadge,
  Surface,
  Switch,
  Text,
  toast,
} from '@lingshu/ui';
import { Plus, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { merchantAgentApi } from '../../api/agent-api';
import type { MerchantRole, StoreSummary } from '../../session/merchant-session';
import { ProactiveRoutineForm } from './ProactiveRoutineForm';

export interface ProactiveRoutinesTabProps {
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
  readonly stores: readonly StoreSummary[];
  readonly currentStoreId: StoreId | null;
  readonly onAskOrchestratorSetup: () => void;
  readonly onChanged?: () => void;
}

function statusBadgeTone(
  status: ProactiveRoutineDto['status'],
): 'green' | 'gray' | 'orange' | 'red' {
  if (status === 'ACTIVE') return 'green';
  if (status === 'PAUSED_MANUAL') return 'gray';
  if (status === 'PAUSED_ERROR') return 'red';
  return 'orange';
}

/** 居中弹窗「管家设置 → 主动托管」第 4 Tab（列表 ↔ 新建/编辑表单原地切换、最近 5 次执行记录、AlertDialog 删除） */
export function ProactiveRoutinesTab({
  role,
  isSingleStore,
  stores,
  currentStoreId,
  onAskOrchestratorSetup,
  onChanged,
}: ProactiveRoutinesTabProps) {
  const [scopeFilter, setScopeFilter] = useState<'ALL' | 'TEAM' | 'MINE'>('ALL');
  const [items, setItems] = useState<ProactiveRoutineDto[]>([]);
  const [reachWindow, setReachWindow] = useState({ startHm: '08:30', endHm: '20:00' });
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'LIST' | 'FORM'>('LIST');
  const [editingRoutine, setEditingRoutine] = useState<ProactiveRoutineDto | null>(null);
  const [createType, setCreateType] = useState<RoutineType>('BUSINESS_BRIEF');
  const [saving, setSaving] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [deletingTarget, setDeletingTarget] = useState<ProactiveRoutineDto | null>(null);
  const [expandedRunsId, setExpandedRunsId] = useState<ProactiveRoutineId | null>(null);
  const [runsById, setRunsById] = useState<Record<string, ProactiveRoutineRunDto[]>>({});
  const [runningTestId, setRunningTestId] = useState<ProactiveRoutineId | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await merchantAgentApi.listRoutines(scopeFilter);
      setItems(res.items);
      setReachWindow(res.reachWindow);
    } catch {
      toast.error('加载主动托管列表失败');
    } finally {
      setLoading(false);
    }
  }, [scopeFilter]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function handleToggle(routine: ProactiveRoutineDto, checked: boolean) {
    try {
      if (checked) {
        await merchantAgentApi.resumeRoutine(routine.id);
        toast.success(`已启用「${routine.name}」`);
      } else {
        await merchantAgentApi.pauseRoutine(routine.id);
        toast.success(`已暂停「${routine.name}」`);
      }
      await loadList();
      onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换状态失败');
    }
  }

  async function handleTestRun(routine: ProactiveRoutineDto) {
    setRunningTestId(routine.id);
    try {
      const res = await merchantAgentApi.testRunRoutine(routine.id);
      if (res.mode === 'ASYNC_DISPATCHED') {
        toast.info(res.summaryText || '已提交至 AI 总管家后台试跑，完成后将自动投递至「管家播报」');
      } else {
        toast.success(res.summaryText);
      }
      if (expandedRunsId === routine.id) {
        const runsRes = await merchantAgentApi.listRoutineRuns(routine.id, 5);
        setRunsById((prev) => ({ ...prev, [routine.id]: runsRes.items }));
      }
      onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '试跑失败，请稍后重试');
    } finally {
      setRunningTestId(null);
    }
  }

  async function handleExpandRuns(routineId: ProactiveRoutineId) {
    if (expandedRunsId === routineId) {
      setExpandedRunsId(null);
      return;
    }
    setExpandedRunsId(routineId);
    try {
      const res = await merchantAgentApi.listRoutineRuns(routineId, 5);
      setRunsById((prev) => ({ ...prev, [routineId]: res.items }));
    } catch {
      toast.error('加载执行记录失败');
    }
  }

  async function handleCreate(input: CreateProactiveRoutineInput) {
    setSaving(true);
    setDuplicateWarning(null);
    try {
      const res = await merchantAgentApi.createRoutine(input);
      if (res.adjustedQuietHint) {
        toast.info(res.adjustedQuietHint);
      } else {
        toast.success(`已创建并启用「${res.routine.name}」`);
      }
      setViewMode('LIST');
      setEditingRoutine(null);
      await loadList();
      onChanged?.();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'ROUTINE_DUPLICATE_PROBE') {
        setDuplicateWarning(err instanceof Error ? err.message : '当前范围已存在同类巡检，建议直接编辑原配置');
      } else {
        toast.error(err instanceof Error ? err.message : '创建失败');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdate(routineId: ProactiveRoutineId, input: UpdateProactiveRoutineInput) {
    setSaving(true);
    try {
      const res = await merchantAgentApi.updateRoutine(routineId, input);
      if (res.adjustedQuietHint) {
        toast.info(res.adjustedQuietHint);
      } else {
        toast.success(`已更新「${res.routine.name}」`);
      }
      setViewMode('LIST');
      setEditingRoutine(null);
      await loadList();
      onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新失败');
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deletingTarget) return;
    try {
      await merchantAgentApi.deleteRoutine(deletingTarget.id);
      toast.success(`已删除「${deletingTarget.name}」`);
      setDeletingTarget(null);
      await loadList();
      onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    }
  }

  if (viewMode === 'FORM') {
    return (
      <ProactiveRoutineForm
        role={role}
        isSingleStore={isSingleStore}
        stores={stores}
        currentStoreId={currentStoreId}
        reachWindow={reachWindow}
        editingRoutine={editingRoutine}
        initialType={createType}
        saving={saving}
        duplicateWarning={duplicateWarning}
        onCancel={() => {
          setViewMode('LIST');
          setEditingRoutine(null);
          setCreateType('BUSINESS_BRIEF');
          setDuplicateWarning(null);
        }}
        onSubmitCreate={handleCreate}
        onSubmitUpdate={handleUpdate}
      />
    );
  }

  const showTeamFilter = !isSingleStore && role !== 'store_operator';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {showTeamFilter ? (
          <SegmentedControl
            aria-label="筛选主动托管范围"
            value={scopeFilter}
            onValueChange={(v) => setScopeFilter(v as 'ALL' | 'TEAM' | 'MINE')}
            options={[
              { value: 'ALL', label: '全部' },
              { value: 'TEAM', label: '团队托管' },
              { value: 'MINE', label: '我的托管' },
            ]}
          />
        ) : (
          <Text size="label" tone="muted">
            触达时段 <Text size="label" mono>{reachWindow.startHm}–{reachWindow.endHm}</Text>（东八区）
          </Text>
        )}

        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={onAskOrchestratorSetup}>
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            让总管家代配
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => {
              setEditingRoutine(null);
              setCreateType('BUSINESS_BRIEF');
              setDuplicateWarning(null);
              setViewMode('FORM');
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            新建托管
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="py-8 text-center">
          <Text size="body" tone="muted">
            正在加载主动托管任务…
          </Text>
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="还没有配置主动托管任务"
          description="你可以直接新建，或告诉总管家你的巡检与汇报节奏，结果将按时送达「管家播报」。"
          action={
            <div className="flex flex-col items-center gap-3">
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setEditingRoutine(null);
                    setCreateType('BUSINESS_BRIEF');
                    setViewMode('FORM');
                  }}
                >
                  新建托管任务
                </Button>
                <Button type="button" variant="secondary" size="sm" onClick={onAskOrchestratorSetup}>
                  让总管家帮我建一个
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {(
                  [
                    { type: 'BUSINESS_BRIEF' as const, label: '每周一经营周报' },
                    ...(hasPermission(role, 'billing.view')
                      ? [{ type: 'CREDIT_LOW_ALERT' as const, label: '积分低水位预警' }]
                      : []),
                    { type: 'APPROVAL_EXPIRY_ALERT' as const, label: '审批临期提醒' },
                  ] as const
                ).map((chip) => (
                  <Button
                    key={chip.type}
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setEditingRoutine(null);
                      setCreateType(chip.type);
                      setViewMode('FORM');
                    }}
                  >
                    {chip.label}
                  </Button>
                ))}
              </div>
            </div>
          }
        />
      ) : (
        <div className="space-y-2.5">
          {items.map((r) => {
            const isPausedError =
              r.status === 'PAUSED_INSUFFICIENT_CREDITS' ||
              r.status === 'PAUSED_ERROR' ||
              r.status === 'PAUSED_PERMISSION_REVOKED';
            const runs = runsById[r.id] ?? [];
            const expanded = expandedRunsId === r.id;

            return (
              <Surface key={r.id} tone="plain" border="outline" radius="lg" padding="md">
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Text size="body" weight="semibold">
                          {r.name}
                        </Text>
                        <StatusBadge tone={statusBadgeTone(r.status)}>
                          {ROUTINE_STATUS_LABELS[r.status]}
                        </StatusBadge>
                        {!isSingleStore && r.storeName ? (
                          <Text size="label" tone="muted">
                            {r.storeName}
                          </Text>
                        ) : null}
                      </div>
                      <Text size="label" tone="muted">
                        {ROUTINE_TYPE_LABELS[r.routineType]} · {r.ruleSummaryZh}
                        {r.nextRunAt ? (
                          <>
                            {' · '}下次执行{' '}
                            <Text size="label" mono>
                              {formatChinaShortDateTime(r.nextRunAt)}
                            </Text>
                          </>
                        ) : null}
                      </Text>
                      {r.statusReason ? (
                        <Text size="label" tone="warning">
                          {r.statusReason}
                        </Text>
                      ) : null}
                    </div>

                    {r.canManage ? (
                      <div className="flex items-center gap-2">
                        {isPausedError ? (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            onClick={() => void handleToggle(r, true)}
                          >
                            重新启用
                          </Button>
                        ) : (
                          <Switch
                            aria-label={`启停托管任务 ${r.name}`}
                            checked={r.status === 'ACTIVE'}
                            onCheckedChange={(checked) => void handleToggle(r, checked)}
                          />
                        )}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {r.canManage ? (
                      <>
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() => {
                            setEditingRoutine(r);
                            setViewMode('FORM');
                          }}
                        >
                          编辑
                        </Button>
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          disabled={runningTestId === r.id}
                          onClick={() => void handleTestRun(r)}
                        >
                          {runningTestId === r.id ? '试跑中…' : '试跑'}
                        </Button>
                      </>
                    ) : null}
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      onClick={() => void handleExpandRuns(r.id)}
                    >
                      {expanded ? '收起记录' : '最近记录'}
                    </Button>
                    {r.canManage ? (
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        onClick={() => setDeletingTarget(r)}
                      >
                        删除
                      </Button>
                    ) : null}
                  </div>

                  {expanded ? (
                    <Surface tone="subtle" radius="md" padding="sm">
                      {runs.length === 0 ? (
                        <Text size="label" tone="muted">
                          暂无执行记录
                        </Text>
                      ) : (
                        <div className="space-y-1.5">
                          {runs.map((run) => (
                            <div
                              key={run.id}
                              className="flex flex-wrap items-center justify-between gap-2"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <Text size="label" mono>
                                  {formatChinaShortDateTime(run.createdAt)}
                                </Text>
                                <StatusBadge
                                  tone={
                                    run.status === 'SUCCEEDED'
                                      ? 'green'
                                      : run.status === 'FAILED'
                                        ? 'red'
                                        : 'gray'
                                  }
                                >
                                  {ROUTINE_RUN_STATUS_LABELS[run.status]}
                                </StatusBadge>
                                <Text size="label" tone="muted">
                                  {run.summaryText ?? run.errorMessage ?? '已完成'}
                                </Text>
                              </div>
                              <Text size="label" mono tone="muted">
                                {run.consumedPoints} 点
                              </Text>
                            </div>
                          ))}
                        </div>
                      )}
                    </Surface>
                  ) : null}
                </div>
              </Surface>
            );
          })}
        </div>
      )}

      <AlertDialog
        open={Boolean(deletingTarget)}
        onOpenChange={(open) => {
          if (!open) setDeletingTarget(null);
        }}
        title="确认删除主动托管任务"
        description={
          deletingTarget
            ? `删除「${deletingTarget.name}」后将立即停止后续定时执行与预警巡检，历史播报与执行记录仍会保留。`
            : ''
        }
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
