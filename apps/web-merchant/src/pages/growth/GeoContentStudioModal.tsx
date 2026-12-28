import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Sparkles } from 'lucide-react';
import {
  AiMarkdown,
  Button,
  Checkbox,
  Divider,
  FormField,
  InlineCallout,
  Modal,
  SelectInput,
  StatusBadge,
  StepRail,
  Surface,
  Text,
  TextInput,
  toast,
  type StepRailItem,
} from '@lingshu/ui';
import {
  GEO_SYNDICATE_CHANNEL_LABELS as CHANNEL_LABELS,
  type GeoKeywordItemDto,
  type GeoSyndicateChannel,
} from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';
import { GeoVariantReviewPane } from './GeoVariantReviewPane';
import {
  ANTI_DIVERSION_CHANNELS,
  type GeoStudioStep,
  type GeoStudioVariantState,
  type SchedulePreset,
} from './useGeoContentStudio';

const ALL_CHANNELS: readonly GeoSyndicateChannel[] = [
  'ZHIHU',
  'XIAOHONGSHU',
  'WECHAT_MP',
  'BAIJIAHAO',
  'TOUTIAO',
  'DOUYIN_IMAGETEXT',
  'SOHU',
  'MANUAL_PACK',
];

export interface GeoContentStudioModalProps {
  readonly open: boolean;
  readonly step: GeoStudioStep;
  readonly trial: boolean;
  readonly edit: boolean;
  readonly publish: boolean;
  readonly storeId?: string;
  readonly terms: readonly GeoKeywordItemDto[];
  readonly initialKeywordIds?: readonly string[];
  readonly slots: readonly GeoStudioVariantState[];
  readonly activeSlot?: GeoStudioVariantState;
  readonly activeKey: string;
  readonly streamError: string;
  readonly dispatching: boolean;
  readonly onClose: () => void;
  readonly onBackCompose: () => void;
  readonly onSelectSlot: (key: string) => void;
  readonly onToggleSlotCheck: (key: string, checked: boolean) => void;
  readonly onSlotPublishMode: (key: string, mode: GeoStudioVariantState['publishMode']) => void;
  readonly onSlotItemUpdated: (key: string, item: NonNullable<GeoStudioVariantState['item']>) => void;
  readonly onStartGenerate: (input: {
    readonly keywordIds: readonly string[];
    readonly channels: readonly GeoSyndicateChannel[];
    readonly softAttributionCode?: string;
  }) => Promise<void>;
  readonly onDispatchBatch: (options: {
    readonly draftOnly: boolean;
    readonly schedulePreset: SchedulePreset;
  }) => Promise<void>;
  readonly onAfterAction: () => Promise<void>;
}

/** 统一的多平台创作、流式生成与同窗审稿发布居中大弹窗（FR-07, FR-08, COPY-11, COPY-12） */
export function GeoContentStudioModal(props: GeoContentStudioModalProps) {
  const go = useNavigate();
  const [selectedKwIds, setSelectedKwIds] = useState<string[]>([]);
  const [selectedChannels, setSelectedChannels] = useState<GeoSyndicateChannel[]>(['ZHIHU']);
  const [recommended, setRecommended] = useState<readonly string[]>([]);
  const [industryName, setIndustryName] = useState('');
  const [code, setCode] = useState('');
  const [schedulePreset, setSchedulePreset] = useState<SchedulePreset>('NOW');
  const [trialBusy, setTrialBusy] = useState(false);
  const wasComposeOpenRef = useRef(false);
  const playbookCacheRef = useRef<{
    readonly recommended: readonly GeoSyndicateChannel[];
    readonly displayName: string;
  } | null>(null);
  const latestSeedRef = useRef({ terms: props.terms, initialKeywordIds: props.initialKeywordIds });
  latestSeedRef.current = { terms: props.terms, initialKeywordIds: props.initialKeywordIds };

  const kwNameMap = useMemo(() => new Map(props.terms.map((t) => [t.id, t.keyword])), [props.terms]);

  useEffect(() => {
    const isComposeOpen = props.open && props.step === 'compose';
    if (!isComposeOpen) {
      wasComposeOpenRef.current = false;
      return;
    }
    if (wasComposeOpenRef.current) return;
    wasComposeOpenRef.current = true;

    const { terms, initialKeywordIds } = latestSeedRef.current;
    const seedIds =
      initialKeywordIds && initialKeywordIds.length > 0
        ? [...initialKeywordIds].slice(0, 10)
        : terms[0]
          ? [terms[0].id]
          : [];
    setSelectedKwIds(seedIds);
    setSchedulePreset('NOW');

    const applyPlaybook = (recs: readonly GeoSyndicateChannel[], displayName: string) => {
      setRecommended(recs);
      setIndustryName(displayName);
      if (recs.length > 0) {
        setSelectedChannels(props.trial ? [recs[0]!] : recs.slice(0, 3));
      }
    };

    if (playbookCacheRef.current) {
      applyPlaybook(playbookCacheRef.current.recommended, playbookCacheRef.current.displayName);
      return;
    }

    let alive = true;
    void geoApi
      .getTenantPlaybook()
      .then((res) => {
        if (!alive) return;
        const recs = (res.data?.playbook?.recommendedChannels ?? []).filter((c): c is GeoSyndicateChannel =>
          ALL_CHANNELS.includes(c as GeoSyndicateChannel),
        );
        const displayName = res.data?.playbook?.displayName ?? '';
        playbookCacheRef.current = { recommended: recs, displayName };
        applyPlaybook(recs, displayName);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [props.open, props.step, props.trial]);

  const totalCount = selectedKwIds.length * selectedChannels.length;
  const overLimit = selectedKwIds.length > 10 || totalCount > 20;
  const onlyAntiDiversion =
    selectedChannels.length > 0 && selectedChannels.every((c) => ANTI_DIVERSION_CHANNELS.has(c));

  const checkedSlots = props.slots.filter(
    (s) => s.checked && s.status === 'ready' && s.item?.complianceState === 'PASS',
  );
  const multiKeywordsInReview = new Set(props.slots.map((s) => s.keywordId)).size > 1;

  function toggleKeyword(id: string, checked: boolean) {
    setSelectedKwIds((prev) => (checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  }

  function toggleChannel(ch: GeoSyndicateChannel, checked: boolean) {
    if (props.trial) {
      setSelectedChannels(checked ? [ch] : []);
      if (checked && ANTI_DIVERSION_CHANNELS.has(ch)) setCode('');
      return;
    }
    const next = checked
      ? [...new Set([...selectedChannels, ch])]
      : selectedChannels.filter((x) => x !== ch);
    setSelectedChannels(next);
    if (next.length > 0 && next.every((c) => ANTI_DIVERSION_CHANNELS.has(c))) setCode('');
  }

  async function handleTrialApprovePack() {
    const item = props.activeSlot?.item;
    if (!item || trialBusy) return;
    setTrialBusy(true);
    try {
      const res = await geoApi.publish(item.id, {
        publishMode: 'MANUAL_COPY_PACK',
        idempotencyKey: crypto.randomUUID(),
      });
      if (res.data?.content) props.onSlotItemUpdated(props.activeSlot!.key, res.data.content);
      toast.success('图文包已核准，可复制全文去发布');
      await props.onAfterAction();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '核准图文包失败');
    } finally {
      setTrialBusy(false);
    }
  }

  const railItems: StepRailItem[] = props.slots.map((slot) => {
    const chLabel = CHANNEL_LABELS[slot.channel] ?? slot.channel;
    const kwLabel = kwNameMap.get(slot.keywordId);
    const title = multiKeywordsInReview && kwLabel ? `${chLabel} · ${kwLabel.slice(0, 8)}` : chLabel;
    const status: StepRailItem['status'] =
      slot.status === 'ready'
        ? 'complete'
        : slot.status === 'streaming'
          ? 'current'
          : slot.status === 'failed'
            ? 'blocked'
            : 'pending';
    const detail =
      slot.status === 'ready'
        ? slot.item?.complianceState === 'PASS'
          ? '已完成并通过内容安全检查'
          : '已生成，需调整内容安全'
        : slot.status === 'streaming'
          ? '正在流式撰写中…'
          : slot.status === 'failed'
            ? slot.failReason || '生成失败'
            : '排队等待中';
    return { id: slot.key, label: title, status, detail };
  });

  const modalTitle =
    props.step === 'compose'
      ? '写文章抢 AI 推荐'
      : props.step === 'streaming'
        ? '正在为各平台量身写文章'
        : '审阅并发布文章';

  return (
    <Modal
      open={props.open}
      title={modalTitle}
      size="xl"
      viewport="stable"
      onOpenChange={(next) => {
        if (!next && !props.dispatching) props.onClose();
      }}
      footer={
        props.step === 'compose' ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <Text size="label" tone="muted">
              已选 {selectedKwIds.length} 个问题 × {selectedChannels.length} 个平台 = 共 {totalCount} 篇
            </Text>
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={props.onClose}>取消</Button>
              <Button
                variant="ai"
                disabled={totalCount === 0 || overLimit}
                onClick={() =>
                  void props.onStartGenerate({
                    keywordIds: selectedKwIds,
                    channels: selectedChannels,
                    softAttributionCode: onlyAntiDiversion ? undefined : code.trim() || undefined,
                  })
                }
              >
                <Sparkles aria-hidden="true" />
                开始帮我写（{totalCount} 篇）
              </Button>
            </div>
          </div>
        ) : props.step === 'streaming' ? (
          <div className="flex w-full items-center justify-between gap-2">
            <Text size="label" tone="muted">每篇写完会自动归档，不会互相覆盖。</Text>
            <div className="flex items-center gap-2">
              {props.streamError ? (
                <Button variant="secondary" onClick={props.onBackCompose}>返回修改选择</Button>
              ) : null}
              <Button variant="secondary" onClick={props.onClose}>关闭</Button>
            </div>
          </div>
        ) : props.trial ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Text size="label" tone="warning">体验版支持复制去发或核准图文包，升级轻量获客组可解锁多平台一键自动发布。</Text>
              <Button variant="text" size="sm" onClick={() => go('/settings/billing')}>去升级 →</Button>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={props.onClose}>关闭</Button>
              {props.edit && props.activeSlot?.item?.complianceState === 'PASS' ? (
                <Button variant="primary" disabled={trialBusy} onClick={() => void handleTrialApprovePack()}>
                  {trialBusy ? '处理中…' : '核准图文包'}
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            {props.publish ? (
              <div className="w-56">
                <SelectInput
                  aria-label="选择发布时间"
                  value={schedulePreset}
                  onValueChange={(v) => setSchedulePreset(v as SchedulePreset)}
                  options={[
                    { value: 'NOW', label: '马上全部发出' },
                    { value: 'DELAY_2H', label: '2 小时后再发（防限流）' },
                    { value: 'TOMORROW_10AM', label: '明天上午 10 点发' },
                  ]}
                />
              </div>
            ) : (
              <Text size="label" tone="muted">当前账号仅支持先存草稿，如需正式发布请联系店长或老板。</Text>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {props.edit ? (
                <Button
                  variant={props.publish ? 'secondary' : 'primary'}
                  disabled={props.dispatching || checkedSlots.length === 0}
                  onClick={() => void props.onDispatchBatch({ draftOnly: true, schedulePreset: 'NOW' })}
                >
                  全部先存草稿（{checkedSlots.length} 篇）
                </Button>
              ) : null}
              {props.publish ? (
                <Button
                  variant="primary"
                  disabled={props.dispatching || checkedSlots.length === 0}
                  onClick={() => void props.onDispatchBatch({ draftOnly: false, schedulePreset })}
                >
                  {props.dispatching ? '提交中…' : `一键全部发布 (${checkedSlots.length} 篇)`}
                </Button>
              ) : null}
            </div>
          </div>
        )
      }
    >
      {props.step === 'compose' ? (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Text size="label" tone="muted" weight="medium">1. 选择要抢 AI 推荐的顾客问题（最多 10 个）</Text>
            <Surface tone="subtle" radius="lg" border="hairline" padding="sm" className="grid max-h-44 gap-2 overflow-y-auto sm:grid-cols-2">
              {props.terms.map((t) => (
                <Checkbox
                  key={t.id}
                  label={t.keyword}
                  checked={selectedKwIds.includes(t.id)}
                  onCheckedChange={(checked) => toggleKeyword(t.id, checked === true)}
                />
              ))}
            </Surface>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="label" tone="muted" weight="medium">
                2. 勾选要发布的平台{industryName ? `（已按「${industryName}」同行经验标记推荐）` : ''}
              </Text>
              {props.trial ? (
                <Text size="label" tone="warning">体验版单次限选 1 个平台</Text>
              ) : null}
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {ALL_CHANNELS.map((ch) => {
                const isRec = recommended.includes(ch);
                const isAnti = ANTI_DIVERSION_CHANNELS.has(ch);
                const checked = selectedChannels.includes(ch);
                return (
                  <Surface
                    key={ch}
                    tone={checked ? 'selected' : 'plain'}
                    radius="md"
                    border="hairline"
                    padding="sm"
                    className="flex flex-col gap-1.5"
                  >
                    <Checkbox
                      label={ch === 'MANUAL_PACK' ? '自己复制去发（图文包）' : (CHANNEL_LABELS[ch] ?? ch)}
                      checked={checked}
                      onCheckedChange={(c) => toggleChannel(ch, c === true)}
                    />
                    <div className="flex flex-wrap gap-1">
                      {isRec ? <StatusBadge tone="blue">同行最容易被 AI 引用</StatusBadge> : null}
                      {isAnti ? <StatusBadge tone="orange">防限流不留电话</StatusBadge> : null}
                    </div>
                  </Surface>
                );
              })}
            </div>
          </div>

          {overLimit ? (
            <InlineCallout tone="warn">
              单批最多同时生成并派发 20 篇（且不超过 10 个问题），当前已选 {totalCount} 篇，请精简勾选。
            </InlineCallout>
          ) : null}

          {onlyAntiDiversion ? (
            <InlineCallout tone="info">
              小红书和抖音图文严控站外导流，已自动开启防限流保护，不会写入电话、网址或进店暗号。
            </InlineCallout>
          ) : (
            <FormField
              id="geo-studio-code"
              label="进店暗号（可选）"
              description="写一句顾客来咨询时会说的话（如「看知乎文章来的」），系统会自然写进非限流平台文末，方便识别文章带来的咨询。"
            >
              {(f) => (
                <TextInput
                  {...f}
                  name="softAttributionCode"
                  autoComplete="off"
                  value={code}
                  placeholder="例如：看文章来的…"
                  onChange={(e) => setCode(e.target.value)}
                />
              )}
            </FormField>
          )}
        </div>
      ) : props.step === 'streaming' ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="lg:col-span-5">
            {props.streamError ? <InlineCallout tone="error">{props.streamError}</InlineCallout> : null}
            <StepRail label="各平台生成进度" steps={railItems} />
          </div>
          <Surface tone="subtle" radius="lg" border="hairline" padding="md" className="flex flex-col gap-3 lg:col-span-7">
            <Text size="label" tone="muted">
              实时写作预览 · {props.activeSlot ? (CHANNEL_LABELS[props.activeSlot.channel] ?? props.activeSlot.channel) : ''}
            </Text>
            {props.activeSlot?.streamTitle ? <Text size="section" weight="semibold">{props.activeSlot.streamTitle}</Text> : null}
            {props.activeSlot?.streamBody ? (
              <AiMarkdown content={props.activeSlot.streamBody} />
            ) : (
              <Text tone="muted">AI 正在结合本店真实资料组织内容，请稍候…</Text>
            )}
          </Surface>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {props.slots.length > 1 ? (
            <div className="flex flex-wrap gap-2">
              {props.slots.map((slot) => {
                const chLabel = CHANNEL_LABELS[slot.channel] ?? slot.channel;
                const kwFull = kwNameMap.get(slot.keywordId) ?? '';
                const tabText = multiKeywordsInReview && kwFull ? `${chLabel} · ${kwFull.slice(0, 8)}` : chLabel;
                const passed = slot.status === 'ready' && slot.item?.complianceState === 'PASS';
                const active = slot.key === props.activeSlot?.key;
                return (
                  <Surface
                    key={slot.key}
                    tone={active ? 'selected' : 'subtle'}
                    radius="md"
                    border="hairline"
                    padding="sm"
                    className="inline-flex items-center gap-2 px-2.5 py-1.5"
                    title={kwFull || chLabel}
                  >
                    {!props.trial ? (
                      <Checkbox
                        aria-label={`勾选发布 ${tabText}`}
                        checked={slot.checked}
                        disabled={!passed}
                        onCheckedChange={(c) => props.onToggleSlotCheck(slot.key, c === true)}
                      />
                    ) : null}
                    <Button variant="text" size="sm" onClick={() => props.onSelectSlot(slot.key)}>
                      {tabText}
                    </Button>
                    <StatusBadge tone={passed ? 'green' : slot.status === 'failed' ? 'red' : 'orange'}>
                      {passed ? '安全通过' : slot.status === 'failed' ? '失败' : '需修改'}
                    </StatusBadge>
                  </Surface>
                );
              })}
            </div>
          ) : null}

          {props.slots.length > 1 ? <Divider /> : null}

          {props.activeSlot?.status === 'failed' ? (
            <InlineCallout tone="error">
              该平台未能生成成功：{props.activeSlot.failReason || '请稍后重试'}
            </InlineCallout>
          ) : props.activeSlot?.item ? (
            <GeoVariantReviewPane
              item={props.activeSlot.item}
              storeId={props.storeId}
              edit={props.edit}
              publish={props.publish && !props.trial}
              showPublishControls
              publishMode={props.activeSlot.publishMode}
              onPublishModeChange={(m) => props.onSlotPublishMode(props.activeSlot!.key, m)}
              onItemUpdated={(next) => props.onSlotItemUpdated(props.activeSlot!.key, next)}
              onAfterAction={props.onAfterAction}
            />
          ) : null}
        </div>
      )}
    </Modal>
  );
}
