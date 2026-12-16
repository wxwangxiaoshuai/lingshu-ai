import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AppErrorBoundary,
  AppShell,
  AuthLayout,
  ComingSoonState,
  EmptyState,
  ErrorPage,
  FormField,
  PageContainer,
  PageSkeleton,
  PasswordInput,
  Popover,
  TextInput,
  TooltipProvider,
  toast,
  type AppShellNavGroup,
  type ErrorPageVariant,
  type RenderNavLink,
} from './index.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.localStorage?.clear();
});

const SAMPLE_GROUPS: readonly AppShellNavGroup[] = [
  {
    id: 'main',
    items: [
      { id: 'workbench', label: 'AI 经营总管家', path: '/workbench', icon: <span>W</span> },
      { id: 'approvals', label: '审批中心', path: '/approvals', icon: <span>A</span>, badge: 3 },
      { id: 'settings', label: '设置', path: '/settings', icon: <span>S</span> },
    ],
  },
];

describe('@lingshu/ui 共享壳层与统一状态组件', () => {
  it('ErrorPage 应完整覆盖 6 类变体默认文案、主/次按钮回调、默认 Toast 与 429 倒计时恢复', () => {
    const cases: Array<{ variant: ErrorPageVariant; title: string; primary: string; secondary: string }> = [
      { variant: '401', title: '登录已失效', primary: '重新登录', secondary: '返回首页' },
      { variant: '403', title: '你暂时没有访问权限', primary: '如何开通', secondary: '返回总管家' },
      { variant: '404', title: '找不到这个页面', primary: '返回总管家', secondary: '返回上一页' },
      { variant: '429', title: '操作过于频繁', primary: '稍后再试', secondary: '查看限流说明' },
      { variant: '500', title: '暂时无法连接服务', primary: '重试', secondary: '去登录' },
      { variant: 'network', title: '网络已断开', primary: '重新连接', secondary: '检查网络' },
    ];

    for (const item of cases) {
      const onPrimary = vi.fn();
      const onSecondary = vi.fn();
      render(
        <ErrorPage
          variant={item.variant}
          onPrimaryAction={onPrimary}
          onSecondaryAction={onSecondary}
        />,
      );
      expect(screen.getByRole('heading', { name: item.title })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: item.primary }));
      fireEvent.click(screen.getByRole('button', { name: item.secondary }));
      expect(onPrimary).toHaveBeenCalledTimes(1);
      expect(onSecondary).toHaveBeenCalledTimes(1);
      cleanup();
    }

    // 内置默认 Toast 反馈（未传回调时不出现死按钮）
    const toastSpy = vi.spyOn(toast, 'info').mockImplementation(() => '');
    render(<ErrorPage variant="403" />);
    fireEvent.click(screen.getByRole('button', { name: '如何开通' }));
    expect(toastSpy).toHaveBeenCalledWith('请联系企业主理人或平台管理员开通权限');
    cleanup();

    render(<ErrorPage variant="500" />);
    fireEvent.click(screen.getByRole('button', { name: '去登录' }));
    expect(toastSpy).toHaveBeenCalledTimes(2);
    cleanup();

    // 429 倒计时归零后重新启用主按钮
    vi.useFakeTimers();
    const onRetry = vi.fn();
    render(<ErrorPage variant="429" retryAfterSeconds={2} onPrimaryAction={onRetry} />);
    const disabledBtn = screen.getByRole('button', { name: '稍后再试（2s）' }) as HTMLButtonElement;
    expect(disabledBtn.disabled).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect((screen.getByRole('button', { name: '稍后再试（1s）' }) as HTMLButtonElement).disabled).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const enabledBtn = screen.getByRole('button', { name: '稍后再试' }) as HTMLButtonElement;
    expect(enabledBtn.disabled).toBe(false);
    fireEvent.click(enabledBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('AppErrorBoundary 应捕获子树渲染异常并降级展示 500 错误页', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onReload = vi.fn();
    function BrokenChild(): never {
      throw new Error('模拟渲染崩溃');
    }

    render(
      <AppErrorBoundary onReload={onReload}>
        <BrokenChild />
      </AppErrorBoundary>,
    );

    expect(screen.getByRole('heading', { name: '暂时无法连接服务' })).toBeTruthy();
    expect(screen.getByText('模拟渲染崩溃')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onReload).toHaveBeenCalledTimes(1);
    consoleErrorSpy.mockRestore();
  });

  it('Popover 组合 tooltip 时仍可正常点击打开并渲染弹出内容', () => {
    render(
      <TooltipProvider>
        <Popover
          tooltip="切换门店：静安旗舰店"
          trigger={<button type="button">门店图标</button>}
        >
          <div>徐汇体验店</div>
        </Popover>
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '门店图标' }));
    expect(screen.getByText('徐汇体验店')).toBeTruthy();
  });

  it('AppShell sidebar 布局应支持 Skip Link、激活态高亮、桌面折叠、窄屏抽屉 ESC 关闭与 ⌘K/Ctrl+K 冲突保护', async () => {
    const onSearch = vi.fn();
    render(
      <AppShell
        sidebarVariant="merchant"
        storageKey="test.sidebar.collapsed"
        navAriaLabel="商家端导航"
        brand={<span>灵枢 AI</span>}
        searchPlaceholder="搜索客户、任务、内容…"
        onSearchTrigger={onSearch}
        topbarTrailing={<button type="button">头像</button>}
        navGroups={SAMPLE_GROUPS}
        activePath="/settings/stores"
        renderNavLink={({ item, active, onSelect, className, children }) => (
          <a
            href={item.path}
            aria-current={active ? 'page' : undefined}
            aria-label={item.label}
            className={className}
            onClick={(e) => {
              e.preventDefault();
              onSelect();
            }}
          >
            {children}
          </a>
        )}
      >
        <PageContainer title="门店管理">
          <input aria-label="测试输入框" />
        </PageContainer>
      </AppShell>,
    );

    expect(screen.getByRole('link', { name: '跳到主内容' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: '商家端导航' })).toBeTruthy();
    expect(screen.getByRole('main')).toBeTruthy();

    const settingsLink = screen.getByRole('link', { name: '设置' });
    expect(settingsLink.getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('3')).toBeTruthy();

    const toggleBtn = screen.getByRole('button', { name: '收起导航栏' });
    fireEvent.click(toggleBtn);
    expect(screen.getByRole('button', { name: '展开导航栏' })).toBeTruthy();
    expect(globalThis.localStorage.getItem('test.sidebar.collapsed')).toBe('1');

    // 普通焦点触发 ⌘K / Ctrl+K
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(onSearch).toHaveBeenCalledTimes(1);

    // 输入框内跳过
    const input = screen.getByLabelText('测试输入框');
    fireEvent.keyDown(input, { key: 'k', ctrlKey: true });
    expect(onSearch).toHaveBeenCalledTimes(1);

    // 打开窄屏抽屉（[role="dialog"]）时跳过 ⌘K，按 ESC 关闭并返还焦点
    const drawerTrigger = screen.getByRole('button', { name: '打开导航栏' });
    fireEvent.click(drawerTrigger);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(onSearch).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(drawerTrigger);
    });
  });

  it('普通画布的顶部横幅占独立一行，沉浸式画布仍浮在内容之上', () => {
    const navLink: RenderNavLink = ({ item, className, children }) => (
      <a href={item.path} className={className}>{children}</a>
    );
    const shell = (canvasMode: 'standard' | 'immersive') => (
      <AppShell
        sidebarVariant="merchant"
        storageKey={`test.banner.${canvasMode}`}
        navAriaLabel="商家端导航"
        brand={<span>灵枢 AI</span>}
        navGroups={SAMPLE_GROUPS}
        activePath="/settings/stores"
        canvasMode={canvasMode}
        topBanner={<div role="status">方案已到期，宽限期还剩 3 天</div>}
        renderNavLink={navLink}
      >
        <nav aria-label="设置子导航">门店管理</nav>
      </AppShell>
    );

    const { rerender } = render(shell('standard'));
    const status = screen.getByRole('status');
    expect(status.parentElement?.className).not.toContain('absolute');
    expect(status.compareDocumentPosition(screen.getByRole('navigation', { name: '设置子导航' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    rerender(shell('immersive'));
    expect(screen.getByRole('status').parentElement?.className).toContain('absolute');
  });

  it('AuthLayout、PageSkeleton、EmptyState 与 ComingSoonState 应正常渲染', () => {
    const onBack = vi.fn();
    render(
      <AuthLayout title="登录灵枢 AI">
        <p>认证占位内容</p>
      </AuthLayout>,
    );
    expect(screen.getByRole('link', { name: '跳到主内容' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: /一支数字团队/ })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '登录灵枢 AI' })).toBeTruthy();
    cleanup();

    render(
      <AuthLayout title="受邀加入「云栖装饰」" subtitle="滨江店 · 运营人员 · 需主理人审核" subtitleVariant="notice">
        <p>邀请表单</p>
      </AuthLayout>,
    );
    expect(document.querySelector('.auth-notice')?.textContent).toBe('滨江店 · 运营人员 · 需主理人审核');
    expect(screen.getByText('灵枢 AI')).toBeTruthy();
    cleanup();

    render(
      <>
        <PageSkeleton variant="dashboard" />
        <EmptyState title="暂无门店" description="请先添加门店" />
        <ComingSoonState
          moduleName="经营驾驶舱"
          description="AI 经营简报与核心指标洞察"
          homeLabel="AI 经营总管家"
          onBackHome={onBack}
        />
      </>,
    );
    expect(screen.getByRole('heading', { name: '暂无门店' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '经营驾驶舱即将上线' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '返回 AI 经营总管家' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('AuthLayout 支持商家/管理端变体、权益横条与信任背书，PasswordInput 支持前缀图标与显隐切换', () => {
    render(
      <AuthLayout
        title="欢迎登录灵枢 AI 企业经营平台"
        variant="merchant"
        promoBanner={<span>示例权益说明</span>}
      >
        <FormField label="手机号">
          {(control) => <TextInput {...control} prefixIcon={<span>📱</span>} placeholder="请输入手机号" />}
        </FormField>
        <FormField label="登录密码">
          {(control) => <PasswordInput {...control} prefixIcon={<span>🔒</span>} placeholder="请输入密码" />}
        </FormField>
      </AuthLayout>,
    );

    expect(screen.getByText('示例权益说明')).toBeTruthy();
    expect(screen.getByText('灵枢 AI')).toBeTruthy();

    const pwdInput = screen.getByPlaceholderText('请输入密码') as HTMLInputElement;
    expect(pwdInput.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
    expect(pwdInput.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: '隐藏密码' }));
    expect(pwdInput.type).toBe('password');
    cleanup();

    render(
      <AuthLayout title="登录管理控制台" variant="admin">
        <p>管理员表单</p>
      </AuthLayout>,
    );
    expect(screen.getByRole('heading', { level: 1, name: '登录管理控制台' })).toBeTruthy();
    expect(screen.getByText('管理员表单')).toBeTruthy();
  });
});
