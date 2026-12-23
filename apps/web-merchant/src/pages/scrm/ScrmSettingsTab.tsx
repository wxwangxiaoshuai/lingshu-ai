import { useEffect, useMemo, useState } from 'react';
import {
  matchHandoffTerms,
  renderWelcomeTemplate,
  SYSTEM_DEFAULT_HANDOFF_KEYWORDS,
  validateWelcomeTemplate,
  type WecomTagTrigger,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  FormField,
  Heading,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  Textarea,
  toast,
} from '@lingshu/ui';
import {
  scrmApi,
  type ScrmChannelEntryDto,
  type ScrmConnectionSummaryDto,
  type ScrmTagsResponseDto,
} from './scrm.api';
import { ScrmChannelCodeModal } from './ScrmChannelCodeModal';
import { ScrmConnectModal } from './ScrmConnectModal';

interface ScrmSettingsTabProps {
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly canManageTenantConfig?: boolean;
  readonly defaultStoreId?: string;
  readonly onRefresh: () => void;
}

const FIXED_RULE_TRIGGERS: ReadonlyArray<{ readonly value: WecomTagTrigger; readonly label: string }> = [
  { value: 'A', label: 'A 级高意向客户' },
  { value: 'B', label: 'B 级中意向客户' },
  { value: 'C', label: 'C 级低意向客户' },
  { value: 'HANDOFF', label: '触发转人工客户' },
];

/** Tab 3：企微接入、0 积分欢迎语按活码切换预览与福利编辑、无副作用关键词试测、企业标签授权与固定规则（AC-09 / AC-10） */
export function ScrmSettingsTab({
  connection,
  canManageTenantConfig = true,
  defaultStoreId = '',
  onRefresh,
}: ScrmSettingsTabProps) {
  const [connectOpen, setConnectOpen] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [welcomeDraft, setWelcomeDraft] = useState('');
  const [entries, setEntries] = useState<ScrmChannelEntryDto[]>([]);
  const [selectedPreviewEntryId, setSelectedPreviewEntryId] = useState<string>('');
  const [editingOfferEntry, setEditingOfferEntry] = useState<ScrmChannelEntryDto | null>(null);
  const [keywordsDraft, setKeywordsDraft] = useState<string[]>([]);
  const [newKeyword, setNewKeyword] = useState('');
  const [testPhrase, setTestPhrase] = useState('');
  const [tagsData, setTagsData] = useState<ScrmTagsResponseDto | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [savingMappingTrigger, setSavingMappingTrigger] = useState<WecomTagTrigger | null>(null);

  useEffect(() => {
    setWelcomeDraft(connection?.welcomeTemplateText ?? '');
    setKeywordsDraft(connection?.customHandoffKeywords ?? []);
  }, [connection]);

  const reloadSubData = () => {
    if (!connection) return;
    void scrmApi
      .listChannelEntries()
      .then((r) => {
        const contactWays = r.items.filter((e) => e.entryType === 'CONTACT_WAY' && e.isEnabled);
        setEntries(contactWays);
        setSelectedPreviewEntryId((prev) =>
          prev && contactWays.some((c) => c.id === prev) ? prev : (contactWays[0]?.id ?? ''),
        );
      })
      .catch(() => undefined);
    void scrmApi
      .listTags(canManageTenantConfig)
      .then((r) => setTagsData(r))
      .catch(() => undefined);
  };

  useEffect(() => {
    reloadSubData();
  }, [connection?.id, connection?.configVersion, canManageTenantConfig]);

  // 无副作用本地关键词试测（不写日志/缓存/URL，关页即清，与生产判定共用 matchHandoffTerms）
  const matchedTerms = useMemo(
    () => (testPhrase.trim() ? matchHandoffTerms(testPhrase, keywordsDraft) : []),
    [testPhrase, keywordsDraft],
  );

  const previewEntry = useMemo(
    () => entries.find((e) => e.id === selectedPreviewEntryId) ?? entries[0] ?? null,
    [entries, selectedPreviewEntryId],
  );
  const welcomeValidation = useMemo(() => validateWelcomeTemplate(welcomeDraft), [welcomeDraft]);
  const welcomePreviewText = useMemo(
    () =>
      renderWelcomeTemplate(
        welcomeDraft,
        {
          customerName: '林女士（示例）',
          sourceIntent: previewEntry?.intentTag ?? '体验预约',
          promisedOffer: previewEntry?.promisedOffer ?? '',
          storeName: connection?.corpName ?? '门店',
        },
        true,
      ),
    [welcomeDraft, previewEntry, connection?.corpName],
  );

  const handleSyncResources = async () => {
    if (!connection || syncing) return;
    setSyncing(true);
    try {
      await scrmApi.syncResources();
      toast.success('已重新同步客服、成员与企业标签库');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步企微资源失败');
    } finally {
      setSyncing(false);
    }
  };

  const handleConfirmDisconnect = async () => {
    if (!connection || disconnecting) return;
    setDisconnecting(true);
    try {
      await scrmApi.disconnectConnection();
      toast.success('已解除企业微信绑定');
      setDisconnectOpen(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '解绑失败');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSaveWelcome = async () => {
    if (!connection || !canManageTenantConfig) return;
    if (!welcomeValidation.valid) {
      toast.error(welcomeValidation.error ?? '欢迎语模板不合法');
      return;
    }
    setSaving(true);
    try {
      await scrmApi.updateWelcomeRule({
        expectedVersion: connection.configVersion,
        idempotencyKey: `ui_welcome_${Date.now()}`,
        welcomeTemplateText: welcomeDraft,
      });
      toast.success('0 积分欢迎语模板已保存');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveKeywords = async (nextKeywords: string[]) => {
    if (!connection || !canManageTenantConfig) return;
    setSaving(true);
    try {
      await scrmApi.updateHandoffKeywords({
        expectedVersion: connection.configVersion,
        idempotencyKey: `ui_kw_${Date.now()}`,
        customKeywords: nextKeywords,
      });
      toast.success('自定义转人工关键词已更新');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleAddKeyword = () => {
    if (!canManageTenantConfig || !connection) return;
    const trimmed = newKeyword.trim();
    if (!trimmed) return;
    const next = [...new Set([...keywordsDraft, trimmed])];
    setKeywordsDraft(next);
    setNewKeyword('');
    void handleSaveKeywords(next);
  };

  const updateTagPolicy = async (groupIds: string[], exclusiveGroupId: string | null) => {
    if (!connection || !tagsData || !canManageTenantConfig || savingPolicy) return;
    setSavingPolicy(true);
    try {
      await scrmApi.updateTagPolicy({
        expectedVersion: tagsData.configVersion,
        idempotencyKey: `ui_tag_pol_${Date.now()}`,
        groupIds,
        exclusiveGroupId,
      });
      toast.success('企业标签授权范围已更新');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新授权失败');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleToggleAuthorizedGroup = (groupId: string) => {
    if (!tagsData) return;
    const current = tagsData.tagPolicy.groupIds;
    const nextGroups = current.includes(groupId)
      ? current.filter((g) => g !== groupId)
      : [...current, groupId];
    const nextExclusive =
      tagsData.tagPolicy.exclusiveGroupId && !nextGroups.includes(tagsData.tagPolicy.exclusiveGroupId)
        ? null
        : tagsData.tagPolicy.exclusiveGroupId;
    void updateTagPolicy(nextGroups, nextExclusive);
  };

  const handleToggleFixedTagMapping = async (trigger: WecomTagTrigger, tagId: string) => {
    if (!connection || !tagsData || !canManageTenantConfig || savingMappingTrigger) return;
    const currentIds = tagsData.mappings
      .filter((m) => m.scopeKey === 'TENANT' && m.matchValue === trigger)
      .map((m) => m.wecomTagId);
    const nextIds = currentIds.includes(tagId)
      ? currentIds.filter((id) => id !== tagId)
      : [...currentIds, tagId];
    setSavingMappingTrigger(trigger);
    try {
      await scrmApi.updateTagMappings({
        expectedVersion: tagsData.configVersion,
        idempotencyKey: `ui_tag_map_${trigger}_${Date.now()}`,
        scope: 'TENANT',
        trigger,
        tagIds: nextIds,
      });
      toast.success('固定打标规则已更新');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新固定打标规则失败');
    } finally {
      setSavingMappingTrigger(null);
    }
  };

  const uniqueGroups = useMemo(() => {
    if (!tagsData) return [];
    const map = new Map<string, { groupId: string; groupName: string; count: number }>();
    for (const t of tagsData.tags) {
      const prev = map.get(t.wecomGroupId);
      if (prev) prev.count += 1;
      else map.set(t.wecomGroupId, { groupId: t.wecomGroupId, groupName: t.groupName, count: 1 });
    }
    return [...map.values()];
  }, [tagsData]);

  const authorizedTags = useMemo(() => {
    if (!tagsData) return [];
    const allowed = new Set(tagsData.tagPolicy.groupIds);
    return tagsData.tags.filter((t) => allowed.has(t.wecomGroupId));
  }, [tagsData]);

  return (
    <div className="flex flex-col gap-5">
      {!canManageTenantConfig && (
        <InlineCallout tone="info">
          多门店模式下，企业微信连接、全局欢迎语与标签授权仅限企业老板修改；您当前处于只读查看状态。
        </InlineCallout>
      )}

      <Surface tone="plain" border="outline" radius="lg" padding="md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <Heading level={2} size="section">企业微信官方连接</Heading>
              <StatusBadge tone={connection?.status === 'ACTIVE' ? 'green' : 'gray'}>
                {connection?.status === 'ACTIVE' ? '已连接' : '未连接'}
              </StatusBadge>
            </div>
            <Text size="label" tone="muted">
              {connection
                ? `${connection.corpName}（客服账号 ${connection.kfAccounts.length} 个 · 可见成员 ${connection.members.length} 位）`
                : '首期支持企业自建应用直连，完成分项权限探测后即可开启 7×24 微信客服托管。'}
            </Text>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {connection && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={syncing}
                  disabled={!canManageTenantConfig}
                  onClick={() => void handleSyncResources()}
                >
                  同步企微资源
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canManageTenantConfig}
                  onClick={() => setDisconnectOpen(true)}
                >
                  解绑企微
                </Button>
              </>
            )}
            <Button
              variant="primary"
              size="sm"
              disabled={!canManageTenantConfig}
              onClick={() => setConnectOpen(true)}
            >
              {connection ? '更新接入配置' : '立即接入企微'}
            </Button>
          </div>
        </div>
      </Surface>

      <Surface tone="plain" border="outline" radius="lg" padding="md">
        <div className="flex flex-col gap-3">
          <Heading level={2} size="section">新好友 0 积分变量欢迎语</Heading>
          <Text size="label" tone="muted">
            支持变量：{'{customerName}'}、{'{sourceIntent}'}、{'{promisedOffer}'}（须独立成句）、{'{storeName}'}。
          </Text>
          <FormField id="scrm-welcome-template" label="新好友欢迎语模板">
            {(field) => (
              <Textarea
                {...field}
                name="welcomeTemplateText"
                rows={3}
                disabled={!canManageTenantConfig}
                placeholder="例如：您好{customerName}，欢迎添加{storeName}！预约福利：{promisedOffer}。…"
                value={welcomeDraft}
                onChange={(e) => setWelcomeDraft(e.target.value)}
              />
            )}
          </FormField>
          <div aria-live="polite">
            {!welcomeValidation.valid && (
              <Text size="label" tone="danger">{welcomeValidation.error}</Text>
            )}
          </div>
          <Surface tone="subtle" radius="md" padding="sm">
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="label" tone="muted">
                  按活码实时预览（零业务写入）：
                </Text>
                <div className="flex flex-wrap items-center gap-2">
                  {entries.length > 0 && (
                    <SelectInput
                      aria-label="选择预览活码"
                      value={previewEntry?.id ?? ''}
                      onValueChange={setSelectedPreviewEntryId}
                      options={entries.map((e) => ({ value: e.id, label: e.name }))}
                    />
                  )}
                  {previewEntry && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setEditingOfferEntry(previewEntry)}
                    >
                      编辑福利
                    </Button>
                  )}
                </div>
              </div>
              <Text as="p" size="body" className="break-words whitespace-pre-wrap">
                {welcomePreviewText}
              </Text>
            </div>
          </Surface>
          <div className="flex justify-end">
            <Button
              variant="primary"
              size="sm"
              disabled={!connection || !canManageTenantConfig || !welcomeValidation.valid}
              loading={saving}
              onClick={handleSaveWelcome}
            >
              保存欢迎语模板
            </Button>
          </div>
        </div>
      </Surface>

      <Surface tone="plain" border="outline" radius="lg" padding="md">
        <div className="flex flex-col gap-3">
          <Heading level={2} size="section">转人工防线与关键词试测</Heading>
          <div className="flex flex-wrap gap-1.5">
            {SYSTEM_DEFAULT_HANDOFF_KEYWORDS.slice(0, 12).map((kw) => (
              <StatusBadge key={kw} tone="gray">系统必转 · {kw}</StatusBadge>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {keywordsDraft.map((kw) => (
              <Button
                key={kw}
                variant="secondary"
                size="sm"
                aria-label={`删除自定义转人工关键词 ${kw}`}
                disabled={!canManageTenantConfig || saving}
                onClick={() => {
                  const next = keywordsDraft.filter((k) => k !== kw);
                  setKeywordsDraft(next);
                  void handleSaveKeywords(next);
                }}
              >
                {kw} ×
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <FormField id="scrm-new-handoff-kw" label="新增自定义转人工关键词">
                {(field) => (
                  <TextInput
                    {...field}
                    name="newHandoffKeyword"
                    autoComplete="off"
                    disabled={!connection || !canManageTenantConfig}
                    placeholder="输入自定义关键词后回车或点击添加，例如：开发票…"
                    value={newKeyword}
                    onChange={(e) => setNewKeyword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddKeyword();
                      }
                    }}
                  />
                )}
              </FormField>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={!connection || !canManageTenantConfig || saving}
              onClick={handleAddKeyword}
            >
              添加关键词
            </Button>
          </div>
          <Surface tone="subtle" radius="md" padding="sm">
            <div className="flex flex-col gap-2">
              <FormField
                id="scrm-handoff-test-phrase"
                label="本地关键词试测（纯本地零副作用，仅检验系统必转词与自定义词命中）"
              >
                {(field) => (
                  <TextInput
                    {...field}
                    name="handoffTestPhrase"
                    autoComplete="off"
                    placeholder="输入一句客户消息测试是否触发转人工…"
                    value={testPhrase}
                    onChange={(e) => setTestPhrase(e.target.value)}
                  />
                )}
              </FormField>
              <div aria-live="polite">
                {testPhrase.trim() && (
                  <Text size="label">
                    {matchedTerms.length > 0
                      ? `预计触发转人工（命中 ${matchedTerms.map((m) => `[${m.layer === 'SYSTEM' ? '系统' : '自定义'}]${m.term}`).join('、')}）`
                      : '未命中系统必转词或自定义关键词，将进入 AI 正常接待流程'}
                  </Text>
                )}
              </div>
            </div>
          </Surface>
        </div>
      </Surface>

      {tagsData && (
        <Surface tone="plain" border="outline" radius="lg" padding="md">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <Heading level={2} size="section">AI 智能打标 · 企业标签组授权与固定规则</Heading>
              <Text size="label" tone="muted">
                AI 仅可在下方已授权的企业标签组内自动匹配打标，未授权组绝不写入。
              </Text>
            </div>
            <div className="flex flex-wrap gap-2">
              {uniqueGroups.map((g) => {
                const enabled = tagsData.tagPolicy.groupIds.includes(g.groupId);
                return (
                  <Button
                    key={g.groupId}
                    variant={enabled ? 'primary' : 'secondary'}
                    size="sm"
                    aria-pressed={enabled}
                    disabled={savingPolicy || !canManageTenantConfig}
                    onClick={() => handleToggleAuthorizedGroup(g.groupId)}
                  >
                    {g.groupName}（{g.count}）{enabled ? ' ✓' : ''}
                  </Button>
                );
              })}
            </div>

            {tagsData.tagPolicy.groupIds.length > 0 && (
              <FormField id="scrm-exclusive-tag-group" label="互斥标签组（可选，同组内最多仅保留 1 个标签）">
                {(field) => (
                  <SelectInput
                    {...field}
                    disabled={savingPolicy || !canManageTenantConfig}
                    value={tagsData.tagPolicy.exclusiveGroupId ?? '__NONE__'}
                    onValueChange={(val) =>
                      void updateTagPolicy(
                        tagsData.tagPolicy.groupIds,
                        val === '__NONE__' ? null : val,
                      )
                    }
                    options={[
                      { value: '__NONE__', label: '不设互斥标签组' },
                      ...uniqueGroups
                        .filter((g) => tagsData.tagPolicy.groupIds.includes(g.groupId))
                        .map((g) => ({ value: g.groupId, label: g.groupName })),
                    ]}
                  />
                )}
              </FormField>
            )}

            {authorizedTags.length > 0 && (
              <div className="flex flex-col gap-2">
                <Text size="body" weight="medium">固定打标规则（可选补充，命中对应条件必打）</Text>
                {FIXED_RULE_TRIGGERS.map((trg) => {
                  const selectedIds = new Set(
                    tagsData.mappings
                      .filter((m) => m.scopeKey === 'TENANT' && m.matchValue === trg.value)
                      .map((m) => m.wecomTagId),
                  );
                  return (
                    <Surface key={trg.value} tone="subtle" radius="md" padding="sm">
                      <div className="flex flex-col gap-2">
                        <Text size="label" weight="medium">{trg.label}</Text>
                        <div className="flex flex-wrap gap-1.5">
                          {authorizedTags.map((tag) => {
                            const checked = selectedIds.has(tag.wecomTagId);
                            return (
                              <Button
                                key={tag.wecomTagId}
                                variant={checked ? 'primary' : 'secondary'}
                                size="sm"
                                aria-pressed={checked}
                                disabled={!canManageTenantConfig || savingMappingTrigger !== null}
                                onClick={() => void handleToggleFixedTagMapping(trg.value, tag.wecomTagId)}
                              >
                                {tag.tagName}{checked ? ' ✓' : ''}
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    </Surface>
                  );
                })}
              </div>
            )}
          </div>
        </Surface>
      )}

      <ScrmConnectModal
        open={connectOpen}
        onClose={() => setConnectOpen(false)}
        onSaved={onRefresh}
      />

      <ScrmChannelCodeModal
        open={Boolean(editingOfferEntry)}
        editing={editingOfferEntry}
        connection={connection}
        defaultStoreId={defaultStoreId}
        onClose={() => setEditingOfferEntry(null)}
        onSaved={() => {
          reloadSubData();
          onRefresh();
        }}
      />

      <AlertDialog
        open={disconnectOpen}
        onOpenChange={(v) => {
          if (!v && !disconnecting) setDisconnectOpen(false);
        }}
        title="确认解绑当前企业微信连接？"
        description="解绑后将立即停止微信客服 AI 自动接待与新好友欢迎语下发，历史线索与聊天记录保留。"
        confirmLabel="确认解绑"
        tone="danger"
        loading={disconnecting}
        onConfirm={() => void handleConfirmDisconnect()}
      />
    </div>
  );
}
