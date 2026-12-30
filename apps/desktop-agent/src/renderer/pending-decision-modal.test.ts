import { describe, expect, it } from 'vitest';
import { shouldClosePendingModalAfterVideoResolve } from './App.js';

describe('921 待确认弹窗关闭判定（C-04）', () => {
  it('批量超长视频单行处理后仍有剩余视频时保持弹窗打开', () => {
    expect(shouldClosePendingModalAfterVideoResolve(1, 3, 0)).toBe(false);
    expect(shouldClosePendingModalAfterVideoResolve(2, 3, 0)).toBe(false);
  });

  it('处理完全部视频但仍存在待确认图片时保持弹窗打开以无缝切换至图片确认', () => {
    expect(shouldClosePendingModalAfterVideoResolve(1, 1, 2)).toBe(false);
    expect(shouldClosePendingModalAfterVideoResolve(3, 3, 1)).toBe(false);
  });

  it('处理完全部视频且无待确认图片时关闭弹窗', () => {
    expect(shouldClosePendingModalAfterVideoResolve(1, 1, 0)).toBe(true);
    expect(shouldClosePendingModalAfterVideoResolve(3, 3, 0)).toBe(true);
  });
});
