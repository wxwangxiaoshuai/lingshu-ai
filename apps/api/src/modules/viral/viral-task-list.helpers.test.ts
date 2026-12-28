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
          id: 'vdrf_1',
          taskId: 'vtsk_1',
          platform: 'douyin',
          contentFormat: 'LIGHT_VIDEO',
          complianceStatus: 'PASS',
        },
        {
          id: 'vdrf_2',
          taskId: 'vtsk_1',
          platform: 'xiaohongshu',
          contentFormat: 'IMAGE_NOTE',
          complianceStatus: 'WARNING',
        },
      ],
      [
        {
          id: 'vpub_human',
          taskId: 'vtsk_1',
          platform: 'douyin',
          accountDisplayName: '抖音主号',
          status: 'NEED_HUMAN',
        },
        {
          id: 'vpub_ok',
          taskId: 'vtsk_1',
          platform: 'xiaohongshu',
          accountDisplayName: '小红书主号',
          status: 'PUBLISHED',
        },
        {
          id: 'vpub_hidden',
          taskId: 'vtsk_1',
          platform: 'wechat_channels',
          accountDisplayName: '已归档号',
          status: 'FAILED',
          hiddenFromList: true,
        },
      ],
    );

    expect(items).toEqual([
      expect.objectContaining({
        id: 'vtsk_1',
        contentFormat: 'LIGHT_VIDEO',
        platforms: ['douyin', 'xiaohongshu'],
        draftIds: ['vdrf_1', 'vdrf_2'],
        complianceStatus: 'WARNING',
        needHumanItemId: 'vpub_human',
        reconcileItemId: null,
        publishItems: [
          expect.objectContaining({ id: 'vpub_human', platform: 'douyin', status: 'NEED_HUMAN' }),
          expect.objectContaining({ id: 'vpub_ok', platform: 'xiaohongshu', status: 'PUBLISHED' }),
        ],
      }),
    ]);
  });
});
