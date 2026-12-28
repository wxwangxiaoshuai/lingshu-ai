import { useEffect, useState } from 'react';
import { AlertDialog, Button, InlineCallout, Surface, Text, toast } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { ScrmConnectModal } from './ScrmConnectModal';
import { ScrmConnectionPanel } from './ScrmConnectionPanel';
import { ScrmContactSyncModal } from './ScrmContactSyncModal';
import { ScrmHandoffPanel } from './ScrmHandoffPanel';
import { ScrmMembersPanel } from './ScrmMembersPanel';
import { ScrmOfferModal } from './ScrmOfferModal';
import { ScrmSidebarConfigPanel } from './ScrmSidebarConfigPanel';
import { ScrmTaggingPanel } from './ScrmTaggingPanel';
import { ScrmWelcomePanel } from './ScrmWelcomePanel';
import { scrmApi, type ScrmChannelEntryDto, type ScrmConnectionSummaryDto, type ScrmOverviewDto, type ScrmTagsResponseDto } from './scrm.api';

export type ScrmSettingsSection = 'connection' | 'rules' | 'sidebar';

interface ScrmSettingsTabProps {
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly overview: ScrmOverviewDto | null;
  readonly canManageTenantConfig: boolean;
  readonly isTenantOwner?: boolean;
  readonly defaultStoreId: string;
  readonly initialSection?: ScrmSettingsSection | null;
  readonly probeNonce: number;
  readonly onRefresh: () => void;
  readonly onGoCodes: () => void;
  readonly onOpenSidebarPreview?: () => void;
}

/** Tab 5：「企微配置」三分组（连接与成员 / AI 接待规则 / 聊天侧边栏），告别 6 块内容一屏硬堆 */
export function ScrmSettingsTab({
  connection,
  overview,
  canManageTenantConfig,
  isTenantOwner = false,
  defaultStoreId,
  initialSection,
  probeNonce,
  onRefresh,
  onGoCodes,
  onOpenSidebarPreview,
}: ScrmSettingsTabProps) {
  const { stores } = useMerchantSession();
  const [section, setSection] = useState<ScrmSettingsSection>(initialSection ?? 'connection');
  const [pendingSection, setPendingSection] = useState<ScrmSettingsSection | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [contactSyncOpen, setContactSyncOpen] = useState(false);
  const [welcomeDraft, setWelcomeDraft] = useState('');
  const [entries, setEntries] = useState<ScrmChannelEntryDto[]>([]);
  const [previewEntryId, setPreviewEntryId] = useState('');
  const [offerEntry, setOfferEntry] = useState<ScrmChannelEntryDto | null>(null);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [tagsData, setTagsData] = useState<ScrmTagsResponseDto | null>(null);
  const [savingWelcome, setSavingWelcome] = useState(false);
  const [savingKeywords, setSavingKeywords] = useState(false);

  useEffect(() => {
    if (initialSection) setSection(initialSection);
  }, [initialSection]);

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

  const welcomeDirty = welcomeDraft !== (connection?.welcomeTemplateText ?? '');
  const previewEntry = entries.find((item) => item.id === previewEntryId) ?? entries[0] ?? null;
  const storeName = stores.find((s) => s.id === (previewEntry?.storeId ?? defaultStoreId))?.name ?? '当前门店';
  const defaultKf = connection?.kfAccounts[0];
  const defaultMember = connection?.members.find((m) => m.wecomUserId === defaultKf?.defaultServicerWecomUserId);
  const boundCount = (connection?.members ?? []).filter((m) => m.boundUserId).length;

  const requestSectionChange = (next: ScrmSettingsSection) => {
    if (next === section) return;
    if (section === 'rules' && welcomeDirty) {
      setPendingSection(next);
      return;
    }
    setSection(next);
  };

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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="企微配置分组">
          {([
            ['connection', '连接与成员'],
            ['rules', 'AI 接待规则'],
            ['sidebar', '聊天侧边栏'],
          ] as const).map(([key, label]) => (
            <Button
              key={key}
              variant={section === key ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={section === key}
              onClick={() => requestSectionChange(key)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      {!canManageTenantConfig ? (
        <InlineCallout tone="info">多门店模式下，企业微信连接、全局欢迎语与标签授权仅限企业老板修改；您当前处于只读查看状态。</InlineCallout>
      ) : null}

      {section === 'connection' && (
        <div className="flex flex-col gap-4">
          <ScrmConnectionPanel
            connection={connection}
            canManageTenantConfig={canManageTenantConfig}
            kfAccountCount={overview?.kfAccountCount ?? connection?.kfAccounts.length ?? 0}
            maxKfAccounts={overview?.maxKfAccounts ?? 10}
            defaultReception={defaultMember ? `${storeName} · ${defaultMember.name}` : '未指定接待'}
            memberBinding={`已绑定 ${boundCount} / ${connection?.members.length ?? 0} 人`}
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
                <Button variant="secondary" size="sm" disabled={!canManageTenantConfig} onClick={() => setContactSyncOpen(true)}>
                  立即同步（0 积分）
                </Button>
              </div>
            </Surface>
          )}
          <ScrmMembersPanel connection={connection} canManage={canManageTenantConfig} onRefresh={onRefresh} />
        </div>
      )}

      {section === 'rules' && (
        <div className="flex flex-col gap-4">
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
        </div>
      )}

      {section === 'sidebar' && (
        <ScrmSidebarConfigPanel
          isTenantOwner={isTenantOwner}
          overview={overview}
          onOpenPreview={() => onOpenSidebarPreview?.()}
        />
      )}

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
      <AlertDialog
        open={Boolean(pendingSection)}
        onOpenChange={(open) => !open && setPendingSection(null)}
        title="有未保存的新好友欢迎语修改"
        description="离开当前分组将丢弃未保存的欢迎语草稿，是否继续切换？"
        confirmLabel="放弃修改并切换"
        tone="danger"
        onConfirm={() => {
          setWelcomeDraft(connection?.welcomeTemplateText ?? '');
          if (pendingSection) setSection(pendingSection);
          setPendingSection(null);
        }}
      />
    </div>
  );
}
