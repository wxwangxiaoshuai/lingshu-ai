import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LibraryDrop } from './media-library.js';

afterEach(cleanup);

describe('LibraryDrop', () => {
  it('上传热区按内容撑开，避免固定按钮高度把限制说明挤出边框', () => {
    render(<LibraryDrop choose={() => undefined} disabled={false} trial={false} />);
    const drop = screen.getByRole('button', { name: /拖放文件到这里/ });
    expect(drop.className).toContain('h-auto');
    expect(drop.className).not.toContain('h-control-md');
    expect(drop.className).toContain('flex-col');
    expect(screen.getByText('图片 ≤ 20 MB')).toBeTruthy();
    expect(screen.getByText('视频 ≤ 200 MB · 5 分钟')).toBeTruthy();
  });
});
