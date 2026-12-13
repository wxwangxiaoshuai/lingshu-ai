import { useEffect, useMemo, useState } from 'react';
import type { ModelTarget } from '@lingshu/shared';
import { JEV_ENGINE_TIER_LABELS, type JevEngineTier } from '@lingshu/shared/model-runtime';
import {
  Button,
  FormField,
  InlineCallout,
  Progress,
  SegmentedControl,
  Skeleton,
  Surface,
  Tag,
  Text,
  TextInput,
  Textarea,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminJevPlaygroundResponse,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
} from '../../../api/model-gateway-api';
import {
  buildPlaygroundSummary,
  PlaygroundExecutionSummaryBar,
} from '../PlaygroundExecutionSummaryBar';

export interface JevPlaygroundProps {
  readonly target: ModelTarget | null;
  readonly modelsByKey?: ReadonlyMap<string, AdminModelAssetDto>;
  readonly profilesByKey?: ReadonlyMap<string, AdminRoutingProfileDto>;
}

type JevPrimitive = 'noul' | 'choice' | 'score';

interface ChoiceOptionDraft {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly description: string;
}

const PRIMITIVE_OPTIONS: ReadonlyArray<{ readonly value: JevPrimitive; readonly label: string }> = [
  { value: 'noul', label: '是非判定' },
  { value: 'choice', label: '多选分类' },
  { value: 'score', label: '连续打分' },
];

const QUICK_SAMPLES: Record<
  JevPrimitive,
  ReadonlyArray<{
    readonly title: string;
    readonly prompt: string;
    readonly options?: ReadonlyArray<{ readonly key: string; readonly label: string; readonly description: string }>;
  }>
> = {
  noul: [
    {
      title: '广告法合规通过样例',
      prompt: '判断以下推广文案是否符合广告法规范：「精选天然草本配方，温和滋润肌肤」。',
    },
    {
      title: '广告法绝对化拦截样例',
      prompt: '判断以下推广文案是否符合广告法规范：「全网第一效果，七天根治敏感肌」。',
    },
  ],
  choice: [
    {
      title: '客服工单意图分流',
      prompt: '我上周买的护肤套装用了过敏，现在想申请全额退款，请马上处理。',
      options: [
        { key: 'pre_sale', label: '售前咨询', description: '询问商品功效、价格或适用人群' },
        { key: 'after_sale', label: '售后退款', description: '明确提出退货、退款或换货诉求' },
        { key: 'complaint', label: '投诉升级', description: '情绪激动并要求升级人工主管处理' },
      ],
    },
    {
      title: '商家经营场景归类',
      prompt: '下周三门店周年庆，帮我规划一场到店核销满减和社群裂变活动。',
      options: [
        { key: 'campaign', label: '营销活动', description: '促销、裂变、节日节点策划' },
        { key: 'content', label: '内容种草', description: '图文/短视频脚本与文案创作' },
        { key: 'crm', label: '客群复购', description: '老客回访与会员权益运营' },
      ],
    },
  ],
  score: [
    {
      title: '高意向线索质量打分',
      prompt: '客户反馈：我们有 8 家连锁门店，下月计划上线 AI 获客，请发一份企业版报价和实施周期。',
    },
    {
      title: '低意向线索质量打分',
      prompt: '客户反馈：先随便看看，暂时没有预算也没有明确上线计划。',
    },
  ],
};

function createDefaultChoiceOptions(): ChoiceOptionDraft[] {
  return [
    { id: 'opt_1', key: 'pre_sale', label: '售前咨询', description: '询问商品功效、价格或适用人群' },
    { id: 'opt_2', key: 'after_sale', label: '售后退款', description: '明确提出退货、退款或换货诉求' },
    { id: 'opt_3', key: 'complaint', label: '投诉升级', description: '情绪激动并要求升级人工主管处理' },
  ];
}

function tierTagTone(tier: JevEngineTier): 'green' | 'blue' | 'orange' {
  if (tier === 'dedicated_model') return 'green';
  if (tier === 'llm_logprobs') return 'blue';
  return 'orange';
}

/** UI-03：轻量裁决三原语独立试跑视图（是非判定 / 多选分类 / 连续打分） */
export function JevPlayground({ target, modelsByKey }: JevPlaygroundProps) {
  const [primitive, setPrimitive] = useState<JevPrimitive>('noul');
  const [prompt, setPrompt] = useState(QUICK_SAMPLES.noul[0]!.prompt);
  const [options, setOptions] = useState<ChoiceOptionDraft[]>(createDefaultChoiceOptions);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AdminJevPlaygroundResponse | null>(null);

  const targetSignature = target ? JSON.stringify(target) : '';
  useEffect(() => {
    setResult(null);
    setError(null);
  }, [targetSignature]);

  const executionSummary = useMemo(
    () => (result ? buildPlaygroundSummary(target, result.meta, result.billingSummary, modelsByKey) : null),
    [result, target, modelsByKey],
  );

  function handlePrimitiveChange(next: JevPrimitive) {
    setPrimitive(next);
    setError(null);
    setResult(null);
    const firstSample = QUICK_SAMPLES[next][0];
    if (firstSample) {
      setPrompt(firstSample.prompt);
      if (next === 'choice' && firstSample.options) {
        setOptions(
          firstSample.options.map((o, idx) => ({
            id: `opt_${Date.now()}_${idx}`,
            key: o.key,
            label: o.label,
            description: o.description,
          })),
        );
      }
    }
  }

  function handleApplySample(sample: (typeof QUICK_SAMPLES)[JevPrimitive][number]) {
    setPrompt(sample.prompt);
    setError(null);
    if (primitive === 'choice' && sample.options) {
      setOptions(
        sample.options.map((o, idx) => ({
          id: `opt_${Date.now()}_${idx}`,
          key: o.key,
          label: o.label,
          description: o.description,
        })),
      );
    }
  }

  function handleOptionChange(id: string, field: 'key' | 'label' | 'description', value: string) {
    setOptions((prev) => prev.map((o) => (o.id === id ? { ...o, [field]: value } : o)));
  }

  function handleAddOption() {
    if (options.length >= 26) return;
    const nextIdx = options.length + 1;
    setOptions((prev) => [
      ...prev,
      { id: `opt_${Date.now()}_${nextIdx}`, key: `opt_${nextIdx}`, label: `候选选项 ${nextIdx}`, description: '' },
    ]);
  }

  function handleRemoveOption(id: string) {
    if (options.length <= 2) return;
    setOptions((prev) => prev.filter((o) => o.id !== id));
  }

  async function handleRun() {
    if (!target || running) return;
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      setError('请输入待裁决的业务命题或内容');
      return;
    }

    let cleanedOptions: Array<{ key: string; label: string; description?: string }> | undefined;
    if (primitive === 'choice') {
      if (options.length < 2 || options.length > 26) {
        setError('多选分类选项数量需在 2 ~ 26 之间');
        return;
      }
      const seenKeys = new Set<string>();
      cleanedOptions = [];
      for (const item of options) {
        const key = item.key.trim();
        const label = item.label.trim();
        if (!key || !label) {
          setError('请完整填写每个候选选项的键与展示标签');
          return;
        }
        if (seenKeys.has(key)) {
          setError(`存在重复选项键「${key}」，请修改后再试跑`);
          return;
        }
        seenKeys.add(key);
        cleanedOptions.push({
          key,
          label,
          ...(item.description.trim() ? { description: item.description.trim() } : {}),
        });
      }
    }

    setError(null);
    setRunning(true);
    try {
      const res = await adminModelGatewayApi.playgroundJev({
        target,
        primitive,
        prompt: trimmedPrompt,
        ...(cleanedOptions ? { options: cleanedOptions } : {}),
      });
      setResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '轻量裁决试跑失败';
      setError(`全部候选裁决通道当前不可用（${msg}），请检查渠道状态后重试。`);
      setResult(null);
    } finally {
      setRunning(false);
    }
  }

  const labelByKey = useMemo(() => {
    const map = new Map<string, string>();
    if (primitive === 'choice') {
      for (const o of options) {
        if (o.key.trim()) map.set(o.key.trim(), o.label.trim() || o.key.trim());
      }
    } else if (primitive === 'noul') {
      map.set('YES', '是 / 通过');
      map.set('NO', '否 / 不通过');
    }
    return map;
  }, [primitive, options]);

  const didFallbackToLlm = Boolean(
    result &&
      (result.meta?.attempts?.length ?? 0) > 1 &&
      result.engineTier !== 'dedicated_model',
  );
  const fallbackModeLabel =
    result?.engineTier === 'llm_logprobs' ? '概率校准' : '结构化降级';

  const probabilityEntries = useMemo(() => {
    if (!result?.probabilities) return [];
    return Object.entries(result.probabilities).sort((a, b) => b[1] - a[1]);
  }, [result]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          aria-label="选择轻量裁决原语"
          value={primitive}
          onValueChange={(v) => handlePrimitiveChange(v as JevPrimitive)}
          options={[...PRIMITIVE_OPTIONS]}
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={running || (!result && !error)}
          onClick={() => {
            setResult(null);
            setError(null);
          }}
        >
          清空结果
        </Button>
      </div>

      <FormField label="待裁决文本 / 命题" id="pg-jev-prompt">
        {(c) => (
          <Textarea
            {...c}
            name="jevPrompt"
            autoComplete="off"
            rows={4}
            placeholder="输入待判定的业务文案、对话消息或线索描述…"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        )}
      </FormField>

      <div className="flex flex-wrap items-center gap-2">
        <Text size="label" tone="muted">
          快捷样例：
        </Text>
        {QUICK_SAMPLES[primitive].map((sample) => (
          <Button
            key={sample.title}
            type="button"
            variant="secondary"
            size="sm"
            disabled={running}
            onClick={() => handleApplySample(sample)}
          >
            {sample.title}
          </Button>
        ))}
      </div>

      {primitive === 'choice' ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="sm">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="label" weight="semibold">
                候选分类选项（{options.length} / 26）
              </Text>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={running || options.length >= 26}
                onClick={handleAddOption}
              >
                新增选项
              </Button>
            </div>
            <div className="space-y-2">
              {options.map((item, idx) => (
                <div key={item.id} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <div className="sm:col-span-3">
                    <TextInput
                      name={`opt_key_${idx}`}
                      aria-label={`第 ${idx + 1} 项选项键`}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="如 refund…"
                      value={item.key}
                      onChange={(e) => handleOptionChange(item.id, 'key', e.target.value)}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <TextInput
                      name={`opt_label_${idx}`}
                      aria-label={`第 ${idx + 1} 项展示标签`}
                      autoComplete="off"
                      placeholder="如 售后退款…"
                      value={item.label}
                      onChange={(e) => handleOptionChange(item.id, 'label', e.target.value)}
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <TextInput
                      name={`opt_desc_${idx}`}
                      aria-label={`第 ${idx + 1} 项补充说明`}
                      autoComplete="off"
                      placeholder="补充判定依据说明（选填）…"
                      value={item.description}
                      onChange={(e) => handleOptionChange(item.id, 'description', e.target.value)}
                    />
                  </div>
                  <div className="flex items-center justify-end sm:col-span-1">
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      aria-label={`删除第 ${idx + 1} 项候选选项`}
                      disabled={running || options.length <= 2}
                      onClick={() => handleRemoveOption(item.id)}
                    >
                      删
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Surface>
      ) : null}

      <div className="flex justify-end">
        <Button
          type="button"
          variant="primary"
          loading={running}
          disabled={!target || running}
          onClick={() => void handleRun()}
        >
          执行裁决试跑
        </Button>
      </div>

      <div aria-live="polite" className="space-y-3">
        {running ? <Skeleton className="h-32 w-full" /> : null}

        {error ? (
          <InlineCallout tone="error">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{error}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => void handleRun()}>
                重试试跑
              </Button>
            </div>
          </InlineCallout>
        ) : null}

        {!running && !error && !result ? (
          <Surface tone="subtle" border="hairline" radius="md" padding="md">
            <Text size="label" tone="muted">
              选择上方原语与业务样例后点击「执行裁决试跑」，查看概率分布与实际命中的裁决引擎层级。
            </Text>
          </Surface>
        ) : null}

        {!running && result ? (
          <div className="space-y-3">
            <PlaygroundExecutionSummaryBar summary={executionSummary} />

            {didFallbackToLlm ? (
              <InlineCallout tone="warn">
                主用专用模型调用异常，已沿路由链自动切换至兜底大模型（{fallbackModeLabel}）完成裁决。
              </InlineCallout>
            ) : null}

            {result.engineTier === 'llm_structured_fallback' ? (
              <InlineCallout tone="warn">
                兜底大模型未返回有效概率校准信息，已降级为结构化自评并封顶置信度 ≤ 80%。
              </InlineCallout>
            ) : null}

            <Surface tone="subtle" border="hairline" radius="lg" padding="md">
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Text size="body" weight="semibold">
                      {primitive === 'noul'
                        ? result.passed
                          ? '结论：是 / 通过'
                          : '结论：否 / 不通过'
                        : primitive === 'score'
                          ? `综合得分：${((result.scoreBps ?? 0) / 100).toFixed(1)} 分`
                          : `命中分类：${labelByKey.get(result.winnerKey ?? '') ?? result.winnerKey ?? '-'}`}
                    </Text>
                    <Tag tone={tierTagTone(result.engineTier)}>
                      {JEV_ENGINE_TIER_LABELS[result.engineTier]}
                    </Tag>
                    <Tag tone={result.calibrated ? 'green' : 'orange'}>
                      {result.calibrated ? '概率已校准' : '未校准（置信度封顶）'}
                    </Tag>
                  </div>
                  <Text size="body" weight="semibold" mono>
                    置信度 {(result.confidenceBps / 100).toFixed(1)}%
                  </Text>
                </div>

                <Progress
                  aria-label="裁决置信度"
                  value={Math.round(result.confidenceBps / 100)}
                  tone={result.calibrated ? 'brand' : 'warning'}
                />

                <Text size="label" tone="muted">
                  {result.reason}
                </Text>

                {probabilityEntries.length > 0 ? (
                  <div className="space-y-2">
                    <Text size="label" weight="semibold">
                      各候选概率分布
                    </Text>
                    {probabilityEntries.map(([key, bps]) => {
                      const pct = bps / 100;
                      const displayLabel = labelByKey.get(key) ?? key;
                      return (
                        <div key={key} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <Text size="label" weight="medium">
                                {displayLabel}
                              </Text>
                              <Text size="label" tone="muted" mono>
                                {key}
                              </Text>
                            </div>
                            <Text size="label" weight="semibold" mono>
                              {pct.toFixed(1)}%
                            </Text>
                          </div>
                          <Progress
                            aria-label={`${displayLabel} 概率`}
                            value={Math.round(pct)}
                            tone={key === result.winnerKey ? 'brand' : undefined}
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </Surface>
          </div>
        ) : null}
      </div>
    </div>
  );
}
