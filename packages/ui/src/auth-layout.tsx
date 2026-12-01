import type { ReactNode } from 'react';
import { CheckCircle2, Lock, Server, ShieldCheck } from 'lucide-react';
import { AuthVisualShowcase } from './auth-visual-showcase.js';
import { BrandLogo } from './brand-logo.js';

export interface AuthLayoutProps {
  /** 右侧表单顶部主标题（如「登录灵枢 AI 商家工作台」或「登录灵枢 AI 管理控制台」） */
  title: string;
  /** 可选副标题 */
  subtitle?: string;
  /** 端变体：商家端（4 经营价值浮卡）或管理端（4 治理价值浮卡） */
  variant?: 'merchant' | 'admin';
  /** 右上角可选辅助链接（商家端可放「帮助中心」，管理端留空） */
  headerRight?: ReactNode;
  /** 左侧品牌价值区亮点标签 */
  highlights?: readonly string[];
  /** 表单底部可选权益横条（商家端用于展示「9.9 元企业认证立返 50 元算力积分」） */
  promoBanner?: ReactNode;
  /** 底部信任背书项，默认 4 项企业级保障 */
  trustBadges?: readonly string[];
  /** 底部合规信任标语 */
  footerNote?: string;
  children: ReactNode;
}

const DEFAULT_TRUST_BADGES = [
  '数据安全合规',
  '企业级稳定',
  '多租户隔离',
  '可信可靠',
] as const;

const TRUST_ICONS = [ShieldCheck, Server, Lock, CheckCircle2] as const;

/**
 * 飞书风全屏轻盈双栏认证页壳层：
 * 左栏通透冰蓝/青渐变画布 + 2×2 悬浮价值卡，右栏纯白无框极简表单区，窄屏自动隐藏左栏
 */
export function AuthLayout(props: AuthLayoutProps) {
  const variant = props.variant ?? 'merchant';
  const trustBadges = props.trustBadges ?? DEFAULT_TRUST_BADGES;

  return (
    <div className="grid min-h-screen grid-cols-1 bg-surface text-content lg:grid-cols-[minmax(440px,46%)_1fr]">
      <AuthVisualShowcase variant={variant} highlights={props.highlights} />

      <section className="flex min-h-screen flex-col bg-surface px-6 py-6 sm:px-10">
        {/* 顶部轻量栏：窄屏展示 Logo，桌面端右侧仅按需渲染辅助动作 */}
        <header className="flex h-10 shrink-0 items-center justify-between">
          <div className="lg:hidden">
            <BrandLogo size="sm" />
          </div>
          <div className="ml-auto flex items-center gap-3">{props.headerRight}</div>
        </header>

        {/* 居中极简纯白表单区（无多余厚重卡片嵌套，复刻飞书轻盈通透感） */}
        <main id="main-content" className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-6">
          <div className="mb-7 space-y-1.5">
            <h1 className="text-[24px] font-semibold tracking-tight text-content">{props.title}</h1>
            {props.subtitle ? (
              <p className="text-body text-content-muted">{props.subtitle}</p>
            ) : null}
          </div>

          {props.children}

          {props.promoBanner ? (
            <div className="mt-6 rounded-xl bg-surface-selected/60 px-4 py-3">
              {props.promoBanner}
            </div>
          ) : null}
        </main>

        {/* 底部轻量化信任背书 */}
        <footer className="flex shrink-0 flex-wrap items-center justify-center gap-x-5 gap-y-1.5 pt-4 text-label text-content-muted">
          {trustBadges.map((badge, index) => {
            const Icon = TRUST_ICONS[index % TRUST_ICONS.length]!;
            return (
              <span key={badge} className="inline-flex items-center gap-1">
                <Icon className="h-3.5 w-3.5 text-brand/80" strokeWidth={1.75} aria-hidden="true" />
                <span>{badge}</span>
              </span>
            );
          })}
          {props.footerNote ? <span className="hidden sm:inline">· {props.footerNote}</span> : null}
        </footer>
      </section>
    </div>
  );
}
