import {
  PROACTIVE_ROUTINE_LIMITS,
  ROUTINE_RECIPIENT_POLICY_LABELS,
  ROUTINE_SCOPE_LABELS,
  ROUTINE_TYPE_LABELS,
  WEEKDAY_ZH_LABELS,
  getRoutineKindByType,
  hasPermission,
  type CreateProactiveRoutineInput,
  type ProactiveRoutineDto,
  type RoutineCadence,
  type RoutineRecipientPolicy,
  type RoutineScope,
  type RoutineType,
  type StoreId,
  type UpdateProactiveRoutineInput,
} from '@lingshu/shared';
import {
  Button,
  Heading,
  InlineCallout,
  SelectInput,
  Surface,
  Text,
  Textarea,
  TextInput,
} from '@lingshu/ui';
import { ArrowLeft } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MerchantRole, StoreSummary } from '../../session/merchant-session';

export interface ProactiveRoutineFormProps {
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
  readonly stores: readonly StoreSummary[];
  readonly currentStoreId: StoreId | null;
  readonly reachWindow: { readonly startHm: string; readonly endHm: string };
  readonly editingRoutine: ProactiveRoutineDto | null;
  readonly initialType?: RoutineType;
  readonly saving: boolean;
  readonly duplicateWarning?: string | null;
  readonly onCancel: () => void;
  readonly onSubmitCreate: (input: CreateProactiveRoutineInput) => Promise<void>;
  readonly onSubmitUpdate: (routineId: ProactiveRoutineDto['id'], input: UpdateProactiveRoutineInput) => Promise<void>;
}

const SCENARIO_OPTIONS: readonly {
  readonly type: RoutineType;
  readonly desc: string;
}[] = [
  { type: 'BUSINESS_BRIEF', desc: '按自然日/周/月汇总能量点、审批、知识库与桌面端状态' },
  { type: 'CUSTOM_ROUTINE', desc: '用自然语言设定定时汇总、巡检或文案草稿任务' },
  { type: 'CREDIT_LOW_ALERT', desc: '0 积分探针 · 可用能量点低于阈值时及时提醒' },
  { type: 'APPROVAL_EXPIRY_ALERT', desc: '0 积分探针 · 待处理审批临近超时前发出提醒' },
  { type: 'DESKTOP_OFFLINE_ALERT', desc: '0 积分探针 · 触达时段内桌面执行端离线超限提醒' },
];

const TIME_OPTIONS = [
  '08:30',
  '09:00',
  '09:30',
  '10:00',
  '11:00',
  '12:00',
  '14:00',
  '16:00',
  '17:00',
  '18:00',
  '19:00',
  '19:30',
];

const COOLDOWN_OPTIONS = [
  { value: '60', label: '1 小时' },
  { value: '120', label: '2 小时' },
  { value: '240', label: '4 小时' },
  { value: '720', label: '12 小时' },
  { value: '1440', label: '24 小时' },
];

function defaultThresholdByType(type: RoutineType): { value: number; cooldown: number } {
  if (type === 'CREDIT_LOW_ALERT') return { value: 1000, cooldown: 1440 };
  if (type === 'APPROVAL_EXPIRY_ALERT') return { value: 2, cooldown: 240 };
  return { value: 15, cooldown: 120 };
}

function toMinutes(hm: string): number {
  const [h, m] = hm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** 弹窗内原地切换的新建/编辑轻量表单（零 Cron、0 LLM 消耗、单店折叠门店、专员隐藏积分预警） */
export function ProactiveRoutineForm({
  role,
  isSingleStore,
  stores,
  currentStoreId,
  reachWindow,
  editingRoutine,
  initialType,
  saving,
  duplicateWarning,
  onCancel,
  onSubmitCreate,
  onSubmitUpdate,
}: ProactiveRoutineFormProps) {
  const canBilling = hasPermission(role, 'billing.view');
  const isOperator = role === 'store_operator';
  const visibleScenarios = useMemo(
    () => SCENARIO_OPTIONS.filter((s) => s.type !== 'CREDIT_LOW_ALERT' || canBilling),
    [canBilling],
  );

  const startType = editingRoutine?.routineType ?? initialType ?? 'BUSINESS_BRIEF';
  const [routineType, setRoutineType] = useState<RoutineType>(startType);
  const [name, setName] = useState(
    editingRoutine?.name ?? (startType === 'BUSINESS_BRIEF' ? '每周经营周报' : ROUTINE_TYPE_LABELS[startType]),
  );
  const [cadence, setCadence] = useState<RoutineCadence>(
    editingRoutine?.scheduleConfig?.cadence ?? 'WEEKLY',
  );
  const [dayOfWeek, setDayOfWeek] = useState<string>(
    String(editingRoutine?.scheduleConfig?.dayOfWeek ?? 1),
  );
  const [dayOfMonth, setDayOfMonth] = useState<string>(
    String(editingRoutine?.scheduleConfig?.dayOfMonth ?? 1),
  );
  const [timeHm, setTimeHm] = useState(editingRoutine?.scheduleConfig?.timeHm ?? '09:00');
  const [instructionText, setInstructionText] = useState(editingRoutine?.instructionText ?? '');

  const initThreshold = defaultThresholdByType(editingRoutine?.routineType ?? startType);
  const [thresholdValue, setThresholdValue] = useState<string>(
    String(editingRoutine?.thresholdConfig?.thresholdValue ?? initThreshold.value),
  );
  const [cooldownMinutes, setCooldownMinutes] = useState<string>(
    String(editingRoutine?.thresholdConfig?.cooldownMinutes ?? initThreshold.cooldown),
  );

  const [scope, setScope] = useState<RoutineScope>(
    editingRoutine?.scope ?? (isOperator ? 'USER' : isSingleStore || role === 'tenant_owner' ? 'TENANT' : 'STORE'),
  );
  const [storeId, setStoreId] = useState<string>(
    editingRoutine?.storeId ?? currentStoreId ?? stores[0]?.id ?? '',
  );
  const [recipientPolicy, setRecipientPolicy] = useState<RoutineRecipientPolicy>(
    editingRoutine?.recipientPolicy ?? 'CREATOR_ONLY',
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  const kind = getRoutineKindByType(routineType);
  const timeInWindow = useMemo(() => {
    const t = toMinutes(timeHm);
    return t >= toMinutes(reachWindow.startHm) && t <= toMinutes(reachWindow.endHm);
  }, [timeHm, reachWindow]);

  function handleSelectScenario(nextType: RoutineType) {
    setRoutineType(nextType);
    if (!editingRoutine) {
      setName(ROUTINE_TYPE_LABELS[nextType]);
      const def = defaultThresholdByType(nextType);
      setThresholdValue(String(def.value));
      setCooldownMinutes(String(def.cooldown));
    }
  }

  async function handleSubmit() {
    setValidationError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setValidationError('请填写任务名称');
      return;
    }
    if (routineType === 'CUSTOM_ROUTINE' && !instructionText.trim()) {
      setValidationError('请填写自定义周期指令内容');
      return;
    }

    const scheduleConfig =
      kind === 'SCHEDULED'
        ? {
            cadence,
            ...(cadence === 'WEEKLY' ? { dayOfWeek: Number(dayOfWeek) } : {}),
            ...(cadence === 'MONTHLY' ? { dayOfMonth: Number(dayOfMonth) } : {}),
            timeHm,
            ...(routineType === 'BUSINESS_BRIEF' ? { briefPeriod: cadence } : {}),
          }
        : null;

    const parsedThreshold = Number(thresholdValue);
    if (kind === 'THRESHOLD' && (!Number.isInteger(parsedThreshold) || parsedThreshold <= 0)) {
      setValidationError('请填写大于 0 的整数阈值');
      return;
    }

    const thresholdConfig =
      kind === 'THRESHOLD'
        ? {
            thresholdValue: parsedThreshold,
            thresholdUnit:
              routineType === 'CREDIT_LOW_ALERT'
                ? ('POINTS' as const)
                : routineType === 'APPROVAL_EXPIRY_ALERT'
                  ? ('HOURS' as const)
                  : ('MINUTES' as const),
            cooldownMinutes: Math.max(
              PROACTIVE_ROUTINE_LIMITS.MIN_COOLDOWN_MINUTES,
              Number(cooldownMinutes) || 60,
            ),
          }
        : null;

    const effectiveScope: RoutineScope = isOperator ? 'USER' : scope;
    const effectiveStoreId = effectiveScope === 'STORE' ? ((storeId || currentStoreId) as StoreId | null) : null;
    const effectiveRecipient: RoutineRecipientPolicy =
      effectiveScope === 'USER' ? 'CREATOR_ONLY' : recipientPolicy;

    if (editingRoutine) {
      await onSubmitUpdate(editingRoutine.id, {
        name: trimmedName,
        scope: effectiveScope,
        storeId: effectiveStoreId,
        recipientPolicy: effectiveRecipient,
        scheduleConfig,
        thresholdConfig,
        instructionText: routineType === 'CUSTOM_ROUTINE' ? instructionText.trim() : null,
      });
    } else {
      await onSubmitCreate({
        routineType,
        name: trimmedName,
        scope: effectiveScope,
        storeId: effectiveStoreId,
        recipientPolicy: effectiveRecipient,
        scheduleConfig,
        thresholdConfig,
        instructionText: routineType === 'CUSTOM_ROUTINE' ? instructionText.trim() : null,
      });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          返回列表
        </Button>
        <Heading level={3} size="section">
          {editingRoutine ? `编辑托管 · ${editingRoutine.name}` : '新建主动托管任务'}
        </Heading>
      </div>

      {!editingRoutine ? (
        <div className="space-y-2">
          <Text size="label" tone="muted">
            选择场景类型
          </Text>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {visibleScenarios.map((item) => {
              const selected = item.type === routineType;
              return (
                <Surface
                  key={item.type}
                  tone={selected ? 'selected' : 'plain'}
                  border="outline"
                  radius="lg"
                  padding="sm"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <Text size="body" weight="semibold">
                        {ROUTINE_TYPE_LABELS[item.type]}
                      </Text>
                      <Text size="label" tone="muted">
                        {item.desc}
                      </Text>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={selected ? 'primary' : 'secondary'}
                      onClick={() => handleSelectScenario(item.type)}
                    >
                      {selected ? '已选' : '选择'}
                    </Button>
                  </div>
                </Surface>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="space-y-3">
        <div className="space-y-1">
          <Text size="label" tone="muted">
            任务名称
          </Text>
          <TextInput
            name="routineName"
            autoComplete="off"
            aria-label="托管任务名称"
            placeholder="例如：每周一经营周报…"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        {kind === 'SCHEDULED' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Text size="label" tone="muted">
                重复周期
              </Text>
              <SelectInput
                aria-label="重复周期"
                value={cadence}
                onValueChange={(v) => setCadence(v as RoutineCadence)}
                options={[
                  { value: 'DAILY', label: '每天' },
                  { value: 'WEEKLY', label: '每周' },
                  { value: 'MONTHLY', label: '每月（小月自动顺齐）' },
                ]}
              />
            </div>

            {cadence === 'WEEKLY' ? (
              <div className="space-y-1">
                <Text size="label" tone="muted">
                  周几执行
                </Text>
                <SelectInput
                  aria-label="周几执行"
                  value={dayOfWeek}
                  onValueChange={setDayOfWeek}
                  options={Object.entries(WEEKDAY_ZH_LABELS).map(([k, label]) => ({
                    value: k,
                    label,
                  }))}
                />
              </div>
            ) : null}

            {cadence === 'MONTHLY' ? (
              <div className="space-y-1">
                <Text size="label" tone="muted">
                  每月几号
                </Text>
                <SelectInput
                  aria-label="每月几号"
                  value={dayOfMonth}
                  onValueChange={setDayOfMonth}
                  options={Array.from({ length: 31 }, (_, i) => ({
                    value: String(i + 1),
                    label: `${i + 1} 号`,
                  }))}
                />
              </div>
            ) : null}

            <div className="space-y-1">
              <Text size="label" tone="muted">
                东八区时间
              </Text>
              <SelectInput
                aria-label="东八区执行时间"
                value={timeHm}
                onValueChange={setTimeHm}
                options={TIME_OPTIONS.map((t) => ({ value: t, label: t }))}
              />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Text size="label" tone="muted">
                {routineType === 'CREDIT_LOW_ALERT'
                  ? '能量点预警线（点）'
                  : routineType === 'APPROVAL_EXPIRY_ALERT'
                    ? '距超时不足（小时）'
                    : '离线持续超过（分钟）'}
              </Text>
              <TextInput
                name="thresholdValue"
                autoComplete="off"
                aria-label="触发阈值"
                inputMode="numeric"
                value={thresholdValue}
                onChange={(e) => setThresholdValue(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Text size="label" tone="muted">
                同项告警冷却期
              </Text>
              <SelectInput
                aria-label="冷却期"
                value={cooldownMinutes}
                onValueChange={setCooldownMinutes}
                options={COOLDOWN_OPTIONS}
              />
            </div>
          </div>
        )}

        {routineType === 'CUSTOM_ROUTINE' ? (
          <div className="space-y-1">
            <Text size="label" tone="muted">
              托管指令内容（仅执行只读汇总或生成草稿建议）
            </Text>
            <Textarea
              name="instructionText"
              autoComplete="off"
              aria-label="自定义托管指令"
              rows={3}
              maxLength={500}
              placeholder="例如：汇总本周待处理审批并列出优先级跟进清单…"
              value={instructionText}
              onChange={(e) => setInstructionText(e.target.value)}
            />
          </div>
        ) : null}

        {!isOperator && !isSingleStore ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Text size="label" tone="muted">
                适用范围
              </Text>
              <SelectInput
                aria-label="适用范围"
                value={scope}
                onValueChange={(v) => setScope(v as RoutineScope)}
                options={
                  role === 'tenant_owner'
                    ? [
                        { value: 'TENANT', label: ROUTINE_SCOPE_LABELS.TENANT },
                        { value: 'STORE', label: ROUTINE_SCOPE_LABELS.STORE },
                        { value: 'USER', label: ROUTINE_SCOPE_LABELS.USER },
                      ]
                    : [
                        { value: 'STORE', label: ROUTINE_SCOPE_LABELS.STORE },
                        { value: 'USER', label: ROUTINE_SCOPE_LABELS.USER },
                      ]
                }
              />
            </div>

            {scope === 'STORE' ? (
              <div className="space-y-1">
                <Text size="label" tone="muted">
                  目标门店
                </Text>
                <SelectInput
                  aria-label="目标门店"
                  value={storeId}
                  onValueChange={setStoreId}
                  options={stores.map((s) => ({ value: s.id, label: s.name }))}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {!isOperator && scope !== 'USER' ? (
          <div className="space-y-1">
            <Text size="label" tone="muted">
              播报接收人
            </Text>
            <SelectInput
              aria-label="播报接收人"
              value={recipientPolicy}
              onValueChange={(v) => setRecipientPolicy(v as RoutineRecipientPolicy)}
              options={[
                { value: 'CREATOR_ONLY', label: ROUTINE_RECIPIENT_POLICY_LABELS.CREATOR_ONLY },
                { value: 'SCOPE_MANAGERS', label: ROUTINE_RECIPIENT_POLICY_LABELS.SCOPE_MANAGERS },
              ]}
            />
          </div>
        ) : null}

        {kind === 'SCHEDULED' && !timeInWindow ? (
          <InlineCallout tone="warn">
            原定 {timeHm} 超出租户触达时段（{reachWindow.startHm}–{reachWindow.endHm}），保存时将自动调整为 {reachWindow.startHm}。
          </InlineCallout>
        ) : null}

        {duplicateWarning ? <InlineCallout tone="warn">{duplicateWarning}</InlineCallout> : null}
        {validationError ? <InlineCallout tone="error">{validationError}</InlineCallout> : null}
      </div>

      <Surface tone="plain" border="outline" radius="lg" padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted">
            触达时段 <Text size="label" mono>{reachWindow.startHm}–{reachWindow.endHm}</Text>（东八区）·{' '}
            {kind === 'THRESHOLD'
              ? '0 积分确定性巡检'
              : `单次最低准入 ${PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS} 能量点`}
          </Text>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={saving}>
              取消
            </Button>
            <Button type="button" variant="primary" size="sm" onClick={() => void handleSubmit()} disabled={saving}>
              {saving ? '保存中…' : editingRoutine ? '保存修改' : '保存并启用'}
            </Button>
          </div>
        </div>
      </Surface>
    </div>
  );
}
