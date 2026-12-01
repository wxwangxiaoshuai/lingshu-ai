import { Link } from 'react-router';
import { ArrowRight, Sparkles } from 'lucide-react';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import { FeishuButton, LarkCard, PageContainer, StatusBadge, toast } from '@lingshu/ui';
import { MERCHANT_PRIMARY_ROUTES } from '../router/routes';
import { useMerchantSession } from '../session/merchant-session';

const QUICK_ENTRY_IDS = ['dashboard', 'content', 'approvals', 'settings'] as const;

export function WorkbenchPage() {
  const { user, stores, currentStoreId } = useMerchantSession();
  const currentStore = stores.find((s) => s.id === currentStoreId) ?? stores[0];

  const quickEntries = MERCHANT_PRIMARY_ROUTES.filter(
    (route) =>
      QUICK_ENTRY_IDS.includes(route.id as (typeof QUICK_ENTRY_IDS)[number]) &&
      user !== null &&
      hasAnyPermission(user.role, route.requiredPermissions),
  );

  return (
    <PageContainer mode="immersive">
      <div className="mx-auto flex w-full max-w-[820px] flex-1 flex-col justify-center gap-8 px-6 py-12">
        <div className="space-y-3 text-center">
          <div className="mx-auto inline-flex items-center gap-2 rounded-full bg-surface-selected px-3 py-1 text-label font-medium text-brand-action">
            <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>{currentStore ? `当前门店：${currentStore.name}` : 'AI-Native 自主经营工作台'}</span>
          </div>
          <h1 className="text-metric font-semibold text-content">AI 经营总管家</h1>
          <p className="text-section text-content-muted">
            连接全域流量，驱动数字员工自主经营
          </p>
          <p className="mx-auto max-w-[540px] text-body text-content-muted">
            AI 对话工作台将在后续版本上线，当前可先体验左侧场景导航与门店设置架构。
          </p>
        </div>

        <LarkCard className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-label font-medium text-content-muted">经营目标输入区（007 接入流式对话与 A2UI）</span>
            <StatusBadge tone="blue">即将上线</StatusBadge>
          </div>
          <div className="flex flex-col gap-3 rounded-xl border border-outline bg-surface-subtle/60 p-4 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-body text-content-muted">
              例如：为本周末策划 3 条小红书引流笔记并安排线索自动跟进…
            </span>
            <FeishuButton
              type="button"
              variant="primary"
              onClick={() => toast.info('AI 经营总管家流式对话将在后续版本上线')}
            >
              开始对话
            </FeishuButton>
          </div>
        </LarkCard>

        {quickEntries.length > 0 ? (
          <section aria-label="常用场景入口" className="space-y-3">
            <h2 className="text-label font-medium text-content-muted">快捷场景入口</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {quickEntries.map((entry) => (
                <Link
                  key={entry.id}
                  to={entry.path}
                  className="group flex items-start justify-between gap-3 rounded-2xl border border-outline bg-surface p-4 transition-colors hover:border-brand-action/40 hover:bg-surface-selected/30"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-body font-semibold text-content group-hover:text-brand-action">
                      <span className="text-brand-action" aria-hidden="true">{entry.icon}</span>
                      <span>{entry.label}</span>
                    </div>
                    <p className="line-clamp-2 text-label text-content-muted">{entry.description}</p>
                  </div>
                  <ArrowRight
                    className="mt-0.5 h-4 w-4 shrink-0 text-content-muted transition-transform group-hover:translate-x-0.5 group-hover:text-brand-action"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </Link>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </PageContainer>
  );
}
