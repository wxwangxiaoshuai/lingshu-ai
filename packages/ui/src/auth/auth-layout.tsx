import type { ReactNode } from 'react';
import { BrandLogo } from '../brand-logo.js';
import { AuthHero } from './auth-hero.js';

export interface AuthLayoutProps {
  /** 右侧登录卡主标题 */
  title: string;
  subtitle?: string;
  variant?: 'merchant' | 'admin';
  /** 品牌标语：lead 常规字重，highlight 使用 AI 渐变文字（BR-03 唯一允许的文本场景） */
  tagline?: { readonly lead: string; readonly highlight: string };
  /** 标语下方一句价值说明 */
  taglineDescription?: string;
  /** 右上角辅助链接 */
  headerRight?: ReactNode;
  /** 新用户权益条：为空则整条隐藏（仅商家端） */
  perk?: ReactNode;
  /** 兼容旧写法：等价于 perk */
  promoBanner?: ReactNode;
  /** 底部信任项 */
  trustItems?: readonly string[];
  /** 兼容旧写法：等价于 trustItems */
  trustBadges?: readonly string[];
  footerNote?: string;
  children: ReactNode;
}

const DEFAULT_TRUST_ITEMS = ['数据安全合规', '企业级稳定', '多租户隔离'] as const;

const DEFAULT_TAGLINE = {
  merchant: { lead: '让经营，\n有一位', highlight: '全天候总管家' },
  admin: { lead: '安全可控的\n', highlight: '平台治理中枢' },
} as const;

const DEFAULT_DESCRIPTION = {
  merchant: '内容、获客、跟进、复购，交给数字员工去做；该你拍板的事，始终由你来定。',
  admin: '平台运行态势总览、租户与 AI 能力治理，一处掌握。',
} as const;

/**
 * 认证页骨架：左侧品牌标语 + 光效主视觉（< 1000px 隐藏），右侧白色登录卡。
 * 商家端与管理端复用同一骨架，注册 / 找回密码 / 邀请加入页直接继承。
 */
export function AuthLayout(props: AuthLayoutProps) {
  const variant = props.variant ?? 'merchant';
  const tagline = props.tagline ?? DEFAULT_TAGLINE[variant];
  const trustItems = props.trustItems ?? props.trustBadges ?? DEFAULT_TRUST_ITEMS;
  const perk = props.perk ?? props.promoBanner;

  return (
    <div className="grid min-h-screen grid-cols-1 bg-surface text-content min-[1000px]:grid-cols-2">
      <section
        aria-label="平台介绍"
        className="auth-stage-bg relative hidden flex-col overflow-hidden px-14 py-9 min-[1000px]:flex"
      >
        <BrandLogo size="md" />
        <div className="mt-auto space-y-4 pl-12">
          <h2 className="whitespace-pre-line text-display-lg font-bold leading-tight tracking-tight text-content">
            {tagline.lead}
            <span className="text-ai-gradient">{tagline.highlight}</span>
          </h2>
          <p className="max-w-md text-section text-content-muted">
            {props.taglineDescription ?? DEFAULT_DESCRIPTION[variant]}
          </p>
        </div>
        <div className="pl-12">
          <AuthHero variant={variant} />
        </div>
        <p className="mt-6 text-label text-content-subtle">© 2026 灵枢 AI · {trustItems.join(' · ')}</p>
      </section>

      <section className="flex min-h-screen flex-col bg-surface px-6 py-6 sm:px-10">
        <header className="flex h-10 shrink-0 items-center justify-between">
          <div className="min-[1000px]:hidden">
            <BrandLogo size="sm" />
          </div>
          <div className="ml-auto flex items-center gap-3">{props.headerRight}</div>
        </header>

        <main id="main-content" className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center pb-12 pt-4">
          <div className="rounded-xl border border-hairline bg-surface p-8 shadow-overlay">
            <div className="mb-6 space-y-1.5">
              <h1 className="text-heading font-semibold tracking-tight text-content">{props.title}</h1>
              {props.subtitle ? <p className="text-body text-content-muted">{props.subtitle}</p> : null}
            </div>
            {props.children}
            {perk ? <div className="mt-6 rounded-md bg-surface-selected px-3.5 py-2.5">{perk}</div> : null}
          </div>
        </main>

        <footer className="flex shrink-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 pt-4 text-label text-content-subtle min-[1000px]:hidden">
          <span>{trustItems.join(' · ')}</span>
          {props.footerNote ? <span className="hidden sm:inline">· {props.footerNote}</span> : null}
        </footer>
      </section>
    </div>
  );
}
