import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LocalFilePicker } from './local-file-picker.js';

describe('LocalFilePicker', () => {
  it('选择合法 CSV 文件后触发 onSelect 并重置 input.value 支持同名重选', () => {
    const onSelect = vi.fn();
    const { container } = render(
      <LocalFilePicker
        accept={['.csv', 'text/csv']}
        maxSizeBytes={1024}
        label="选择 CSV 文件"
        hint="支持 UTF-8 CSV，最大 1KB"
        onSelect={onSelect}
      />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['word\n第一'], 'words.csv', { type: 'text/csv' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onSelect).toHaveBeenCalledWith(file);
    expect(input.value).toBe('');
  });

  it('格式不符或体积超限时触发 onReject 且不调用 onSelect', () => {
    const onSelect = vi.fn();
    const onReject = vi.fn();
    const { container } = render(
      <LocalFilePicker
        accept={['.csv']}
        maxSizeBytes={10}
        onSelect={onSelect}
        onReject={onReject}
      />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;

    const badExt = new File(['abc'], 'bad.exe', { type: 'application/octet-stream' });
    fireEvent.change(input, { target: { files: [badExt] } });
    expect(onSelect).not.toHaveBeenCalled();
    expect(onReject).toHaveBeenLastCalledWith(expect.stringContaining('不支持的文件格式'));

    const tooBig = new File(['0123456789abcdef'], 'big.csv', { type: 'text/csv' });
    fireEvent.change(input, { target: { files: [tooBig] } });
    expect(onSelect).not.toHaveBeenCalled();
    expect(onReject).toHaveBeenLastCalledWith(expect.stringContaining('超过上限'));
  });

  it('使用语义化 button 触发文件选择以及已选文件清除', () => {
    const onClear = vi.fn();
    const { container } = render(
      <LocalFilePicker
        accept={['.csv']}
        selectedFileName="demo.csv"
        onSelect={vi.fn()}
        onClear={onClear}
      />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click').mockImplementation(() => undefined);

    const dropzone = screen.getByRole('button', { name: /重新选择文件/ });
    expect(dropzone.tagName).toBe('BUTTON');
    expect(dropzone.getAttribute('type')).toBe('button');
    fireEvent.click(dropzone);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '移除文件 demo.csv' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('toolbar 变体渲染为紧凑按钮且不展示虚线大区', () => {
    const { container } = render(
      <LocalFilePicker variant="toolbar" accept={['image/png']} label="附件" onSelect={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: '附件' })).toBeTruthy();
    expect(container.querySelector('.border-dashed')).toBeNull();
  });
});
