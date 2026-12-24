import { useEffect, useState } from 'react';
import type { ViralMonitorDto, ViralPlatform, ViralSensitivity } from '@lingshu/shared';
import { VIRAL_PLATFORM_LABELS, VIRAL_SENSITIVITY_LABELS } from '@lingshu/shared';
import {
  InlineCallout,
  Modal,
  StatusBadge,
  Surface,
  Tag,
  Text,
  TextInput,
  ViralButton,
  ViralSelect,
  toast,
} from '@lingshu/ui';
import { viralApi, type ViralMonitorsResponse } from '../../api/viral';
import { PLAN_NAME, SWEEP_CADENCE_LABEL } from './viral-page-helpers';

interface KeywordDraft {
  readonly id?: string;
  readonly value: string;
}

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

export interface ViralMonitorModalProps {
  readonly open: boolean;
  readonly readOnly: boolean;
  readonly storeId?: string;
  readonly monitors: ViralMonitorsResponse | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSaved: () => Promise<void>;
}

/** 行业对标监控配置：套餐上限、灵敏度、关键词芯片与对标账号 */
export function ViralMonitorModal(props: ViralMonitorModalProps) {
  const quota = props.monitors?.quota;
  const [sensitivity, setSensitivity] = useState<ViralSensitivity>('STANDARD');
  const [keywords, setKeywords] = useState<KeywordDraft[]>([]);
  const [accounts, setAccounts] = useState<AccountDraft[]>([]);
  const [newKeyword, setNewKeyword] = useState('');
  const [newAccount, setNewAccount] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!props.open || !props.monitors) return;
    const items = props.monitors.items;
    setSensitivity(items[0]?.sensitivity ?? 'STANDARD');
    setKeywords(items.filter((m) => m.monitorType === 'KEYWORD').map((m) => ({ id: m.id, value: m.displayName })));
    setAccounts(
      items
        .filter((m) => m.monitorType === 'BENCHMARK_ACCOUNT')
        .map((m) => ({
          id: m.id,
          platform: (m.platform ?? 'douyin') as ViralPlatform,
          targetValue: m.targetValue,
          displayName: m.displayName,
          status: m.status,
        })),
    );
  }, [props.open, props.monitors]);

  const addKeyword = () => {
    const value = newKeyword.trim();
    if (!value || keywords.some((k) => k.value === value)) {
      toast.info('请填写新的监控内容');
      return;
    }
    if (quota && keywords.length >= quota.maxKeywords) {
      toast.info('行业关键词已达套餐上限');
      return;
    }
    setKeywords((prev) => [...prev, { value }]);
    setNewKeyword('');
  };

  const addAccount = () => {
    const value = newAccount.trim();
    if (!value) {
      toast.info('请粘贴同行主页链接');
      return;
    }
    if (quota && accounts.length >= quota.maxBenchmarkAccounts) {
      toast.info('对标账号已达套餐上限');
      return;
    }
    setAccounts((prev) => [
      ...prev,
      { platform: inferPlatform(value), targetValue: value, displayName: value.slice(0, 40), status: 'ACTIVE' },
    ]);
    setNewAccount('');
  };

  const save = async () => {
    setBusy(true);
    try {
      await viralApi.saveMonitors({
        storeId: props.storeId as never,
        sensitivity,
        keywords: keywords.map((k) => ({ id: k.id as never, value: k.value, status: 'ACTIVE' })),
        benchmarkAccounts: accounts.map((a) => ({
          id: a.id as never,
          platform: a.platform,
          targetValue: a.targetValue,
          displayName: a.displayName,
          status: a.status === 'PAUSED_OVER_QUOTA' ? 'PAUSED_OVER_QUOTA' : 'ACTIVE',
        })),
      });
      toast.success('已保存监控配置，下次巡检生效');
      props.onOpenChange(false);
      await props.onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存监控配置失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="行业对标监控配置"
      appearance="viral"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted">
            离线桌面端将自动顺延补采，不额外扣分
          </Text>
          <ViralButton variant="primary" loading={busy} disabled={props.readOnly} onClick={() => void save()}>
            保存配置
          </ViralButton>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {quota ? (
          <InlineCallout tone="info">
            当前套餐：{PLAN_NAME[quota.planCode] ?? quota.planCode} · 上限 {quota.maxKeywords} 词 / {quota.maxBenchmarkAccounts} 号 ·{' '}
            {SWEEP_CADENCE_LABEL[quota.sweepCadence] ?? '按套餐频次巡检'}（不消耗积分）
          </InlineCallout>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <Text size="label" weight="medium">
            对标账号高潜灵敏度
          </Text>
          <ViralSelect
            compact={false}
            aria-label="对标账号高潜灵敏度"
            value={sensitivity}
            onValueChange={(v) => setSensitivity(v as ViralSensitivity)}
            options={[
              { label: VIRAL_SENSITIVITY_LABELS.LOOSE, value: 'LOOSE' },
              { label: VIRAL_SENSITIVITY_LABELS.STANDARD, value: 'STANDARD' },
              { label: VIRAL_SENSITIVITY_LABELS.STRICT, value: 'STRICT' },
            ]}
          />
          <Text size="label" tone="muted">
            赞藏评达到账号此前 7 天均值门槛后记为高潜。少于 5 条或均值为零时仅供参考，下次巡检生效。
          </Text>
        </div>
        <div className="flex flex-col gap-2">
          <Text size="label" weight="medium">
            行业关键词（云端自动巡检 · 已配 {keywords.length}/{quota?.maxKeywords ?? 0}）
          </Text>
          <div className="flex flex-wrap gap-1.5">
            {keywords.map((k) => (
              <ViralButton
                key={k.value}
                size="card"
                variant="subtle"
                aria-label={`移除关键词 ${k.value}`}
                onClick={() => setKeywords((prev) => prev.filter((x) => x.value !== k.value))}
              >
                <Tag tone="blue">{k.value} ×</Tag>
              </ViralButton>
            ))}
          </div>
          <div className="flex gap-2">
            <TextInput
              id="viral-monitor-keyword"
              aria-label="新增行业关键词"
              name="viralMonitorKeyword"
              autoComplete="off"
              value={newKeyword}
              onChange={(e) => setNewKeyword(e.target.value)}
              placeholder="输入新的行业关键词，如：抗初老门店实拍…"
            />
            <ViralButton variant="secondary" onClick={addKeyword}>
              添加
            </ViralButton>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <Text size="label" weight="medium">
            精准对标账号（桌面端空闲低频巡检 · 已配 {accounts.length}/{quota?.maxBenchmarkAccounts ?? 0}）
          </Text>
          {accounts.map((a) => (
            <Surface key={`${a.platform}-${a.targetValue}`} tone="plain" radius="md" border="hairline" padding="sm" className="flex items-center justify-between gap-2">
              <Text size="label">
                {VIRAL_PLATFORM_LABELS[a.platform]} · {a.displayName}
              </Text>
              <div className="flex items-center gap-2">
                <StatusBadge tone={a.status === 'ACTIVE' ? 'green' : 'orange'}>
                  {a.status === 'PAUSED_OVER_QUOTA' ? '超配已暂停' : '巡检中'}
                </StatusBadge>
                <ViralButton size="card" variant="ghost" onClick={() => setAccounts((prev) => prev.filter((x) => x.targetValue !== a.targetValue))}>
                  移除
                </ViralButton>
              </div>
            </Surface>
          ))}
          <div className="flex gap-2">
            <TextInput
              aria-label="对标账号主页链接"
              name="viralMonitorAccount"
              autoComplete="off"
              value={newAccount}
              onChange={(e) => setNewAccount(e.target.value)}
              placeholder="粘贴同行抖音/小红书/视频号主页链接…"
            />
            <ViralButton variant="secondary" onClick={addAccount}>
              添加对标号
            </ViralButton>
          </div>
        </div>
        {keywords.length === 0 && accounts.length === 0 ? <Tag tone="gray">尚未配置监控项</Tag> : null}
      </div>
    </Modal>
  );
}
