import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Sparkles } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, buttonVariants } from './button.js';
import { CreditBucketRatioBar } from './credit-bucket-ratio-bar.js';
import { KeyValueList, MasterDetailLayout, SplitCompareLayout } from './layout-patterns.js';
import { TooltipProvider } from './overlays.js';
import { NavList } from './shell/nav-list.js';
import { ComingSoonState } from './state-views.js';
import { VersionDiffTable } from './version-diff-table.js';

afterEach(cleanup);

describe('Button V4 轻盈变体与通透禁用态', () => {
  it('ai 变体与 primary 统一为纯明亮科技蓝（禁用蓝青渐变）且禁用态保留雾蓝通透色相', () => {
    const cls = buttonVariants({ variant: 'ai' });
    expect(cls).toContain('bg-brand');
    expect(cls).not.toContain('bg-ai-solid');
    expect(cls).toContain('disabled:bg-brand-disabled-bg');
    expect(cls).toContain('disabled:text-brand-disabled-fg');
    expect(cls).not.toContain('disabled:bg-none');

    const primaryCls = buttonVariants({ variant: 'primary' });
    expect(primaryCls).toContain('disabled:bg-brand-disabled-bg');
    expect(primaryCls).toContain('disabled:text-brand-disabled-fg');

    const dangerOutlineCls = buttonVariants({ variant: 'danger-outline' });
    expect(dangerOutlineCls).toContain('disabled:bg-danger-disabled-bg');
    expect(dangerOutlineCls).toContain('disabled:text-danger-disabled-fg');

    render(
      <Button variant="ai" loading>
        让 AI 处理
      </Button>,
    );
    const btn = screen.getByRole('button');
    expect(btn.hasAttribute('disabled')).toBe(true);
    expect(btn.getAttribute('aria-busy')).toBe('true');
  });
});

describe('ComingSoonState 商家端与管理端变体', () => {
  it('商家端使用 FeedbackArt 插画与 AI 返回按钮；管理端克制无 tech-grid', () => {
    const { container: merchantRoot } = render(
      <ComingSoonState
        moduleName="经营驾驶舱"
        description="核心能力接入中"
        capabilities={['AI 每日经营简报']}
        homeLabel="AI 经营总管家"
        onBackHome={() => undefined}
      />,
    );
    expect(merchantRoot.querySelector('.feedback-art-stage')).toBeTruthy();
    expect(merchantRoot.querySelector('.bg-tech-grid')).toBeNull();
    expect(screen.getByRole('button', { name: '返回 AI 经营总管家' }).className).toContain('bg-brand');
    expect(screen.getByRole('button', { name: '返回 AI 经营总管家' }).className).not.toContain('bg-ai-solid');
    cleanup();

    const { container: adminRoot } = render(
      <ComingSoonState
        variant="admin"
        moduleName="运营大盘"
        description="全平台指标接入中"
        homeLabel="系统概览"
        onBackHome={() => undefined}
      />,
    );
    expect(adminRoot.querySelector('.bg-tech-grid')).toBeNull();
    const backBtn = screen.getByRole('button', { name: '返回 系统概览' });
    expect(backBtn.className).toContain('bg-brand');
    expect(backBtn.className).not.toContain('bg-ai-solid');
  });
});

describe('NavList comingSoonMenu 收敛菜单', () => {
  it('点击触发器展开未上线路由，选择子项后关闭并触发 onSelectItem', () => {
    const onSelectItem = vi.fn();
    render(
      <TooltipProvider>
        <NavList
          navAriaLabel="主导航"
          groups={[]}
          comingSoonMenu={{
            label: '即将上线',
            items: [
              { id: 'dashboard', label: '经营驾驶舱', path: '/dashboard', icon: <Sparkles className="h-4 w-4" /> },
            ],
          }}
          activePath="/workbench"
          collapsed={false}
          onSelectItem={onSelectItem}
          renderNavLink={({ item, onSelect, className, children }) => (
            <a
              href={item.path}
              className={className}
              onClick={(e) => {
                e.preventDefault();
                onSelect();
              }}
            >
              {children}
            </a>
          )}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /即将上线/ }));
    const link = screen.getByRole('link', { name: /经营驾驶舱/ });
    fireEvent.click(link);
    expect(onSelectItem).toHaveBeenCalledTimes(1);
  });
});

describe('VersionDiffTable', () => {
  it('支持仅看变更过滤，全部一致时展示统一无变更提示', () => {
    const { rerender } = render(
      <VersionDiffTable
        fromVersionLabel="v1"
        toVersionLabel="v2"
        rows={[
          { key: 'price', label: '月付价', before: '¥499', after: '¥549', changed: true, mono: true },
          { key: 'rate', label: '倍率', before: '1.0x', after: '1.0x', changed: false, mono: true },
        ]}
      />,
    );

    expect(screen.getByText('月付价')).toBeTruthy();
    expect(screen.getByText('倍率')).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: '仅看变更字段' }));
    expect(screen.getByText('月付价')).toBeTruthy();
    expect(screen.queryByText('倍率')).toBeNull();

    rerender(
      <VersionDiffTable
        fromVersionLabel="v1"
        toVersionLabel="v2"
        rows={[{ key: 'rate', label: '倍率', before: '1.0x', after: '1.0x', changed: false }]}
      />,
    );
    expect(screen.getByText('两个版本关键配置完全一致')).toBeTruthy();
  });
});

describe('CreditBucketRatioBar', () => {
  it('总点数为 0 时渲染等宽 0 与空槽，绝不出现 NaN%', () => {
    const { container } = render(
      <CreditBucketRatioBar
        totalPoints={0}
        segments={[
          { key: 'sub', label: '套餐月赠', points: 0, hue: 'blue' },
          { key: 'topup', label: '加油包', points: 0, hue: 'wathet' },
        ]}
      />,
    );
    expect(container.innerHTML).not.toContain('NaN');
    expect(screen.getByText('0 积分')).toBeTruthy();
  });
});

describe('SplitCompareLayout / MasterDetailLayout / KeyValueList', () => {
  it('SplitCompareLayout 渲染左右对照区域与标题', () => {
    render(
      <SplitCompareLayout
        left={{ title: '原始内容', content: <span>旧文案</span> }}
        right={{ title: '改写建议', content: <span>新文案</span> }}
      />,
    );
    expect(screen.getByRole('region', { name: '原始内容' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '改写建议' })).toBeTruthy();
    expect(screen.getByText('旧文案')).toBeTruthy();
    expect(screen.getByText('新文案')).toBeTruthy();
  });

  it('MasterDetailLayout 与 KeyValueList 正确渲染结构化摘要与空值占位', () => {
    render(
      <MasterDetailLayout
        master={<div>词库目录</div>}
        detail={
          <KeyValueList
            items={[
              { key: 'name', label: '企业名称', value: '灵枢示例餐饮' },
              { key: 'code', label: '信用代码', value: '', mono: true },
            ]}
          />
        }
      />,
    );
    expect(screen.getByText('词库目录')).toBeTruthy();
    expect(screen.getByText('灵枢示例餐饮')).toBeTruthy();
    expect(screen.getByText('—')).toBeTruthy();
  });
});
