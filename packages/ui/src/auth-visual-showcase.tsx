import type { CSSProperties, ReactNode } from 'react';
import {
  Activity,
  Bot,
  FileSearch,
  Globe,
  Layers,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { BrandLogo } from './brand-logo.js';

export interface AuthVisualShowcaseProps {
  readonly variant?: 'merchant' | 'admin';
  readonly highlights?: readonly string[];
}

interface ValueMetricCard {
  readonly metric: string;
  readonly tag: string;
  readonly desc: string;
  readonly icon: ReactNode;
}

const MERCHANT_CARDS: readonly ValueMetricCard[] = [
  {
    metric: '60秒',
    tag: '极速开店',
    desc: '自助注册即建企业与默认总店，零门槛开启经营',
    icon: <Zap className="h-4 w-4 text-brand" strokeWidth={2} aria-hidden="true" />,
  },
  {
    metric: '全域',
    tag: '高效获客',
    desc: '多平台内容增长与 GEO 引擎优化，持续沉淀线索',
    icon: <Globe className="h-4 w-4 text-accent" strokeWidth={2} aria-hidden="true" />,
  },
  {
    metric: '7×24h',
    tag: '数字员工',
    desc: '多角色 Agent 自动协同，线索跟进与经营简报闭环',
    icon: <Bot className="h-4 w-4 text-brand" strokeWidth={2} aria-hidden="true" />,
  },
  {
    metric: '企业级',
    tag: '隔离安全',
    desc: '多租户 RLS 硬隔离与分级 HITL，关键动作可控可溯',
    icon: <ShieldCheck className="h-4 w-4 text-accent" strokeWidth={2} aria-hidden="true" />,
  },
];

const ADMIN_CARDS: readonly ValueMetricCard[] = [
  {
    metric: 'RLS',
    tag: '多租户隔离',
    desc: 'PG16 行级安全策略与租户生命周期状态全量观测',
    icon: <Layers className="h-4 w-4 text-brand" strokeWidth={2} aria-hidden="true" />,
  },
  {
    metric: '双账本',
    tag: '算力计价',
    desc: '实时毛利监控与计价倍率热更新，收益清晰透明',
    icon: <Activity className="h-4 w-4 text-accent" strokeWidth={2} aria-hidden="true" />,
  },
  {
    metric: '秒级',
    tag: '会话强踢',
    desc: 'Redis 双端隔离会话治理，单账号与整租户即时下线',
    icon: <ShieldCheck className="h-4 w-4 text-brand" strokeWidth={2} aria-hidden="true" />,
  },
  {
    metric: '全链路',
    tag: '合规审计',
    desc: 'KYB 复核与高敏操作审计日志完整留痕可追溯',
    icon: <FileSearch className="h-4 w-4 text-accent" strokeWidth={2} aria-hidden="true" />,
  },
];

const LEFT_CANVAS_STYLE: CSSProperties = {
  backgroundImage: [
    'radial-gradient(circle at 14% 16%, color-mix(in srgb, var(--color-brand) 14%, transparent) 0%, transparent 50%)',
    'radial-gradient(circle at 86% 84%, color-mix(in srgb, var(--color-accent) 16%, transparent) 0%, transparent 48%)',
    'linear-gradient(155deg, var(--color-surface-selected) 0%, var(--color-surface) 48%, var(--color-surface-selected) 100%)',
  ].join(', '),
};

/**
 * 灵枢风轻盈科技感认证页左侧展示区：
 * 通透冰蓝/青渐变画布 + 2×2 纯白微磨砂悬浮价值卡，零沉重外框、零紫色、100% 语义 Token
 */
export function AuthVisualShowcase({ variant = 'merchant', highlights }: AuthVisualShowcaseProps) {
  const isAdmin = variant === 'admin';
  const cards = isAdmin ? ADMIN_CARDS : MERCHANT_CARDS;
  const fallbackHighlights = isAdmin
    ? ['多租户治理', '算力双账本', '秒级会话强踢', '全链路合规审计']
    : ['多 Agent 协同', '全域获客增长', '私域转化经营', '数据飞轮进化'];
  const tags = highlights ?? fallbackHighlights;

  return (
    <section
      aria-label="平台介绍"
      style={LEFT_CANVAS_STYLE}
      className="hidden flex-col justify-between px-10 py-10 xl:px-14 lg:flex"
    >
      <div className="flex items-center gap-3">
        <BrandLogo size="sm" />
        <span className="border-l border-outline pl-3 text-label text-content-muted">
          连接全域流量，驱动数字员工自主经营
        </span>
      </div>

      <div className="mx-auto my-auto w-full max-w-[480px] space-y-6 py-8">
        <div className="space-y-2.5">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-surface/85 px-3 py-1 text-label font-medium text-brand shadow-xs backdrop-blur-sm">
            <Sparkles className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
            <span>{isAdmin ? '平台运营治理控制台' : 'AI 经营总管家'}</span>
          </div>
          <h2 className="text-[28px] font-bold leading-snug tracking-tight text-content">
            {isAdmin ? (
              <>
                安全可控的{' '}
                <span className="bg-gradient-to-r from-brand to-accent bg-clip-text text-transparent">
                  平台治理控制台
                </span>
              </>
            ) : (
              <>
                免费体验{' '}
                <span className="bg-gradient-to-r from-brand to-accent bg-clip-text text-transparent">
                  灵枢 AI 企业经营平台
                </span>
              </>
            )}
          </h2>
          <p className="text-body leading-relaxed text-content-muted">
            {isAdmin
              ? '多租户 RLS 隔离、算力双账本与会话安全治理一站式观测'
              : '面向中小企业的全域获客与私域经营闭环 AI-Native SaaS'}
          </p>
        </div>

        {/* 2x2 灵枢风悬浮纯白数据/能力卡片 */}
        <div className="grid grid-cols-2 gap-3.5">
          {cards.map((card) => (
            <div
              key={card.tag}
              className="flex flex-col justify-between rounded-2xl border border-surface bg-surface/90 p-5 shadow-card backdrop-blur-md transition-transform duration-150 hover:-translate-y-0.5"
            >
              <div className="space-y-2">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[22px] font-bold tracking-tight text-brand">
                    {card.metric}
                  </span>
                  <span className="text-label font-semibold text-content">{card.tag}</span>
                </div>
                <p className="text-label leading-relaxed text-content-muted">{card.desc}</p>
              </div>
              <div className="mt-4 flex items-center gap-1.5 text-label font-medium text-content-muted">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-surface-selected/80">
                  {card.icon}
                </span>
                <span>{card.tag}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {tags.map((item) => (
            <span
              key={item}
              className="rounded-full bg-surface/75 px-3 py-1 text-label font-medium text-content-muted backdrop-blur-sm"
            >
              {item}
            </span>
          ))}
        </div>
      </div>

      <p className="text-label text-content-muted">
        多租户数据隔离 · 全链路合规审计 · 分级人工确认（HITL）
      </p>
    </section>
  );
}
