import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { BrandLogo } from './brand-logo.js';

export interface AuthLayoutProps {
  /** 右侧卡片顶部标题（如「登录灵枢 AI 商家工作台」或「登录灵枢 AI 管理控制台」） */
  title: string;
  /** 可选副标题 */
  subtitle?: string;
  /** 顶栏右侧可选辅助链接（商家端可放「帮助中心」，管理端留空） */
  headerRight?: ReactNode;
  /** 左侧品牌价值区亮点标签，默认使用通用平台能力 */
  highlights?: readonly string[];
  /** 底部合规信任标语 */
  footerNote?: string;
  children: ReactNode;
}

const DEFAULT_HIGHLIGHTS = [
  '多 Agent 协同',
  '全域获客增长',
  '私域转化经营',
  '数据飞轮进化',
] as const;

/**
 * 双端独立认证页壳层（锚定 docs/ui/灵枢 AI 企业经营平台登录页-5.png）
 * 桌面端左右双栏（左：品牌价值与能力胶囊，右：居中白卡），窄屏（< 1024px）自动隐藏左栏
 */
export function AuthLayout(props: AuthLayoutProps) {
  const highlights = props.highlights ?? DEFAULT_HIGHLIGHTS;

  return (
    <div className="flex min-h-screen flex-col bg-surface text-content">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-hairline bg-surface px-6">
        <div className="flex items-center gap-3">
          <BrandLogo size="sm" />
          <span className="hidden border-l border-hairline pl-3 text-label text-content-muted sm:inline">
            连接全域流量，驱动数字员工自主经营
          </span>
        </div>
        {props.headerRight ? <div className="flex items-center gap-3">{props.headerRight}</div> : null}
      </header>

      <main id="main-content" className="grid flex-1 grid-cols-1 lg:grid-cols-2">
        <section
          aria-label="平台介绍"
          className="hidden flex-col justify-between bg-surface-selected/50 px-12 py-14 lg:flex"
        >
          <div className="max-w-[440px] space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full bg-surface px-3 py-1 text-label font-medium text-brand-action border border-outline">
              企业级 AI 自主经营底座
            </div>
            <div className="space-y-3">
              <h2 className="text-metric font-semibold leading-tight text-content">
                让数字员工成为您的全天候经营团队
              </h2>
              <p className="text-body leading-relaxed text-content-muted">
                从全域内容获客、线索跟进到私域转化与经营简报，所有关键决策提供透明算力预估与分级人工确认。
              </p>
            </div>
            <div className="flex flex-wrap gap-2 pt-2">
              {highlights.map((item) => (
                <span
                  key={item}
                  className="inline-flex items-center rounded-full border border-outline bg-surface px-3 py-1.5 text-label font-medium text-content"
                >
                  {item}
                </span>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 text-label text-content-muted">
            <ShieldCheck className="h-4 w-4 text-brand-action" strokeWidth={1.75} aria-hidden="true" />
            <span>多租户数据隔离 · 全链路合规审计 · 分级人工确认（HITL）</span>
          </div>
        </section>

        <section className="flex flex-col items-center justify-center bg-surface-subtle/50 px-6 py-12">
          <div className="w-full max-w-[440px] rounded-2xl border border-outline bg-surface p-8">
            <div className="mb-6 space-y-1.5">
              <h1 className="text-heading font-semibold text-content">{props.title}</h1>
              {props.subtitle ? (
                <p className="text-body text-content-muted">{props.subtitle}</p>
              ) : null}
            </div>
            {props.children}
          </div>
        </section>
      </main>

      <footer className="flex h-12 shrink-0 items-center justify-center border-t border-hairline bg-surface px-6 text-label text-content-muted">
        {props.footerNote ?? '灵枢 AI · 企业级数据安全与广告合规保障'}
      </footer>
    </div>
  );
}
