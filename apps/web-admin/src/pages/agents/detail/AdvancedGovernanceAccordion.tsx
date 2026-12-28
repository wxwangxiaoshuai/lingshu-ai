import {
  DEFAULT_HARNESS_RUN_POLICY,
  HarnessRunPolicyInputSchema,
  resolveHarnessRunPolicy,
  type HarnessRunPolicyInput,
  type HitlActionCatalogDto,
  type HitlLevel,
} from '@lingshu/shared';
import {
  Accordion,
  AlertDialog,
  Button,
  Checkbox,
  FormField,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Tag,
  Text,
  TextInput,
} from '@lingshu/ui';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { HITL_LEVEL_OPTIONS } from './agent-category';
import { HitlRuleBatchModal } from './HitlRuleBatchModal';

type NumericGuardrailField =
  | 'maxSteps'
  | 'maxRunCredits'
  | 'maxRunDurationMs'
  | 'consecutiveToolFailureLimit'
  | 'repeatToolCallThreshold'
  | 'keepRecentMessages'
  | 'debounceMs';

const NUMERIC_GUARDRAIL_LIMITS: Readonly<
  Record<NumericGuardrailField, { readonly min: number; readonly max: number; readonly label: string }>
> = {
  maxSteps: { min: 1, max: 30, label: '最大推理步数' },
  maxRunCredits: { min: 1, max: 5000, label: '单轮积分预算上限' },
  maxRunDurationMs: { min: 10_000, max: 600_000, label: '最长运行时间' },
  consecutiveToolFailureLimit: { min: 1, max: 5, label: '连续工具失败熔断' },
  repeatToolCallThreshold: { min: 2, max: 5, label: '重复调用死循环阈值' },
  keepRecentMessages: { min: 2, max: 30, label: '压缩时保留最近消息条数' },
  debounceMs: { min: 0, max: 10_000, label: '防抖合并窗口' },
};

export interface AdvancedGovernanceAccordionProps {
  readonly harnessPolicy: HarnessRunPolicyInput;
  readonly hitlActionOverrides: Readonly<Record<string, HitlLevel>>;
  readonly hitlCatalog: HitlActionCatalogDto | null;
  readonly readOnly: boolean;
  readonly onPolicyChange: (next: HarnessRunPolicyInput, mode: 'DEBOUNCED' | 'IMMEDIATE') => void;
  readonly onHitlChange: (next: Readonly<Record<string, HitlLevel>>) => void;
}

const COMPLIANCE_MODE_OPTIONS = [
  { value: 'OFF', label: '关闭对话流广告法自检（内部经营顾问推荐，外发工具仍强校验）' },
  { value: 'POST_AUDIT_ANNOTATE', label: '流式后置标注（内容/外发助手推荐，低延迟）' },
  { value: 'BUFFER_BEFORE_SEND', label: '先审后发（严格缓冲复检）' },
];

const THINKING_MODE_OPTIONS = [
  { value: 'AUTO', label: '自动思考（默认）' },
  { value: 'DEEP', label: '深度思考（强推理）' },
];

const QUEUE_POLICY_OPTIONS = [
  { value: 'QUEUE_COALESCE', label: '排队合并（推荐）' },
  { value: 'DEBOUNCE_COALESCE', label: '防抖合并（需配置防抖窗口）' },
  { value: 'REJECT', label: '忙碌拒绝（并发时拦截新消息）' },
];

/** 默认折叠的「高级运行治理」手风琴（11 项 Harness 护栏 + 分级 HITL 覆写表） */
export function AdvancedGovernanceAccordion({
  harnessPolicy,
  hitlActionOverrides,
  hitlCatalog,
  readOnly,
  onPolicyChange,
  onHitlChange,
}: AdvancedGovernanceAccordionProps) {
  const [batchOpen, setBatchOpen] = useState(false);
  const [selectedRuleKeys, setSelectedRuleKeys] = useState<ReadonlySet<string>>(new Set());
  const [batchLevel, setBatchLevel] = useState<HitlLevel>('L2_INLINE_CONFIRM');
  const [pendingRemoveKey, setPendingRemoveKey] = useState<string | null>(null);
  const resolved = useMemo(() => resolveHarnessRunPolicy(harnessPolicy), [harnessPolicy]);

  const [rawNumbers, setRawNumbers] = useState<Record<NumericGuardrailField, string>>(() => ({
    maxSteps: String(resolved.maxSteps),
    maxRunCredits: String(resolved.maxRunCredits),
    maxRunDurationMs: String(resolved.maxRunDurationMs),
    consecutiveToolFailureLimit: String(resolved.consecutiveToolFailureLimit),
    repeatToolCallThreshold: String(resolved.repeatToolCallThreshold),
    keepRecentMessages: String(resolved.keepRecentMessages),
    debounceMs: String(resolved.debounceMs),
  }));
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<NumericGuardrailField, string>>>({});

  // 外部版本切换或恢复默认时，同步数字输入框文本并清空越界错误
  useEffect(() => {
    setRawNumbers({
      maxSteps: String(resolved.maxSteps),
      maxRunCredits: String(resolved.maxRunCredits),
      maxRunDurationMs: String(resolved.maxRunDurationMs),
      consecutiveToolFailureLimit: String(resolved.consecutiveToolFailureLimit),
      repeatToolCallThreshold: String(resolved.repeatToolCallThreshold),
      keepRecentMessages: String(resolved.keepRecentMessages),
      debounceMs: String(resolved.debounceMs),
    });
    setFieldErrors({});
  }, [
    resolved.maxSteps,
    resolved.maxRunCredits,
    resolved.maxRunDurationMs,
    resolved.consecutiveToolFailureLimit,
    resolved.repeatToolCallThreshold,
    resolved.keepRecentMessages,
    resolved.debounceMs,
  ]);

  const handleNumericChange = (field: NumericGuardrailField, rawValue: string) => {
    setRawNumbers((prev) => ({ ...prev, [field]: rawValue }));
    const meta = NUMERIC_GUARDRAIL_LIMITS[field];
    const trimmed = rawValue.trim();
    if (trimmed === '') {
      setFieldErrors((prev) => ({
        ...prev,
        [field]: `请输入 ${meta.min}~${meta.max} 之间的整数`,
      }));
      return;
    }
    const parsed = Number(trimmed);
    const check = HarnessRunPolicyInputSchema.safeParse({ [field]: parsed });
    if (!Number.isInteger(parsed) || !check.success) {
      setFieldErrors((prev) => ({
        ...prev,
        [field]: `${meta.label}须为 ${meta.min}~${meta.max} 之间的整数`,
      }));
      return;
    }
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    patchPolicy({ [field]: parsed }, 'DEBOUNCED');
  };

  const validationErrorCount = Object.keys(fieldErrors).length;

  const customCount = useMemo(() => {
    let count = 0;
    const keys = Object.keys(DEFAULT_HARNESS_RUN_POLICY) as Array<keyof typeof DEFAULT_HARNESS_RUN_POLICY>;
    for (const k of keys) {
      if (resolved[k] !== DEFAULT_HARNESS_RUN_POLICY[k]) count += 1;
    }
    return count;
  }, [resolved]);

  const overrideEntries = Object.entries(hitlActionOverrides);

  const patchPolicy = (patch: Partial<HarnessRunPolicyInput>, mode: 'DEBOUNCED' | 'IMMEDIATE') => {
    onPolicyChange({ ...resolved, ...patch }, mode);
  };

  const resolveActionLabel = (actionKey: string): string => {
    if (!hitlCatalog) return actionKey;
    const builtin = hitlCatalog.builtinActions.find((a) => a.actionKey === actionKey);
    if (builtin) return builtin.label;
    const cat = hitlCatalog.categoryWildcards.find((a) => a.actionKey === actionKey);
    if (cat) return cat.label;
    for (const cg of hitlCatalog.connectorGroups) {
      if (cg.wildcardKey === actionKey) return `${cg.connectorName} · 全部工具`;
      const act = cg.actions.find((a) => a.actionKey === actionKey);
      if (act) return `${cg.connectorName} / ${act.label}`;
    }
    return actionKey;
  };

  return (
    <>
      <Accordion
        type="single"
        collapsible
        items={[
          {
            value: 'governance',
            title: (
              <div className="flex flex-wrap items-center gap-2">
                <Text as="span" size="body" weight="semibold">
                  高级运行治理（护栏与审批）
                </Text>
                <Tag tone={customCount > 0 ? 'blue' : 'gray'}>
                  {customCount > 0 ? `已自定义 ${customCount} 项护栏` : '护栏全部默认'}
                </Tag>
                <Tag tone={overrideEntries.length > 0 ? 'blue' : 'gray'}>
                  审批覆写 {overrideEntries.length} 条
                </Tag>
              </div>
            ),
            content: (
              <div className="space-y-6 pt-2">
                {/* 1. 运行护栏 11 项 */}
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <Text as="h4" size="body" weight="semibold">
                      11 项运行护栏策略
                    </Text>
                    {!readOnly && customCount > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => onPolicyChange({ ...DEFAULT_HARNESS_RUN_POLICY }, 'IMMEDIATE')}
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        恢复护栏默认值
                      </Button>
                    ) : null}
                  </div>

                  {/* 组 1：步数、预算与超时保护 */}
                  {validationErrorCount > 0 ? (
                    <InlineCallout tone="error">
                      存在 {validationErrorCount} 项护栏参数越界或格式无效，请修正标红字段后将自动保存。
                    </InlineCallout>
                  ) : null}
                  <Surface tone="plain" border="hairline" radius="md" padding="md" className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    <FormField label="最大推理步数（1~30）" error={fieldErrors.maxSteps}>
                      {(control) => (
                        <TextInput
                          {...control}
                          type="number"
                          min={1}
                          max={30}
                          disabled={readOnly}
                          value={rawNumbers.maxSteps}
                          onChange={(e) => handleNumericChange('maxSteps', e.target.value)}
                        />
                      )}
                    </FormField>
                    <FormField label="单轮积分预算上限（1~5000）" error={fieldErrors.maxRunCredits}>
                      {(control) => (
                        <TextInput
                          {...control}
                          type="number"
                          min={1}
                          max={5000}
                          disabled={readOnly}
                          value={rawNumbers.maxRunCredits}
                          onChange={(e) => handleNumericChange('maxRunCredits', e.target.value)}
                        />
                      )}
                    </FormField>
                    <FormField label="最长运行时间（毫秒，10s~600s）" error={fieldErrors.maxRunDurationMs}>
                      {(control) => (
                        <TextInput
                          {...control}
                          type="number"
                          min={10_000}
                          max={600_000}
                          step={5000}
                          disabled={readOnly}
                          value={rawNumbers.maxRunDurationMs}
                          onChange={(e) => handleNumericChange('maxRunDurationMs', e.target.value)}
                        />
                      )}
                    </FormField>
                    <FormField label="连续工具失败熔断（1~5 次）" error={fieldErrors.consecutiveToolFailureLimit}>
                      {(control) => (
                        <TextInput
                          {...control}
                          type="number"
                          min={1}
                          max={5}
                          disabled={readOnly}
                          value={rawNumbers.consecutiveToolFailureLimit}
                          onChange={(e) => handleNumericChange('consecutiveToolFailureLimit', e.target.value)}
                        />
                      )}
                    </FormField>
                    <FormField label="重复调用死循环阈值（2~5 次）" error={fieldErrors.repeatToolCallThreshold}>
                      {(control) => (
                        <TextInput
                          {...control}
                          type="number"
                          min={2}
                          max={5}
                          disabled={readOnly}
                          value={rawNumbers.repeatToolCallThreshold}
                          onChange={(e) => handleNumericChange('repeatToolCallThreshold', e.target.value)}
                        />
                      )}
                    </FormField>
                  </Surface>

                  {/* 组 2：上下文记忆与合规思考 */}
                  <Surface tone="plain" border="hairline" radius="md" padding="md" className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <Text as="p" size="label" weight="medium">
                          启用 L3 长期偏好记忆
                        </Text>
                        <Text as="p" size="label" tone="muted">
                          关闭后运行态跳过租户/门店偏好记忆检索与注入。
                        </Text>
                      </div>
                      <Switch
                        checked={resolved.memoryEnabled}
                        disabled={readOnly}
                        aria-label="启用长期偏好记忆"
                        onCheckedChange={(checked) => patchPolicy({ memoryEnabled: checked }, 'IMMEDIATE')}
                      />
                    </div>
                    <FormField label="压缩时保留最近消息条数（2~30）" error={fieldErrors.keepRecentMessages}>
                      {(control) => (
                        <TextInput
                          {...control}
                          type="number"
                          min={2}
                          max={30}
                          disabled={readOnly}
                          value={rawNumbers.keepRecentMessages}
                          onChange={(e) => handleNumericChange('keepRecentMessages', e.target.value)}
                        />
                      )}
                    </FormField>
                    <FormField label="输出合规审查模式">
                      {(control) => (
                        <SelectInput
                          id={control.id}
                          value={resolved.outputComplianceMode}
                          disabled={readOnly}
                          options={COMPLIANCE_MODE_OPTIONS}
                          onValueChange={(v) =>
                            patchPolicy(
                              { outputComplianceMode: v as HarnessRunPolicyInput['outputComplianceMode'] },
                              'IMMEDIATE',
                            )
                          }
                        />
                      )}
                    </FormField>
                    <FormField label="默认思考深度">
                      {(control) => (
                        <SelectInput
                          id={control.id}
                          value={resolved.thinkingMode}
                          disabled={readOnly}
                          options={THINKING_MODE_OPTIONS}
                          onValueChange={(v) =>
                            patchPolicy({ thinkingMode: v as HarnessRunPolicyInput['thinkingMode'] }, 'IMMEDIATE')
                          }
                        />
                      )}
                    </FormField>
                  </Surface>

                  {/* 组 3：会话并发排队 */}
                  <Surface tone="plain" border="hairline" radius="md" padding="md" className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <FormField label="同会话并发排队策略">
                      {(control) => (
                        <SelectInput
                          id={control.id}
                          value={resolved.sessionQueuePolicy}
                          disabled={readOnly}
                          options={QUEUE_POLICY_OPTIONS}
                          onValueChange={(v) =>
                            patchPolicy(
                              { sessionQueuePolicy: v as HarnessRunPolicyInput['sessionQueuePolicy'] },
                              'IMMEDIATE',
                            )
                          }
                        />
                      )}
                    </FormField>
                    <FormField
                      label="防抖合并窗口（毫秒，0~10000）"
                      description="仅在「防抖合并」模式下运行态生效"
                      error={fieldErrors.debounceMs}
                    >
                      {(control) => (
                        <TextInput
                          {...control}
                          type="number"
                          min={0}
                          max={10_000}
                          step={500}
                          disabled={readOnly}
                          value={rawNumbers.debounceMs}
                          onChange={(e) => handleNumericChange('debounceMs', e.target.value)}
                        />
                      )}
                    </FormField>
                  </Surface>
                </div>

                {/* 2. 分级 HITL 覆写规则 */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <Text as="h4" size="body" weight="semibold">
                        分级人工审批覆写（HITL）
                      </Text>
                      <Text as="p" size="label" tone="muted">
                        匹配优先级：精确动作 &gt; 连接器范围（connector.ID.*）&gt; 全局写操作（connector.write.*）&gt; 工具默认；系统硬红线不可降级。
                      </Text>
                    </div>
                    {!readOnly ? (
                      <Button type="button" variant="secondary" size="sm" onClick={() => setBatchOpen(true)}>
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        批量添加规则
                      </Button>
                    ) : null}
                  </div>

                  {overrideEntries.length === 0 ? (
                    <Surface tone="plain" border="hairline" radius="md" padding="md">
                      <Text as="p" size="label" tone="muted">
                        暂未配置审批覆写规则，所有工具将沿用各自默认审批等级。
                      </Text>
                    </Surface>
                  ) : (
                    <div className="space-y-2">
                      {!readOnly && selectedRuleKeys.size > 0 ? (
                        <Surface
                          tone="plain"
                          border="hairline"
                          radius="md"
                          padding="sm"
                          className="flex flex-wrap items-center justify-between gap-2"
                        >
                          <Text as="span" size="label" weight="medium">
                            已选 {selectedRuleKeys.size} 条审批规则
                          </Text>
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="w-40">
                              <SelectInput
                                aria-label="批量修改审批等级"
                                value={batchLevel}
                                options={HITL_LEVEL_OPTIONS}
                                onValueChange={(v) => setBatchLevel(v as HitlLevel)}
                              />
                            </div>
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              onClick={() => {
                                const next = { ...hitlActionOverrides };
                                for (const k of selectedRuleKeys) {
                                  if (k in next) next[k] = batchLevel;
                                }
                                onHitlChange(next);
                                setSelectedRuleKeys(new Set());
                              }}
                            >
                              批量应用等级
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setSelectedRuleKeys(new Set())}
                            >
                              取消选择
                            </Button>
                          </div>
                        </Surface>
                      ) : null}

                      {overrideEntries.map(([actionKey, level]) => (
                        <Surface
                          key={actionKey}
                          tone="plain"
                          border="hairline"
                          radius="md"
                          padding="sm"
                          className="flex flex-wrap items-center justify-between gap-3"
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-2.5">
                            {!readOnly ? (
                              <Checkbox
                                checked={selectedRuleKeys.has(actionKey)}
                                aria-label={`选择规则 ${actionKey}`}
                                onCheckedChange={(c) => {
                                  setSelectedRuleKeys((prev) => {
                                    const next = new Set(prev);
                                    if (c) next.add(actionKey);
                                    else next.delete(actionKey);
                                    return next;
                                  });
                                }}
                              />
                            ) : null}
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <Text as="span" size="label" weight="medium">
                                  {resolveActionLabel(actionKey)}
                                </Text>
                                {actionKey.endsWith('.*') ? (
                                  <StatusBadge tone="blue">
                                    {actionKey === 'connector.write.*' ? '全局范围' : '连接器范围'}
                                  </StatusBadge>
                                ) : (
                                  <StatusBadge tone="gray">精确规则</StatusBadge>
                                )}
                              </div>
                              <Text as="p" size="label" mono tone="muted" className="truncate">
                                {actionKey}
                              </Text>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <div className="w-40">
                              <SelectInput
                                aria-label={`规则 ${actionKey} 的审批等级`}
                                value={level}
                                disabled={readOnly}
                                options={HITL_LEVEL_OPTIONS}
                                onValueChange={(nextLevel) => {
                                  onHitlChange({
                                    ...hitlActionOverrides,
                                    [actionKey]: nextLevel as HitlLevel,
                                  });
                                }}
                              />
                            </div>
                            {!readOnly ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={`移除审批规则 ${actionKey}`}
                                onClick={() => setPendingRemoveKey(actionKey)}
                              >
                                <Trash2 className="h-4 w-4" aria-hidden="true" />
                              </Button>
                            ) : null}
                          </div>
                        </Surface>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ),
          },
        ]}
      />

      <HitlRuleBatchModal
        open={batchOpen}
        catalog={hitlCatalog}
        existingOverrides={hitlActionOverrides}
        onClose={() => setBatchOpen(false)}
        onApply={(additions) => {
          onHitlChange({ ...hitlActionOverrides, ...additions });
        }}
      />

      <AlertDialog
        open={pendingRemoveKey !== null}
        onOpenChange={(next) => {
          if (!next) setPendingRemoveKey(null);
        }}
        title="确认移除该审批覆写规则？"
        description={
          pendingRemoveKey
            ? `移除「${resolveActionLabel(pendingRemoveKey)}（${pendingRemoveKey}）」后，该动作将恢复默认审批等级。`
            : ''
        }
        confirmLabel="确认移除"
        cancelLabel="取消"
        tone="danger"
        onConfirm={() => {
          if (!pendingRemoveKey) return;
          const next = { ...hitlActionOverrides };
          delete next[pendingRemoveKey];
          onHitlChange(next);
          setSelectedRuleKeys((prev) => {
            if (!prev.has(pendingRemoveKey)) return prev;
            const copy = new Set(prev);
            copy.delete(pendingRemoveKey);
            return copy;
          });
          setPendingRemoveKey(null);
        }}
      />
    </>
  );
}
