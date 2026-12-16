import { ShieldCheck } from 'lucide-react';
import { Button } from '../button.js';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';

export interface ReachCapabilityItem {
  readonly id: string;
  readonly kind: 'outbound' | 'live';
  readonly roleCode: string;
  readonly title: string;
  readonly description: string;
  readonly unavailableReason?: string;
  readonly action: string;
  readonly onEnable: () => void;
}

export interface ReachNotice {
  readonly tone: 'good' | 'urgent';
  readonly text: string;
}

export interface ReachCapabilityBoardProps {
  readonly certified: boolean | null;
  readonly verificationLabel?: string;
  readonly notice?: ReachNotice | null;
  readonly items: readonly ReachCapabilityItem[];
}

const WAVE_BARS = Array.from({ length: 57 }, (_, index) => {
  const height = 6 + Math.sin(index * 7) ** 2 * (26 + 20 * Math.cos(index));
  return Math.round(height);
});

function ReachArt({ kind, roleCode }: { readonly kind: 'outbound' | 'live'; readonly roleCode: string }) {
  return (
    <div className="ops-art">
      {kind === 'live' ? (
        <div className="ops-live" aria-hidden="true">
          <span className="ops-live-badge">● LIVE</span>
          <span className="ops-live-heart">♡</span>
        </div>
      ) : (
        <div className="ops-wave" aria-hidden="true">
          {WAVE_BARS.map((height, index) => (
            <i key={index} style={{ height: `${height}px` }} />
          ))}
        </div>
      )}
      <AgentMechaAvatar roleCode={roleCode} size="reach" animated={false} />
    </div>
  );
}

function ReachCard({ item, certified, primary }: {
  readonly item: ReachCapabilityItem;
  readonly certified: boolean | null;
  readonly primary: boolean;
}) {
  return (
    <article className={item.kind === 'live' ? 'ops-card ops-card-live' : 'ops-card'}>
      <ReachArt kind={item.kind} roleCode={item.roleCode} />
      <h2>{item.title}</h2>
      <p>{item.description}</p>
      {item.unavailableReason || certified !== false ? (
        <p>{item.unavailableReason ?? (certified ? '尚未确认服务配置' : '正在查询企业状态')}</p>
      ) : <Button
        type="button"
        variant={primary ? 'primary' : 'secondary'}
        className={primary ? 'ops-cta' : 'ops-cta ops-cta-outline'}
        onClick={item.onEnable}
      >
        {item.action}
      </Button>}
    </article>
  );
}

/** 直播与外呼双能力卡：认证条、声波 / 直播框与机甲同框 */
export function ReachCapabilityBoard({ certified, verificationLabel, notice, items }: ReachCapabilityBoardProps) {
  return (
    <div className="ops-reach">
      <div className="ops-gate">
        <ShieldCheck aria-hidden="true" />
        <b>{verificationLabel ?? (certified === null ? '企业状态查询中' : certified ? '企业已认证' : '需企业实名认证')}</b>
        <span>直播与外呼分别核对套餐和服务配置。</span>
      </div>
      <div className="ops-reach-grid">
        {items.map((item, index) => (
          <ReachCard key={item.id} item={item} certified={certified} primary={index === 0} />
        ))}
      </div>
      {notice ? (
        <p className={notice.tone === 'good' ? 'ops-msg ops-msg-good' : 'ops-msg ops-msg-urgent'} role="status">
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}
