import type { ReactNode } from 'react';
import { AuthVisualShowcase } from './auth-visual-showcase.js';
import { BrandLogo } from './brand-logo.js';

export interface AuthLayoutProps {
  /** 右侧表单顶部主标题 */
  title: string;
  /** 可选副标题 */
  subtitle?: string;
  /** 端变体：商家端或管理端 */
  variant?: 'merchant' | 'admin';
  /** 右上角可选辅助链接（商家端可放「帮助中心」，管理端留空） */
  headerRight?: ReactNode;
  /** 左侧底部安全与能力摘要项 */
  highlights?: readonly string[];
  /** 表单底部可选轻量权益提示 */
  promoBanner?: ReactNode;
  /** 底部低对比度信任注记项 */
  trustBadges?: readonly string[];
  /** 底部合规信任标语 */
  footerNote?: string;
  children: ReactNode;
}

const DEFAULT_TRUST_BADGES = [
  '数据安全合规',
  '企业级稳定',
  '多租户隔离',
] as const;

/**
 * 灵枢极简非对称双栏认证页壳层：
 * 左栏 42% 低饱和度品牌秩序视窗，右栏 58% 纯净白画布居中表单区，窄屏自动单栏
 */
export function AuthLayout(props: AuthLayoutProps) {
  const variant = props.variant ?? 'merchant';
  const trustBadges = props.trustBadges ?? DEFAULT_TRUST_BADGES;

  return (
    <div className="grid min-h-screen grid-cols-1 bg-surface text-content lg:grid-cols-[minmax(400px,42%)_1fr]">
      <AuthVisualShowcase variant={variant} highlights={props.highlights} />

      <section className="flex min-h-screen flex-col bg-surface px-6 py-6 sm:px-10">
        {/* 顶部轻量栏：窄屏展示 Logo，桌面端右侧仅按需渲染辅助动作 */}
        <header className="flex h-10 shrink-0 items-center justify-between">
          <div className="lg:hidden">
            <BrandLogo size="sm" />
          </div>
          <div className="ml-auto flex items-center gap-3">{props.headerRight}</div>
        </header>

        {/* 居中极简纯白表单区（视觉黄金位偏上，精准留白无多余嵌套框） */}
        <main id="main-content" className="mx-auto flex w-full max-w-[380px] flex-1 flex-col justify-center pb-12 pt-4">
          <div className="mb-7 space-y-1.5">
            <h1 className="text-[24px] font-semibold tracking-tight text-content">{props.title}</h1>
            {props.subtitle ? (
              <p className="text-body text-content-muted">{props.subtitle}</p>
            ) : null}
          </div>

          {props.children}

          {props.promoBanner ? (
            <div className="mt-6 rounded-md border border-brand/15 bg-surface-selected/50 px-3.5 py-2.5">
              {props.promoBanner}
            </div>
          ) : null}
        </main>

        {/* 底部极简低对比度信任信息 */}
        <footer className="flex shrink-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 pt-4 text-label text-content-subtle">
          <span>{trustBadges.join(' · ')}</span>
          {props.footerNote ? <span className="hidden sm:inline">· {props.footerNote}</span> : null}
        </footer>
      </section>
    </div>
  );
}
