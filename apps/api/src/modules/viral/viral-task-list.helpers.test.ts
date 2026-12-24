import { describe, expect, it } from 'vitest';
import { toViralTaskListItems } from './viral-task-list.helpers.js';

describe('toViralTaskListItems', () => {
  it('aggregates format, platforms, worst compliance and action item ids', () => {
    const items = toViralTaskListItems(
      [
        {
          id: 'vtsk_1',
          storeId: 'str_1',
          sourceType: 'RADAR_BENCHMARK',
          title: '静安冬季护理',
          status: 'NEED_HUMAN',
          updatedAt: new Date('2026-12-01T00:00:00.000Z'),
        },
      ],
      [
        {
          taskId: 'vtsk_1',
          platform: 'douyin',
          contentFormat: 'LIGHT_VIDEO',
          complianceStatus: 'PASS',
        },
        {
          taskId: 'vtsk_1',
          platform: 'xiaohongshu',
          contentFormat: 'IMAGE_NOTE',
          complianceStatus: 'WARNING',
        },
      ],
      [
        { id: 'vpub_human', taskId: 'vtsk_1', status: 'NEED_HUMAN' },
        { id: 'vpub_ok', taskId: 'vtsk_1', status: 'PUBLISHED' },
      ],
    );

    expect(items).toEqual([
      expect.objectContaining({
        id: 'vtsk_1',
        contentFormat: 'LIGHT_VIDEO',
        platforms: ['douyin', 'xiaohongshu'],
        complianceStatus: 'WARNING',
        needHumanItemId: 'vpub_human',
        reconcileItemId: null,
      }),
    ]);
  });
});
