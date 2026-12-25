import { useEffect, useState } from 'react';
import { Button, InlineCallout, Surface, Text, toast } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { ScrmChannelCodeModal } from './ScrmChannelCodeModal';
import { ScrmConnectModal } from './ScrmConnectModal';
import { ScrmConnectionPanel } from './ScrmConnectionPanel';
import { ScrmContactSyncModal } from './ScrmContactSyncModal';
import { ScrmHandoffPanel } from './ScrmHandoffPanel';
import { ScrmOfferModal } from './ScrmOfferModal';
import { ScrmSidebarConfigPanel } from './ScrmSidebarConfigPanel';
import { ScrmTaggingPanel } from './ScrmTaggingPanel';
import { ScrmWelcomePanel } from './ScrmWelcomePanel';
import { scrmApi, type ScrmChannelEntryDto, type ScrmConnectionSummaryDto, type ScrmOverviewDto, type ScrmTagsResponseDto } from './scrm.api';

interface ScrmSettingsTabProps {
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly overview: ScrmOverviewDto | null;
  readonly canManageTenantConfig: boolean;
  readonly isTenantOwner?: boolean;
  readonly defaultStoreId: string;
  readonly probeNonce: number;
  readonly onRefresh: () => void;
  readonly onGoCodes: () => void;
  readonly onOpenSidebarPreview?: () => void;
}

/** Tab 3：连接卡 + 侧边栏配置 + 打标/欢迎语双栏 + 转人工 */
export function ScrmSettingsTab({
  connection,
  overview,
  canManageTenantConfig,
  isTenantOwner = false,
  defaultStoreId,
  probeNonce,
  onRefresh,
  onGoCodes,
  onOpenSidebarPreview,
}: ScrmSettingsTabProps) {
  const { stores } = useMerchantSession();
  const [connectOpen, setConnectOpen] = useState(false);
  const [contactSyncOpen, setContactSyncOpen] = useState(false);
  const [welcomeDraft, setWelcomeDraft] = useState('');
  const [entries, setEntries] = useState<ScrmChannelEntryDto[]>([]);
  const [previewEntryId, setPreviewEntryId] = useState('');
  const [offerEntry, setOfferEntry] = useState<ScrmChannelEntryDto | null>(null);
  const [editingOfferFromCodes, setEditingOfferFromCodes] = useState(false);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [tagsData, setTagsData] = useState<ScrmTagsResponseDto | null>(null);
  const [savingWelcome, setSavingWelcome] = useState(false);
  const [savingKeywords, setSavingKeywords] = useState(false);

  useEffect(() => {
    setWelcomeDraft(connection?.welcomeTemplateText ?? '');
    setKeywords([...(connection?.customHandoffKeywords ?? [])]);
  }, [connection]);

  const reloadSubData = () => {
    if (!connection) return;
    void scrmApi.listChannelEntries().then((res) => {
      const contactWays = res.items.filter((item) => item.entryType === 'CONTACT_WAY' && item.isEnabled);
      setEntries(contactWays);
      setPreviewEntryId((prev) => (prev && contactWays.some((item) => item.id === prev) ? prev : (contactWays[0]?.id ?? '')));
    }).catch(() => undefined);
    void scrmApi.listTags(canManageTenantConfig).then(setTagsData).catch(() => undefined);
  };

  useEffect(() => {
    reloadSubData();
  }, [connection?.id, connection?.configVersion, canManageTenantConfig]);

  const previewEntry = entries.find((item) => item.id === previewEntryId) ?? entries[0] ?? null;
  const storeName = stores.find((s) => s.id === (previewEntry?.storeId ?? defaultStoreId))?.name ?? '当前门店';
  const defaultKf = connection?.kfAccounts[0];
  const defaultMember = connection?.members.find((m) => m.wecomUserId === defaultKf?.defaultServicerWecomUserId);
  const boundMember = connection?.members.find((m) => m.boundUserId);

  const saveWelcome = async () => {
    if (!connection || !canManageTenantConfig) return;
    setSavingWelcome(true);
    try {
      await scrmApi.updateWelcomeRule({
        expectedVersion: connection.configVersion,
        idempotencyKey: `ui_welcome_${Date.now()}`,
        welcomeTemplateText: welcomeDraft,
      });
      toast.success('合规检查通过，欢迎语已保存');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingWelcome(false);
    }
  };

  const saveKeywords = async (next: string[]) => {
    if (!connection || !canManageTenantConfig) return;
    setKeywords(next);
    setSavingKeywords(true);
    try {
      await scrmApi.updateHandoffKeywords({
        expectedVersion: connection.configVersion,
        idempotencyKey: `ui_kw_${Date.now()}`,
        customKeywords: next,
      });
      toast.success('关键词已生效');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingKeywords(false);
    }
  };

  const pausedReason =
    connection?.status === 'ERROR'
      ? '请先恢复微信客服权限。'
      : (overview?.overdraftUsedPoints ?? 0) > 0
        ? '积分不足，自动打标已暂停。'
        : '';

  return (
    <div className="flex flex-col gap-4">
      {!canManageTenantConfig ? (
        <InlineCallout tone="info">多门店模式下，企业微信连接、全局欢迎语与标签授权仅限企业老板修改；您当前处于只读查看状态。</InlineCallout>
      ) : null}
      <ScrmConnectionPanel
        connection={connection}
        canManageTenantConfig={canManageTenantConfig}
        kfAccountCount={overview?.kfAccountCount ?? connection?.kfAccounts.length ?? 0}
        maxKfAccounts={overview?.maxKfAccounts ?? 10}
        defaultReception={defaultMember ? `${storeName} · ${defaultMember.name}` : '未指定接待'}
        memberBinding={boundMember ? `${boundMember.name} · 已绑定` : '未绑定'}
        probeNonce={probeNonce}
        onConnect={() => setConnectOpen(true)}
        onRefresh={onRefresh}
      />
      {connection && (
        <Surface tone="plain" radius="lg" border="hairline" padding="md">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <Text size="body" weight="semibold">存量外部联系人合规同步</Text>
              <Text size="label" tone="muted">
                从企业微信增量拉取在职成员名下存量客户并自动归并去重（单次上限 5,000 人，全程 0 积分）。
              </Text>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={!canManageTenantConfig}
              onClick={() => setContactSyncOpen(true)}
            >
              立即同步（0 积分）
            </Button>
          </div>
        </Surface>
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ScrmTaggingPanel
          tagsData={tagsData}
          canManage={canManageTenantConfig}
          pausedReason={pausedReason}
          onRefresh={() => {
            reloadSubData();
            onRefresh();
          }}
        />
        <ScrmWelcomePanel
          draft={welcomeDraft}
          saved={connection?.welcomeTemplateText ?? ''}
          canManage={canManageTenantConfig}
          entries={entries}
          previewEntryId={previewEntryId}
          storeName={storeName}
          saving={savingWelcome}
          onDraftChange={setWelcomeDraft}
          onPreviewEntryChange={setPreviewEntryId}
          onEditOffer={() => previewEntry && setOfferEntry(previewEntry)}
          onGoCodes={onGoCodes}
          onSave={() => void saveWelcome()}
        />
      </div>
      <ScrmHandoffPanel
        keywords={keywords}
        quota={overview?.maxCustomHandoffKeywords ?? 10}
        canManage={canManageTenantConfig && Boolean(connection)}
        saving={savingKeywords}
        onChange={(next) => void saveKeywords(next)}
      />
      <ScrmSidebarConfigPanel
        isTenantOwner={isTenantOwner}
        onOpenPreview={() => onOpenSidebarPreview?.()}
      />
      <ScrmConnectModal open={connectOpen} connection={connection} onClose={() => setConnectOpen(false)} onSaved={onRefresh} />
      <ScrmContactSyncModal open={contactSyncOpen} onClose={() => setContactSyncOpen(false)} onTriggered={onRefresh} />
      <ScrmOfferModal
        entry={offerEntry}
        storeName={storeName}
        onClose={() => setOfferEntry(null)}
        onSaved={() => {
          reloadSubData();
          onRefresh();
        }}
      />
      <ScrmChannelCodeModal
        open={editingOfferFromCodes}
        editing={previewEntry}
        connection={connection}
        defaultStoreId={defaultStoreId}
        onClose={() => setEditingOfferFromCodes(false)}
        onSaved={() => reloadSubData()}
      />
    </div>
  );
}
