import { useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { ArrowRight, Send, Sparkles } from 'lucide-react';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import { Button, Card, Heading, Icon, PageContainer, Surface, Text, Textarea, toast } from '@lingshu/ui';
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
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-8 px-6 py-12">
        <div className="space-y-2.5 text-center">
          <Surface tone="plain" radius="full" border="outline" className="mx-auto inline-flex max-w-60 items-center gap-1.5 px-3 py-1">
            <Icon tone="brand"><Sparkles className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" /></Icon>
            <Text size="label" weight="medium" tone="muted" truncate>{currentStore?.name ?? 'AI 经营工作台'}</Text>
          </Surface>
          <Heading level={1} size="display-sm">有什么经营任务需要协助？</Heading>
          <Text as="p" tone="muted">输入经营目标或选择下方场景，由数字员工协同推进</Text>
        </div>

        {/* 一体化输入容器（复用 @lingshu/ui Textarea 与 Button） */}
        <Surface tone="plain" radius="xl" border="hairline" elevation="card" className="p-4">
          <Textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label="输入经营目标"
            placeholder="描述你的经营目标，例如：为本周末策划 3 条小红书引流笔记并跟进高意向线索…"
            className="resize-none border-0 bg-transparent px-1 py-0.5 focus:border-0 focus:ring-0"
          />
          <Surface border="top-hairline" className="mt-2.5 flex flex-wrap items-center justify-between gap-2 pt-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {SAMPLE_PROMPTS.map((item) => (
                <Button key={item.label} type="button" variant="secondary" size="sm" onClick={() => setPrompt(item.text)}>
                  {item.label}
                </Button>
              ))}
            </div>
            <Button type="button" variant="primary" size="sm" onClick={handleSubmit} className="gap-1.5 px-3">
              <Send className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>发送</span>
            </Button>
          </Surface>
        </Surface>

        {quickEntries.length > 0 ? (
          <section aria-label="常用场景入口" className="space-y-3">
            <Heading level={2} size="section">快捷场景入口</Heading>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {quickEntries.map((entry) => (
                <Link key={entry.id} to={entry.path} className="block">
                  <Card interactive padding="md">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <Icon tone="brand">{entry.icon}</Icon>
                          <Text weight="medium">{entry.label}</Text>
                        </div>
                        <Text as="p" size="label" tone="muted" className="line-clamp-2">{entry.description}</Text>
                      </div>
                      <Icon tone="subtle"><ArrowRight className="mt-0.5 size-4" strokeWidth={1.75} aria-hidden="true" /></Icon>
                    </div>
                  </Card>
                </Link>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </PageContainer>
  );
}
