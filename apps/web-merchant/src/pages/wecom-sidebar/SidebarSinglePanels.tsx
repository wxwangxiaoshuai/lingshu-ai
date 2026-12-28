import { useEffect, useState } from 'react';
import type { AssetId, StoreId } from '@lingshu/shared';
import { Button, FormField, Modal, Surface, Text, TextInput, toast } from '@lingshu/ui';
import { sendWecomChatMessage } from './wecom-jssdk';
import { wecomSidebarApi } from './wecom-sidebar.api';

const MOCK_ASSETS = [
  { assetId: 'ast_mock_01', title: '门店环境实拍', mediaType: 'IMAGE' as const, thumbUrl: null },
  { assetId: 'ast_mock_02', title: '周末完工对比案例', mediaType: 'IMAGE' as const, thumbUrl: null },
] as const;

export interface SidebarAssetPickerPanelProps {
  readonly externalUserId: string;
  readonly storeId?: StoreId | null;
  readonly mockMode?: boolean;
  readonly onClose: () => void;
}

/** 340px 侧边栏单聊内联实拍图选发面板（调用既有 GET /wecom-sidebar/assets + prepareMedia） */
export function SidebarAssetPickerPanel({
  externalUserId,
  storeId,
  mockMode = false,
  onClose,
}: SidebarAssetPickerPanelProps) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [items, setItems] = useState<
    ReadonlyArray<{ readonly assetId: string; readonly title: string; readonly mediaType: 'IMAGE' | 'VIDEO'; readonly thumbUrl?: string | null }>
  >(mockMode ? MOCK_ASSETS : []);

  useEffect(() => {
    if (mockMode) {
      setItems(MOCK_ASSETS.filter((i) => !query.trim() || i.title.includes(query.trim())));
      return;
    }
    let alive = true;
    setLoading(true);
    void wecomSidebarApi
      .searchAssets({ q: query.trim() || undefined, externalUserId, limit: 12 })
      .then((res) => {
        if (alive) setItems(res.items);
      })
      .catch(() => {
        if (alive) setItems([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [query, externalUserId, mockMode]);

  const handleSendAsset = async (assetId: string, title: string) => {
    setSendingId(assetId);
    try {
      if (mockMode) {
        toast.success(`演练模式：已将实拍图「${title}」填入发送框`);
        onClose();
        return;
      }
      const prepared = await wecomSidebarApi.prepareMedia({
        kind: 'ASSET',
        assetId: assetId as AssetId,
        storeId: storeId ?? undefined,
        externalUserId,
      });
      if (prepared.mode === 'image' && prepared.mediaId) {
        await sendWecomChatMessage({ msgtype: 'image', image: { mediaid: prepared.mediaId } });
      } else if (prepared.mode === 'video' && prepared.mediaId) {
        await sendWecomChatMessage({ msgtype: 'video', video: { mediaid: prepared.mediaId } });
      } else if (prepared.news) {
        await sendWecomChatMessage({ msgtype: 'news', news: prepared.news });
      }
      toast.success(`已填入「${title}」`);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发送素材失败');
    } finally {
      setSendingId(null);
    }
  };

  return (
    <Surface tone="subtle" border="hairline" radius="md" padding="sm">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <Text size="label" weight="semibold">选择已过审门店实拍素材</Text>
          <Button variant="ghost" size="sm" onClick={onClose}>收起</Button>
        </div>
        <TextInput
          type="search"
          name="sidebarAssetQuery"
          autoComplete="off"
          aria-label="搜索门店实拍素材"
          placeholder="搜索案例或实拍名称…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {loading ? (
          <div role="status" aria-live="polite">
            <Text size="label" tone="muted">加载实拍素材中…</Text>
          </div>
        ) : items.length === 0 ? (
          <Text size="label" tone="muted">暂无可用实拍素材，请先在素材库上传过审。</Text>
        ) : (
          <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto overscroll-contain">
            {items.map((item) => (
              <Surface key={item.assetId} tone="plain" border="hairline" radius="sm" padding="sm">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {item.thumbUrl ? (
                      <img src={item.thumbUrl} alt={item.title} width={32} height={32} className="h-8 w-8 shrink-0 object-cover" loading="lazy" />
                    ) : null}
                    <Text size="label" truncate>{item.title}</Text>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={sendingId === item.assetId}
                    onClick={() => void handleSendAsset(item.assetId, item.title)}
                  >
                    发送
                  </Button>
                </div>
              </Surface>
            ))}
          </div>
        )}
      </div>
    </Surface>
  );
}

const LOST_REASONS = ['价格偏高', '距离门店较远', '已选其他门店', '暂时不需要'] as const;

export interface SidebarProgressPanelProps {
  readonly isWon: boolean;
  readonly loading: boolean;
  readonly onSubmit: (
    action: 'SET_FOLLOW_UP' | 'MARK_WON' | 'APPEND_DEAL_AMOUNT' | 'MARK_LOST',
    extra?: { readonly dealAmountCents?: number; readonly nextFollowUpAt?: string; readonly note?: string },
  ) => void;
}

/** 340px 侧边栏单聊商机推进面板：灵活预约时间+备注、标记成交、暂不考虑选原因 */
export function SidebarProgressPanel({ isWon, loading, onSubmit }: SidebarProgressPanelProps) {
  const [panel, setPanel] = useState<'none' | 'followup' | 'lost'>('none');
  const [followPreset, setFollowPreset] = useState<'tomorrow' | '3d' | '7d' | 'custom'>('tomorrow');
  const [customDate, setCustomDate] = useState('');
  const [followNote, setFollowNote] = useState('');
  const [lostReason, setLostReason] = useState<string>(LOST_REASONS[0]);
  const [lostNote, setLostNote] = useState('');
  const [wonModalOpen, setWonModalOpen] = useState(false);
  const [dealYuan, setDealYuan] = useState('');

  const resolveFollowIso = (): string => {
    const now = new Date();
    if (followPreset === 'custom' && customDate) {
      return new Date(`${customDate}T10:00:00`).toISOString();
    }
    const addDays = followPreset === 'tomorrow' ? 1 : followPreset === '3d' ? 3 : 7;
    const d = new Date(now.getTime() + addDays * 24 * 3600_000);
    d.setHours(10, 0, 0, 0);
    return d.toISOString();
  };

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="md">
      <div className="flex flex-col gap-2.5">
        <Text size="label" weight="semibold">一键推进商机</Text>
        <div className="flex flex-wrap gap-2">
          <Button
            variant={panel === 'followup' ? 'primary' : 'secondary'}
            size="sm"
            aria-expanded={panel === 'followup'}
            loading={loading}
            onClick={() => setPanel((p) => (p === 'followup' ? 'none' : 'followup'))}
          >
            预约跟进
          </Button>
          <Button variant="primary" size="sm" loading={loading} onClick={() => setWonModalOpen(true)}>
            {isWon ? '加成交' : '标记成交'}
          </Button>
          {!isWon && (
            <Button
              variant={panel === 'lost' ? 'danger-outline' : 'ghost'}
              size="sm"
              aria-expanded={panel === 'lost'}
              loading={loading}
              onClick={() => setPanel((p) => (p === 'lost' ? 'none' : 'lost'))}
            >
              暂不考虑
            </Button>
          )}
        </div>

        {panel === 'followup' && (
          <Surface tone="subtle" border="hairline" radius="md" padding="sm">
            <div className="flex flex-col gap-2">
              <Text size="label" tone="muted">选择下次跟进时间</Text>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="快捷预约时间">
                {([
                  ['tomorrow', '明天 10:00'],
                  ['3d', '3 天后'],
                  ['7d', '1 周后'],
                  ['custom', '自选日期'],
                ] as const).map(([key, label]) => (
                  <Button
                    key={key}
                    variant={followPreset === key ? 'primary' : 'secondary'}
                    size="sm"
                    aria-pressed={followPreset === key}
                    onClick={() => setFollowPreset(key)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              {followPreset === 'custom' && (
                <TextInput
                  type="date"
                  name="customFollowDate"
                  aria-label="自定义跟进日期"
                  value={customDate}
                  onChange={(e) => setCustomDate(e.target.value)}
                />
              )}
              <TextInput
                name="followUpNote"
                autoComplete="off"
                aria-label="跟进备注"
                placeholder="备注（选填，例如：周六上午联系确认）…"
                value={followNote}
                onChange={(e) => setFollowNote(e.target.value)}
              />
              <div className="flex justify-end gap-1.5">
                <Button variant="ghost" size="sm" onClick={() => setPanel('none')}>取消</Button>
                <Button
                  variant="primary"
                  size="sm"
                  loading={loading}
                  onClick={() => {
                    if (followPreset === 'custom' && !customDate) {
                      toast.error('请选择跟进日期');
                      return;
                    }
                    onSubmit('SET_FOLLOW_UP', {
                      nextFollowUpAt: resolveFollowIso(),
                      note: followNote.trim() || undefined,
                    });
                    setFollowNote('');
                    setPanel('none');
                  }}
                >
                  确认预约
                </Button>
              </div>
            </div>
          </Surface>
        )}

        {panel === 'lost' && (
          <Surface tone="subtle" border="hairline" radius="md" padding="sm">
            <div className="flex flex-col gap-2">
              <Text size="label" tone="muted">选择暂不考虑原因（将自动反哺私域复盘）</Text>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="暂不考虑原因">
                {LOST_REASONS.map((reason) => (
                  <Button
                    key={reason}
                    variant={lostReason === reason ? 'primary' : 'secondary'}
                    size="sm"
                    aria-pressed={lostReason === reason}
                    onClick={() => setLostReason(reason)}
                  >
                    {reason}
                  </Button>
                ))}
              </div>
              <TextInput
                name="lostReasonNote"
                autoComplete="off"
                aria-label="补充说明"
                placeholder="补充说明（选填）…"
                value={lostNote}
                onChange={(e) => setLostNote(e.target.value)}
              />
              <div className="flex justify-end gap-1.5">
                <Button variant="ghost" size="sm" onClick={() => setPanel('none')}>取消</Button>
                <Button
                  variant="danger-outline"
                  size="sm"
                  loading={loading}
                  onClick={() => {
                    const combined = lostNote.trim() ? `${lostReason}：${lostNote.trim()}` : lostReason;
                    onSubmit('MARK_LOST', { note: combined });
                    setLostNote('');
                    setPanel('none');
                  }}
                >
                  确认标记暂不考虑
                </Button>
              </div>
            </div>
          </Surface>
        )}
      </div>

      <Modal
        open={wonModalOpen}
        onOpenChange={setWonModalOpen}
        title={isWon ? '追加成交金额' : '登记成交金额'}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setWonModalOpen(false)}>取消</Button>
            <Button
              variant="primary"
              onClick={() => {
                const amount = Number(dealYuan);
                const cents = Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : undefined;
                if (isWon && !cents) {
                  toast.error('请输入大于 0 的追加成交金额');
                  return;
                }
                setWonModalOpen(false);
                setDealYuan('');
                onSubmit(isWon ? 'APPEND_DEAL_AMOUNT' : 'MARK_WON', { dealAmountCents: cents });
              }}
            >
              {isWon ? '确认追加' : '确认成交'}
            </Button>
          </div>
        }
      >
        <FormField
          label={isWon ? '本次追加成交金额（元）' : '本次成交金额（元，选填）'}
          description="将自动折算整数分回写线索转化报表，支持 5 分钟内撤回。"
        >
          {(field) => (
            <TextInput
              {...field}
              name="dealAmountYuan"
              type="number"
              inputMode="decimal"
              autoComplete="off"
              value={dealYuan}
              onChange={(e) => setDealYuan(e.target.value)}
              placeholder="例如：1980…"
            />
          )}
        </FormField>
      </Modal>
    </Surface>
  );
}
