import type { ReactNode } from 'react';
import { BrandMark } from '../brand-logo.js';
import { SkipLink } from '../shell/skip-link.js';
import { AuthTeamStage } from './auth-team-stage.js';

export interface AuthLayoutProps {
  /** 登录/注册/找回/邀请主标题 */
  title: string;
  subtitle?: string;
  /** notice：邀请页浅色说明条（无图标）；plain：普通副标题 */
  subtitleVariant?: 'plain' | 'notice';
  variant?: 'merchant' | 'admin';
  /** 兼容旧入参（960 原型已固化数字团队视觉，保留类型兼容） */
  tagline?: { readonly lead: string; readonly highlight: string };
  taglineDescription?: string;
  headerRight?: ReactNode;
  /** 新用户权益条：为空则整条隐藏（仅商家端） */
  perk?: ReactNode;
  promoBanner?: ReactNode;
  trustItems?: readonly string[];
  trustBadges?: readonly string[];
  footerNote?: string;
  /** 标题上方的结果标记（邀请失效、申请已提交等） */
  leading?: ReactNode;
  children: ReactNode;
}

/** 表单列标题：商家端为 h2（左侧主张已是 h1），管理端为页面 h1 */
function AuthHeading(props: Pick<AuthLayoutProps, 'title' | 'subtitle' | 'subtitleVariant' | 'leading'> & { readonly variant: 'merchant' | 'admin' }) {
  const admin = props.variant === 'admin';
  const Title = admin ? 'h1' : 'h2';
  return (
    <>
      {props.leading ? <div className="mb-5">{props.leading}</div> : null}
      <Title className={admin
        ? 'mt-6 text-heading font-semibold tracking-tight text-content'
        : 'auth-team-form-title font-semibold tracking-tight text-content'}>
        {props.title}
      </Title>
      {props.subtitle ? (
        props.subtitleVariant === 'notice' ? (
          <p className="auth-notice">{props.subtitle}</p>
        ) : (
          <p className={admin ? 'mt-1 mb-4 text-body text-content-muted' : 'mt-1.5 mb-5 text-label text-content-muted'}>
            {props.subtitle}
          </p>
        )
      ) : null}
    </>
  );
}

/**
 * 认证页骨架（1:1 复刻 957 冻结原型 auth.html / admin-login.html）：
 * - merchant：左侧 h1 数字团队主张 + 右侧 h2 表单，保证标题从高到低
 * - admin：全屏居中轻光斑底 + 420px 半透明白卡，表单标题即页面 h1
 */
export function AuthLayout(props: AuthLayoutProps) {
  const variant = props.variant ?? 'merchant';
  const perk = props.perk ?? props.promoBanner;
  const heading = (
    <AuthHeading
      variant={variant}
      title={props.title}
      subtitle={props.subtitle}
      subtitleVariant={props.subtitleVariant}
      leading={props.leading}
    />
  );

  if (variant === 'admin') {
    return (
      <div className="auth-admin-shell">
        <SkipLink />
        <main id="main-content" tabIndex={-1} className="auth-admin-card auth-skip-target">
          <div className="flex items-center gap-2.5 text-section font-bold text-content" translate="no">
            <BrandMark size={26} title="" />
            <span>灵枢 AI</span>
          </div>
          {heading}
          {props.children}
        </main>
      </div>
    );
  }

  return (
    <div className="auth-team-shell">
      <SkipLink />
      <AuthTeamStage />
      <section className="auth-team-form-area">
        {props.headerRight ? (
          <div className="mb-4 flex justify-end">{props.headerRight}</div>
        ) : null}
        <main id="main-content" tabIndex={-1} className="auth-team-form-inner auth-skip-target">
          {heading}
          {props.children}
          {perk ? (
            <div className="mt-5 rounded-md bg-surface-selected px-3.5 py-2.5">{perk}</div>
          ) : null}
        </main>
      </section>
    </div>
  );
}

const RESULT_MARK = {
  success: { glyph: '✓', label: '已完成' },
  expired: { glyph: '!', label: '已失效' },
  loading: { glyph: '…', label: '正在读取' },
} as const;

/** 身份入口结果圆标（重置成功、等待审核、邀请失效、读取中共用同一枚） */
export function AuthResultMark({ status }: { readonly status: keyof typeof RESULT_MARK }) {
  const mark = RESULT_MARK[status];
  return (
    <div className="auth-result-mark" role="img" aria-label={mark.label}>
      {mark.glyph}
    </div>
  );
}
