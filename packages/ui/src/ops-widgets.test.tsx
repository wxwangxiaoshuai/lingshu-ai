import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Sparkles } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, buttonVariants } from './button.js';
import { CreditBucketRatioBar } from './credit-bucket-ratio-bar.js';
import { TooltipProvider } from './overlays.js';
import { NavList } from './shell/nav-list.js';
import { ComingSoonState } from './state-views.js';
import { VersionDiffTable } from './version-diff-table.js';

afterEach(cleanup);

describe('Button ai variant 对比度修复', () => {
  it('ai 变体移除 disabled:bg-none，禁用态与加载态保持渐变底与 opacity-50', () => {
    const cls = buttonVariants({ variant: 'ai' });
    expect(cls).toContain('bg-ai-solid');
    expect(cls).toContain('disabled:opacity-50');
    expect(cls).not.toContain('disabled:bg-none');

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
  it('管理端变体去除 tech-grid 与 ai 渐变按钮，改用 primary 按钮', () => {
    const { container } = render(
      <ComingSoonState
        variant="admin"
        moduleName="运营大盘"
        description="全平台指标接入中"
        homeLabel="系统概览"
        onBackHome={() => undefined}
      />,
    );
    expect(container.querySelector('.bg-tech-grid')).toBeNull();
    const backBtn = screen.getByRole('button', { name: '返回系统概览' });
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
