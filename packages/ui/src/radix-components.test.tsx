import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Button,
  FormField,
  SelectInput,
  StepRail,
  TextInput,
  Textarea,
  UnderlineTabs,
} from './index.js';

afterEach(cleanup);

describe('@lingshu/ui Radix UI + shadcn 公用组件', () => {
  it('Button 支持 ghost/link/icon 变体、loading 与 asChild(Slot)', () => {
    const onClick = vi.fn();
    render(
      <div>
        <Button variant="ghost" size="icon" aria-label="更多" onClick={onClick}>
          ⋯
        </Button>
        <Button variant="link" onClick={onClick}>
          重置
        </Button>
        <Button asChild variant="primary">
          <a href="#go">跳转</a>
        </Button>
      </div>,
    );

    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(onClick).toHaveBeenCalledTimes(2);
    const linkBtn = screen.getByRole('link', { name: '跳转' });
    expect(linkBtn).toHaveAttribute('href', '#go');
    // 回归防呆：tailwind-merge 不得将 text-body 误判为 text-color 从而吞掉 text-on-action（确保 primary 按钮始终蓝底白字）
    expect(linkBtn.className).toContain('bg-brand');
    expect(linkBtn.className).toContain('text-on-action');
    expect(linkBtn.className).toContain('text-body');
  });

  it('SelectInput 在含空值选项时透明映射空字符串，不含空值项时正常展示 placeholder', () => {
    const onFilterChange = vi.fn();
    const onRegisterChange = vi.fn();
    render(
      <div>
        <SelectInput
          aria-label="状态筛选"
          value=""
          onValueChange={onFilterChange}
          options={[
            { value: '', label: '全部状态' },
            { value: 'ACTIVE', label: '正常' },
          ]}
        />
        <FormField label="所属行业">
          {(control) => (
            <SelectInput
              {...control}
              value=""
              placeholder="请选择所属行业"
              onValueChange={onRegisterChange}
              options={[
                { value: 'catering', label: '餐饮美食' },
                { value: 'retail', label: '本地零售' },
              ]}
            />
          )}
        </FormField>
      </div>,
    );

    expect(screen.getByRole('combobox', { name: '状态筛选' })).toHaveTextContent('全部状态');
    expect(screen.getByRole('combobox', { name: '所属行业' })).toHaveTextContent('请选择所属行业');
  });

  it('SelectInput 无空值项时支持受控值选中与重置清空回 placeholder', () => {
    const { rerender } = render(
      <SelectInput
        aria-label="行业选择"
        value="catering"
        placeholder="请选择所属行业"
        onValueChange={() => {}}
        options={[
          { value: 'catering', label: '餐饮美食' },
          { value: 'retail', label: '本地零售' },
        ]}
      />,
    );
    expect(screen.getByRole('combobox', { name: '行业选择' })).toHaveTextContent('餐饮美食');

    rerender(
      <SelectInput
        aria-label="行业选择"
        value=""
        placeholder="请选择所属行业"
        onValueChange={() => {}}
        options={[
          { value: 'catering', label: '餐饮美食' },
          { value: 'retail', label: '本地零售' },
        ]}
      />,
    );
    expect(screen.getByRole('combobox', { name: '行业选择' })).toHaveTextContent('请选择所属行业');
  });

  it('Textarea 与 FormField 联动透传 aria-invalid', () => {
    render(
      <FormField label="冻结原因" error="原因不能为空">
        {(control) => <Textarea {...control} placeholder="请输入原因" />}
      </FormField>,
    );
    const area = screen.getByLabelText('冻结原因');
    expect(area).toHaveAttribute('aria-invalid', 'true');
  });

  it('DropdownMenu 支持 pointerDown 打开并触发 menuitem 回调', () => {
    const onAction = vi.fn();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon" aria-label="更多操作">
            ⋯
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem tone="danger" onSelect={onAction}>
            强制下线
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作' }), { button: 0, ctrlKey: false });
    const item = screen.getByRole('menuitem', { name: '强制下线' });
    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('UnderlineTabs 基于 Radix Tabs 支持鼠标与受控切换', () => {
    const onChange = vi.fn();
    render(
      <UnderlineTabs
        ariaLabel="登录方式"
        value="sms"
        onChange={onChange}
        items={[
          { value: 'sms', label: '验证码登录' },
          { value: 'password', label: '密码登录' },
        ]}
      />,
    );
    fireEvent.mouseDown(screen.getByRole('tab', { name: '密码登录' }), { button: 0 });
    expect(onChange).toHaveBeenCalledWith('password');
  });

  it('TextInput 支持通过 cn() 确定覆盖外壳高度类，StepRail 区分四态指示与 aria-current', () => {
    render(
      <div>
        <TextInput aria-label="登录手机号" className="h-control-auth" />
        <StepRail
          label="执行步骤"
          steps={[
            { id: '1', label: '读取素材', status: 'complete' },
            { id: '2', label: '生成方案', status: 'current' },
            { id: '3', label: '合规审核', status: 'blocked' },
            { id: '4', label: '发布归档', status: 'pending' },
          ]}
        />
      </div>,
    );

    const inputShell = screen.getByLabelText('登录手机号').parentElement!;
    expect(inputShell.className).toContain('h-control-auth');
    expect(inputShell.className).not.toContain('h-control-lg');

    const currentStep = screen.getByText('生成方案').closest('li')!;
    expect(currentStep).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('已完成')).toBeTruthy();
    expect(screen.getByText('进行中')).toBeTruthy();
    expect(screen.getByText('受阻')).toBeTruthy();
    expect(screen.getByText('待处理')).toBeTruthy();
  });
});
