import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileUploader, type UploadAttempt, type UploadedFile } from './file-uploader.js';

const ACCEPT = ['image/png', 'image/jpeg', 'application/pdf'] as const;
const MAX = 10 * 1024 * 1024;

function png(name = 'license.png', content = 'png-bytes'): File {
  return new File([content], name, { type: 'image/png' });
}

function renderUploader(opts?: {
  maxCount?: number;
  value?: readonly UploadedFile[];
  onUpload?: FileUploaderPropsUpload;
  onRemove?: (fileId: string) => void;
}) {
  const onUpload = opts?.onUpload ?? vi.fn(async () => ({ fileId: 'file_1', name: 'license.png', sizeBytes: 9 }));
  const onPreview = vi.fn(async () => 'https://files.example/license');
  const onRemove = opts?.onRemove ?? vi.fn();
  render(
    <FileUploader
      label="营业执照"
      accept={ACCEPT}
      maxSizeBytes={MAX}
      maxCount={opts?.maxCount}
      value={opts?.value ?? []}
      onUpload={onUpload}
      onPreview={onPreview}
      onRemove={onRemove}
    />,
  );
  return { onUpload, onPreview, onRemove };
}

type FileUploaderPropsUpload = (
  file: File,
  attempt: UploadAttempt,
  onProgress: (ratio: number) => void,
  signal: AbortSignal,
) => Promise<UploadedFile>;

function pick(file: File) {
  const input = document.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('缺少文件输入');
  fireEvent.change(input, { target: { files: [file] } });
}

afterEach(cleanup);

describe('FileUploader', () => {
  it('非法类型不调用 onUpload，并原位说明原因', () => {
    const { onUpload } = renderUploader();
    pick(new File(['x'], 'note.txt', { type: 'text/plain' }));
    expect(onUpload).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('文件类型不符合要求');
  });

  it('上传中展示进度，取消会中止且不留下失败', async () => {
    let signal: AbortSignal | undefined;
    const onUpload: FileUploaderPropsUpload = (_file, _attempt, onProgress, nextSignal) => {
      signal = nextSignal;
      onProgress(0.4);
      return new Promise(() => undefined);
    };
    renderUploader({ onUpload });
    pick(png());
    expect(await screen.findByRole('progressbar', { name: '上传进度' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(signal?.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByRole('progressbar', { name: '上传进度' })).toBeNull());
  });

  it('失败后重试复用同一把幂等键', async () => {
    const keys: string[] = [];
    let fail = true;
    const onUpload: FileUploaderPropsUpload = async (_file, attempt) => {
      keys.push(attempt.key);
      if (fail) {
        fail = false;
        throw new Error('上传失败');
      }
      return { fileId: 'file_1', name: 'license.png', sizeBytes: 9 };
    };
    renderUploader({ onUpload });
    pick(png());
    expect(await screen.findByText('上传失败')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0]).toBe(keys[1]);
  });

  it('达到上限后不能再添加，状态区同步数量', () => {
    renderUploader({
      maxCount: 1,
      value: [{ fileId: 'file_1', name: 'license.png', sizeBytes: 2048 }],
    });
    expect(screen.getByRole('button', { name: '营业执照，选择文件' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('1/1')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('已选择 1 个文件');
  });

  it('键盘激活选择按钮会打开文件输入', () => {
    renderUploader();
    const choose = screen.getByRole('button', { name: '营业执照，选择文件' });
    const input = document.querySelector('input[type="file"]');
    const click = vi.spyOn(HTMLInputElement.prototype, 'click');
    fireEvent.keyDown(choose, { key: 'Enter' });
    expect(click).toHaveBeenCalled();
    expect(input).toBeTruthy();
    click.mockRestore();
  });

  it('预览把短时效地址交给新窗口，失败时原位提示', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { onPreview } = renderUploader({
      value: [{ fileId: 'file_1', name: 'license.png', sizeBytes: 10 }],
    });
    fireEvent.click(screen.getByRole('button', { name: '预览 license.png' }));
    await waitFor(() => expect(onPreview).toHaveBeenCalledWith('file_1'));
    expect(open).toHaveBeenCalledWith('https://files.example/license', '_blank', 'noopener,noreferrer');

    onPreview.mockRejectedValueOnce(new Error('预览签发失败'));
    fireEvent.click(screen.getByRole('button', { name: '预览 license.png' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('预览签发失败');
    open.mockRestore();
  });

  it('替换文件在上传取消时不移除原有文件', async () => {
    const onRemove = vi.fn();
    const onUpload: FileUploaderPropsUpload = () => new Promise(() => undefined);
    renderUploader({
      maxCount: 1,
      value: [{ fileId: 'file_old', name: 'old.png', sizeBytes: 10 }],
      onUpload,
      onRemove,
    });
    fireEvent.click(screen.getByRole('button', { name: '替换 old.png' }));
    pick(png('new.png'));
    expect(await screen.findByText('new.png')).toBeTruthy();
    expect(onRemove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('空 MIME 的 .md/.csv 文档按扩展名兜底放行，非图片不渲染 img 裂图且支持省略 onPreview', async () => {
    const onUpload = vi.fn(async (file: File) => ({
      fileId: 'file_md',
      name: file.name,
      sizeBytes: file.size,
      mimeType: 'text/markdown',
      previewUrl: 'https://files.example/manual.md',
    }));
    const onRemove = vi.fn();
    render(
      <FileUploader
        label="知识文档"
        accept={[
          'application/pdf',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'text/markdown',
          'text/csv',
        ]}
        maxSizeBytes={50 * 1024 * 1024}
        value={[
          {
            fileId: 'file_docx',
            name: 'handbook.docx',
            sizeBytes: 2048,
            mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            previewUrl: 'https://files.example/handbook.docx',
          },
        ]}
        maxCount={3}
        onUpload={onUpload}
        onRemove={onRemove}
      />,
    );
    // 非图片不渲染 <img>，且未传 onPreview 时隐藏预览按钮
    expect(document.querySelector('img')).toBeNull();
    expect(screen.queryByRole('button', { name: '预览 handbook.docx' })).toBeNull();

    // Windows 浏览器 .md 文件 file.type 可能为空
    pick(new File(['# 标题'], 'guide.md', { type: '' }));
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1));
  });
});
