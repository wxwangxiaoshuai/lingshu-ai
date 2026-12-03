import { useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { ArrowRight, Send, Sparkles } from 'lucide-react';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import { Button, PageContainer, Textarea, toast } from '@lingshu/ui';
import { MERCHANT_PRIMARY_ROUTES } from '../router/routes';
import { useMerchantSession } from '../session/merchant-session';

const QUICK_ENTRY_IDS = ['dashboard', 'content', 'approvals', 'settings'] as const;

const SAMPLE_PROMPTS = [
  {
    label: '策划周末小红书笔记',
    text: '为本周末策划 3 条小红书引流笔记并跟进高意向线索',
  },
  {
    label: '汇总本周线索转化',
    text: '汇总本周门店各渠道线索转化率与待跟进客户清单',
  },
  {
    label: '制定会员复购活动',
    text: '制定下月会员复购活动方案与企微触达话术',
  },
] as const;

export function WorkbenchPage() {
  const { user, stores, currentStoreId } = useMerchantSession();
  const [prompt, setPrompt] = useState('');
  const currentStore = stores.find((s) => s.id === currentStoreId) ?? stores[0];

  const quickEntries = MERCHANT_PRIMARY_ROUTES.filter(
    (route) =>
      QUICK_ENTRY_IDS.includes(route.id as (typeof QUICK_ENTRY_IDS)[number]) &&
      user !== null &&
      hasAnyPermission(user.role, route.requiredPermissions),
  );

  const handleSubmit = () => {
    toast.info('AI 对话引擎接入中，请先通过左侧菜单管理门店与团队');
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      handleSubmit();
    }
  };

  return (
    <PageContainer mode="immersive">
      <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col justify-center gap-8 px-6 py-12">
        <div className="space-y-2.5 text-center">
          <div className="mx-auto inline-flex max-w-[240px] items-center gap-1.5 rounded-full bg-surface-subtle px-3 py-1 text-label font-medium text-content-muted">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-brand" strokeWidth={1.75} aria-hidden="true" />
            <span className="max-w-[200px] truncate">{currentStore?.name ?? 'AI 经营工作台'}</span>
          </div>
          <h1 className="text-[24px] font-semibold tracking-tight text-content">
            有什么经营任务需要协助？
          </h1>
          <p className="text-body text-content-muted">
            输入经营目标或选择下方场景，由数字员工协同推进
          </p>
        </div>

        {/* 一体化纯净输入容器（无嵌套套框，复用 @lingshu/ui Textarea 与 Button） */}
        <div className="rounded-xl border border-outline bg-surface p-3.5 shadow-card transition-[border-color,box-shadow] duration-150 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15">
          <Textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label="输入经营目标"
            placeholder="描述你的经营目标，例如：为本周末策划 3 条小红书引流笔记并跟进高意向线索…"
            className="resize-none border-0 bg-transparent px-1 py-0.5 text-body focus:border-0 focus:ring-0"
          />
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {SAMPLE_PROMPTS.map((item) => (
                <Button
                  key={item.label}
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setPrompt(item.text)}
                  className="bg-surface-subtle text-content-muted hover:bg-surface-selected hover:text-brand"
                >
                  {item.label}
                </Button>
              ))}
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={handleSubmit}
              className="gap-1.5 px-3"
            >
              <Send className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>发送</span>
            </Button>
          </div>
        </div>

        {quickEntries.length > 0 ? (
          <section aria-label="常用场景入口" className="space-y-3">
            <h2 className="text-label font-medium text-content-subtle">快捷场景入口</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {quickEntries.map((entry) => (
                <Link
                  key={entry.id}
                  to={entry.path}
                  className="group flex items-start justify-between gap-3 rounded-lg border border-outline bg-surface p-4 transition-[border-color,box-shadow] duration-150 hover:border-brand/40 hover:shadow-card"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-body font-medium text-content group-hover:text-brand">
                      <span className="text-brand" aria-hidden="true">{entry.icon}</span>
                      <span>{entry.label}</span>
                    </div>
                    <p className="line-clamp-2 text-label text-content-muted">{entry.description}</p>
                  </div>
                  <ArrowRight
                    className="mt-0.5 h-4 w-4 shrink-0 text-content-subtle transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-brand"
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
