// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SkillCapsule } from './skill-capsule.js';
import { SkillPreparationEditor, SkillSample } from './skill-preparation-editor.js';

afterEach(cleanup);
it('交付样例统一使用受限 Markdown', () => {
  const content = '**合同**\n\n[站外](https://example.com)\n<img src=x>\n\n| 日期 | 次数 |\n| --- | --- |\n| 今天 | 3 |';
  const view = render(<SkillSample content={content} />);
  expect(view.container.querySelector('strong')?.textContent).toBe('合同');
  expect(screen.getByRole('table')).toBeTruthy();
  expect(view.container.querySelector('img,a,script')).toBeNull();
});

it('键盘切换技能与移除技能互不触发', async () => {
  const select = vi.fn();
  const remove = vi.fn();
  render(<SkillCapsule label="合同初审" icon={null} choices={[{ code: 'copy', label: '文案审校', select }]} remove={remove} />);
  fireEvent.keyDown(screen.getByRole('button', { name: '切换技能 合同初审' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('menuitem', { name: '文案审校' }));
  expect(select).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '移除 合同初审' }));
  expect(remove).toHaveBeenCalledOnce();
  expect(select).toHaveBeenCalledOnce();
});

it('三栏直接编辑，不展示来源或缺失处理', () => {
  const onChange = vi.fn();
  render(<SkillPreparationEditor title="样例" sample="**关键句**" onChange={onChange}
    value={{ boundarySummary: '不发布' }} />);
  expect(screen.getAllByRole('textbox')).toHaveLength(3);
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.change(screen.getByLabelText('你需要提供'), { target: { value: '原稿' } });
  expect(onChange).toHaveBeenCalledWith({ userProvides: '原稿', boundarySummary: '不发布' });
});
