import { useMemo, useState } from 'react';
import { Accordion, Button, Heading, InlineCallout, StatusBadge, Surface, Tag, Text, toast } from '@lingshu/ui';
import { FIXED_RULE_LABELS, TAG_SAMPLE_PREVIEWS } from './scrm-labels';
import { ScrmTagPickerModal } from './ScrmTagPickerModal';
import { scrmApi, type ScrmTagsResponseDto } from './scrm.api';

interface ScrmTaggingPanelProps {
  readonly tagsData: ScrmTagsResponseDto | null;
  readonly canManage: boolean;
  readonly pausedReason: string;
  readonly onRefresh: () => void;
}

/** AI 自动给客户打标签：示例预览、授权组、折叠固定规则 */
export function ScrmTaggingPanel({ tagsData, canManage, pausedReason, onRefresh }: ScrmTaggingPanelProps) {
  const [sampleIndex, setSampleIndex] = useState(0);
  const [picker, setPicker] = useState<'AUTH' | 'A' | 'B' | 'C' | 'HANDOFF' | null>(null);
  const [saving, setSaving] = useState(false);
  const allowed = tagsData?.tagPolicy.groupIds ?? [];
  const status = !allowed.length ? '未开启' : pausedReason ? '已暂停' : '已开启';

  const groupNames = useMemo(() => {
    if (!tagsData) return [];
    const names = new Map(tagsData.tags.map((tag) => [tag.wecomGroupId, tag.groupName]));
    return allowed.map((id) => names.get(id) ?? id);
  }, [tagsData, allowed]);

  const previewTags = useMemo(() => {
    if (!tagsData || !allowed.length) return [];
    const trigger = (['A', 'B', 'C', 'HANDOFF', null] as const)[sampleIndex] ?? null;
    const allowedSet = new Set(allowed);
    const allowedTags = tagsData.tags.filter((tag) => allowedSet.has(tag.wecomGroupId));
    const fixedIds = new Set(
      (tagsData.mappings ?? [])
        .filter((item) => item.scopeKey === 'TENANT' && item.matchValue === trigger)
        .map((item) => item.wecomTagId),
    );
    const fixed = allowedTags.filter((tag) => fixedIds.has(tag.wecomTagId)).map((tag) => ({ ...tag, specified: true }));
    const ai = allowedTags
      .filter((tag) => !fixedIds.has(tag.wecomTagId))
      .slice(0, Math.max(0, 3 - fixed.length))
      .map((tag) => ({ ...tag, specified: false }));
    return [...fixed, ...ai];
  }, [tagsData, allowed, sampleIndex]);

  const mappedCount = FIXED_RULE_LABELS.filter((rule) =>
    (tagsData?.mappings ?? []).some((item) => item.scopeKey === 'TENANT' && item.matchValue === rule.value),
  ).length;

  const handleSave = async (ids: string[], exclusiveGroupId: string | null) => {
    if (!tagsData || !picker) return;
    setSaving(true);
    try {
      if (picker === 'AUTH') {
        await scrmApi.updateTagPolicy({
          expectedVersion: tagsData.configVersion,
          idempotencyKey: `ui_tag_pol_${Date.now()}`,
          groupIds: ids,
          exclusiveGroupId,
        });
        toast.success(ids.length ? 'AI 可用标签已更新' : '自动打标已暂停');
      } else {
        await scrmApi.updateTagMappings({
          expectedVersion: tagsData.configVersion,
          idempotencyKey: `ui_tag_map_${picker}_${Date.now()}`,
          scope: 'TENANT',
          trigger: picker,
          tagIds: ids,
        });
        toast.success('固定规则已保存');
      }
      setPicker(null);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const selectedIds =
    picker === 'AUTH'
      ? allowed
      : (tagsData?.mappings ?? [])
          .filter((item) => item.scopeKey === 'TENANT' && item.matchValue === picker)
          .map((item) => item.wecomTagId);

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="md">
      <div className="flex h-full flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Heading level={2} size="section">AI 自动给客户打标签</Heading>
          <StatusBadge tone={status === '已开启' ? 'green' : 'orange'}>{status}</StatusBadge>
        </div>
        <Text size="label" tone="muted">
          AI 根据微信客服对话判断客户需求。客户加企微好友后，员工就能在客户资料里看到标签，方便筛选和跟进。
        </Text>
        {allowed.length > 0 ? (
          <Surface tone="subtle" radius="md" padding="sm">
            <div className="flex flex-col gap-2" aria-live="polite">
              <div className="flex items-center justify-between gap-2">
                <Text size="label" tone="muted">客户这样问 · 示例</Text>
                <Button variant="link" size="sm" onClick={() => setSampleIndex((i) => (i + 1) % TAG_SAMPLE_PREVIEWS.length)}>
                  换个例子
                </Button>
              </div>
              <Text as="p" size="body">“{TAG_SAMPLE_PREVIEWS[sampleIndex]}”</Text>
              <Text size="label" tone="muted">加好友后，企微客户资料会显示</Text>
              <div className="flex flex-wrap gap-1">
                {previewTags.length > 0
                  ? previewTags.map((tag) => (
                      <Tag key={tag.wecomTagId} tone={tag.specified ? 'green' : 'blue'}>
                        {tag.specified ? `${tag.tagName} · 指定` : tag.tagName}
                      </Tag>
                    ))
                  : <Text size="label" tone="muted">这次没有合适的标签，客户资料保持不变。</Text>}
              </div>
            </div>
          </Surface>
        ) : null}
        {pausedReason && allowed.length > 0 ? <InlineCallout tone="warn">{pausedReason}</InlineCallout> : null}
        <div className="flex items-center justify-between gap-2">
          <div>
            <Text size="body" weight="medium">{allowed.length ? 'AI 可以使用的标签组' : '先选哪些标签可以交给 AI'}</Text>
            <Text size="label" tone="muted">
              {allowed.length ? groupNames.join('、') : canManage ? '勾选企微已有的标签组，保存后自动生效。' : '请联系老板选择企业标签组。'}
            </Text>
          </div>
          <Button variant={allowed.length ? 'secondary' : 'primary'} size="sm" onClick={() => setPicker('AUTH')}>
            {canManage ? (allowed.length ? '选择可用标签' : '选择标签并开启') : '查看可用标签'}
          </Button>
        </div>
        {allowed.length > 0 ? (
          <Accordion
            type="single"
            items={[{
              value: 'fixed',
              title: '遇到特定情况，固定加哪些标签？',
              meta: mappedCount ? `${mappedCount} 条已设置` : '可选',
              content: (
                <div className="flex flex-col gap-2">
                  <Text size="label" tone="muted">所有门店默认使用 · 不设置也能自动打标。比如客户很想下单时，固定加上指定标签，AI 再补充其他标签。</Text>
                  {FIXED_RULE_LABELS.map((rule) => {
                    const names = (tagsData?.mappings ?? [])
                      .filter((item) => item.scopeKey === 'TENANT' && item.matchValue === rule.value)
                      .map((item) => tagsData?.tags.find((tag) => tag.wecomTagId === item.wecomTagId)?.tagName)
                      .filter(Boolean);
                    return (
                      <div key={rule.value} className="flex items-center justify-between gap-2">
                        <Text size="label">{rule.label}</Text>
                        <Button variant="link" size="sm" onClick={() => setPicker(rule.value)}>
                          {names.join('、') || '选择标签'}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ),
            }]}
          />
        ) : null}
      </div>
      {tagsData && picker ? (
        <ScrmTagPickerModal
          open
          mode={picker === 'AUTH' ? 'AUTH' : 'RULE'}
          title={picker === 'AUTH' ? 'AI 可以使用哪些标签？' : `${FIXED_RULE_LABELS.find((r) => r.value === picker)?.label}时，固定加上…`}
          description={
            picker === 'AUTH'
              ? '勾选后，AI 可以使用整组标签，包括以后新增的标签。不会使用员工个人标签，也不会删除客户已有的标签。'
              : '可以多选。这里选的标签优先添加，AI 会根据对话补充其他标签。'
          }
          tagsData={tagsData}
          selectedIds={selectedIds}
          locked={!canManage}
          saving={saving}
          onClose={() => setPicker(null)}
          onSync={() => {
            void scrmApi.syncResources().then(() => {
              toast.success('已从企微更新标签');
              onRefresh();
            });
          }}
          onSave={(ids, exclusive) => void handleSave(ids, exclusive)}
        />
      ) : null}
    </Surface>
  );
}
