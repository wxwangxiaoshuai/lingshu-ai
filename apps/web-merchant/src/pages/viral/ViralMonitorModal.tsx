import { useEffect, useState } from 'react';
import type { ViralMonitorDto, ViralPlatform, ViralSensitivity } from '@lingshu/shared';
import { VIRAL_PLATFORM_LABELS, VIRAL_SENSITIVITY_LABELS } from '@lingshu/shared';
import { InlineCallout, Modal, StatusBadge, Surface, Tag, Text, TextInput, ViralButton, ViralSelect, toast } from '@lingshu/ui';
import { merchantFetch } from '../../api-client';
import { viralApi, type ViralMonitorsResponse } from '../../api/viral';
import { PLAN_NAME, recommendIndustryKeywords, SWEEP_CADENCE_LABEL } from './viral-page-helpers';

interface KeywordDraft { readonly id?: string; readonly value: string; }
interface AccountDraft {
  readonly id?: string;
  readonly platform: ViralPlatform;
  readonly targetValue: string;
  readonly displayName: string;
  readonly status: ViralMonitorDto['status'];
}

function inferPlatform(raw: string): ViralPlatform {
  if (/xiaohongshu|xhslink/i.test(raw)) return 'xiaohongshu';
  if (/channels|weixin/i.test(raw)) return 'wechat_channels';
  return 'douyin';
}

function defaultAccountName(raw: string, platform: ViralPlatform): string {
  const clean = raw.replace(/^https?:\/\/(www\.)?/i, '').trim();
  const short = clean.length > 26 ? `${clean.slice(0, 26)}…` : clean;
  return `${VIRAL_PLATFORM_LABELS[platform]}同行（${short}）`;
}

export interface ViralMonitorModalProps {
  readonly open: boolean;
  readonly readOnly: boolean;
  readonly storeId?: string;
  readonly monitors: ViralMonitorsResponse | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSaved: () => Promise<void>;
}

/** 行业盯盘配置弹窗：回车添加、行业推荐词一键点选、对标账号自定义备注名（≤300 行） */
export function ViralMonitorModal(props: ViralMonitorModalProps) {
  const quota = props.monitors?.quota;
  const [sensitivity, setSensitivity] = useState<ViralSensitivity>('STANDARD');
  const [keywords, setKeywords] = useState<KeywordDraft[]>([]);
  const [accounts, setAccounts] = useState<AccountDraft[]>([]);
  const [newKeyword, setNewKeyword] = useState('');
  const [newAccountUrl, setNewAccountUrl] = useState('');
  const [newAccountName, setNewAccountName] = useState('');
  const [industrySuggestions, setIndustrySuggestions] = useState<readonly string[]>(() => recommendIndustryKeywords(null));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    if (props.monitors) {
      const items = props.monitors.items;
      setSensitivity(items[0]?.sensitivity ?? 'STANDARD');
      setKeywords(items.filter((m) => m.monitorType === 'KEYWORD').map((m) => ({ id: m.id, value: m.displayName })));
      setAccounts(
        items.filter((m) => m.monitorType === 'BENCHMARK_ACCOUNT').map((m) => ({
          id: m.id, platform: (m.platform ?? 'douyin') as ViralPlatform, targetValue: m.targetValue, displayName: m.displayName, status: m.status,
        })),
      );
    }
    void merchantFetch<{ data?: { industry?: string }; industry?: string }>('/api/v1/merchant/tenant/profile')
      .then((res) => setIndustrySuggestions(recommendIndustryKeywords(res?.data?.industry ?? res?.industry)))
      .catch(() => setIndustrySuggestions(recommendIndustryKeywords(null)));
  }, [props.open, props.monitors]);

  const addKeywordValue = (raw: string) => {
    const value = raw.trim();
    if (!value) return toast.info('请输入行业关键词');
    if (keywords.some((k) => k.value === value)) return toast.info('该关键词已在盯盘列表中');
    if (quota && keywords.length >= quota.maxKeywords) return toast.info('行业关键词已达当前套餐上限');
    setKeywords((prev) => [...prev, { value }]);
    setNewKeyword('');
  };

  const addAccount = () => {
    const value = newAccountUrl.trim();
    if (!value) return toast.info('请粘贴同行主页链接');
    if (accounts.some((a) => a.targetValue === value)) return toast.info('该对标账号已在列表中');
    if (quota && accounts.length >= quota.maxBenchmarkAccounts) return toast.info('对标账号已达当前套餐上限');
    const platform = inferPlatform(value);
    const displayName = newAccountName.trim() || defaultAccountName(value, platform);
    setAccounts((prev) => [...prev, { platform, targetValue: value, displayName: displayName.slice(0, 80), status: 'ACTIVE' }]);
    setNewAccountUrl('');
    setNewAccountName('');
  };

  const save = async () => {
    setBusy(true);
    try {
      await viralApi.saveMonitors({
        storeId: props.storeId as never,
        sensitivity,
        keywords: keywords.map((k) => ({ id: k.id as never, value: k.value, status: 'ACTIVE' })),
        benchmarkAccounts: accounts.map((a) => ({
          id: a.id as never, platform: a.platform, targetValue: a.targetValue,
          displayName: a.displayName.trim() || defaultAccountName(a.targetValue, a.platform),
          status: a.status === 'PAUSED_OVER_QUOTA' ? 'PAUSED_OVER_QUOTA' : 'ACTIVE',
        })),
      });
      toast.success('盯盘配置已保存，下次巡检自动生效');
      props.onOpenChange(false);
      await props.onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存盯盘配置失败');
    } finally {
      setBusy(false);
    }
  };

  const availableSuggestions = industrySuggestions.filter((kw) => !keywords.some((k) => k.value === kw));

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="同行盯盘设置"
      appearance="viral"
      viewport="stable"
      scroll="pane"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted">发现爆款全程 0 积分；桌面端离线时自动顺延补采</Text>
          <ViralButton variant="primary" loading={busy} disabled={props.readOnly} onClick={() => void save()}>保存盯盘设置</ViralButton>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {quota ? (
          <InlineCallout tone="info">
            当前套餐：{PLAN_NAME[quota.planCode] ?? quota.planCode} · 可配 {quota.maxKeywords} 个行业词 / {quota.maxBenchmarkAccounts} 个同行账号 · {SWEEP_CADENCE_LABEL[quota.sweepCadence] ?? '自动定期巡检'}
          </InlineCallout>
        ) : null}

        <div className="flex flex-col gap-2">
          <Text size="label" weight="medium">行业关键词（云端自动巡检 · 已配 {keywords.length}/{quota?.maxKeywords ?? 0}）</Text>
          {keywords.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {keywords.map((k) => (
                <ViralButton key={k.value} size="card" variant="subtle" aria-label={`移除关键词 ${k.value}`} onClick={() => setKeywords((prev) => prev.filter((x) => x.value !== k.value))}>
                  <Tag tone="blue">{k.value} ×</Tag>
                </ViralButton>
              ))}
            </div>
          ) : null}
          <div className="flex gap-2">
            <TextInput
              id="viral-monitor-keyword" aria-label="新增行业关键词" name="viralMonitorKeyword" autoComplete="off"
              value={newKeyword} onChange={(e) => setNewKeyword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addKeywordValue(newKeyword); } }}
              placeholder="输入行业关键词后按回车，如：同城探店实拍…"
            />
            <ViralButton variant="secondary" onClick={() => addKeywordValue(newKeyword)}>添加</ViralButton>
          </div>
          {availableSuggestions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Text size="label" tone="muted">推荐词：</Text>
              {availableSuggestions.map((kw) => (
                <ViralButton key={kw} size="card" variant="ghost" onClick={() => addKeywordValue(kw)}>+ {kw}</ViralButton>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <Text size="label" weight="medium">同行对标账号（桌面端空闲低频巡检 · 已配 {accounts.length}/{quota?.maxBenchmarkAccounts ?? 0}）</Text>
          {accounts.map((a) => (
            <Surface key={`${a.platform}-${a.targetValue}`} tone="plain" radius="md" border="hairline" padding="sm" className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <Text size="label" weight="medium">{VIRAL_PLATFORM_LABELS[a.platform]} · {a.displayName}</Text>
                <Text size="label" tone="muted" mono>{a.targetValue.slice(0, 48)}</Text>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge tone={a.status === 'ACTIVE' ? 'green' : 'orange'}>{a.status === 'PAUSED_OVER_QUOTA' ? '超配已暂停' : '盯盘中'}</StatusBadge>
                <ViralButton size="card" variant="ghost" onClick={() => setAccounts((prev) => prev.filter((x) => x.targetValue !== a.targetValue))}>移除</ViralButton>
              </div>
            </Surface>
          ))}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_180px_auto]">
            <TextInput
              aria-label="对标账号主页链接" name="viralMonitorAccountUrl" autoComplete="off" value={newAccountUrl} onChange={(e) => setNewAccountUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addAccount(); } }}
              placeholder="粘贴同行抖音/小红书/视频号主页链接…"
            />
            <TextInput
              aria-label="同行备注名称" name="viralMonitorAccountName" autoComplete="off" value={newAccountName} onChange={(e) => setNewAccountName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addAccount(); } }}
              placeholder="备注名（如：隔壁王店长）"
            />
            <ViralButton variant="secondary" onClick={addAccount}>添加账号</ViralButton>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Text size="label" weight="medium">高潜爆款筛选门槛</Text>
          <ViralSelect
            compact={false} aria-label="高潜爆款筛选门槛" value={sensitivity} onValueChange={(v) => setSensitivity(v as ViralSensitivity)}
            options={[
              { label: VIRAL_SENSITIVITY_LABELS.LOOSE, value: 'LOOSE' },
              { label: VIRAL_SENSITIVITY_LABELS.STANDARD, value: 'STANDARD' },
              { label: VIRAL_SENSITIVITY_LABELS.STRICT, value: 'STRICT' },
            ]}
          />
          <Text size="label" tone="muted">单条作品赞藏评达到该账号平时均值的对应倍数时，自动标为高潜爆款。</Text>
        </div>
      </div>
    </Modal>
  );
}
