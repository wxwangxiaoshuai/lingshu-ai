import type { ReactNode } from 'react';
import { BrandMark } from '../brand-logo.js';
import { AuthTeamStage } from './auth-team-stage.js';

export interface AuthLayoutProps {
  /** 登录/注册/找回/邀请主标题 */
  title: string;
  subtitle?: string;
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
  children: ReactNode;
}

/**
 * 认证页骨架（1:1 复刻 960 冻结原型）：
 * - merchant：左侧 1.1fr 数字团队机甲舞台（AuthTeamStage）+ 右侧 1fr 纯白简洁表单列（auth.html）
 * - admin：全屏居中轻光斑底 + 420px 半透明白卡，无左侧营销区（admin-login.html）
 */
export function AuthLayout(props: AuthLayoutProps) {
  const variant = props.variant ?? 'merchant';
  const perk = props.perk ?? props.promoBanner;

  if (variant === 'admin') {
    return (
      <div className="auth-admin-shell">
        <main id="main-content" className="auth-admin-card">
          <div className="flex items-center gap-2.5 text-section font-bold text-content" translate="no">
            <BrandMark size={26} title="" />
            <span>灵枢 AI</span>
          </div>
          <h1 className="mt-6 text-heading font-semibold tracking-tight text-content">{props.title}</h1>
          {props.subtitle ? (
            <p className="mt-1 mb-4 text-body text-content-muted">{props.subtitle}</p>
          ) : null}
          {props.children}
        </main>
      </div>
    );
  }

  return (
    <div className="auth-team-shell">
      <AuthTeamStage />
      <section className="auth-team-form-area">
        {props.headerRight ? (
          <div className="mb-4 flex justify-end">{props.headerRight}</div>
        ) : null}
        <main id="main-content" className="auth-team-form-inner">
          <h1 className="text-display font-semibold tracking-tight text-content">{props.title}</h1>
          {props.subtitle ? (
            <p className="mt-1.5 mb-5 text-label text-content-muted">{props.subtitle}</p>
          ) : null}
          {props.children}
          {perk ? (
            <div className="mt-5 rounded-md bg-surface-selected px-3.5 py-2.5">{perk}</div>
          ) : null}
        </main>
      </section>
    </div>
  );
}
