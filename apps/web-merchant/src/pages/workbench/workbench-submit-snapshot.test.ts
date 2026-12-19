import type { FileId, SurfaceId } from '@lingshu/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  persistWorkbenchSubmitSnapshot,
  planWorkbenchRetry,
  promoteWorkbenchSubmitSnapshot,
  readWorkbenchSubmitSnapshot,
} from './workbench-submit-snapshot';

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('工作台发送快照', () => {
  it.each(['QuotaExceededError', 'SecurityError'])('存储异常 %s 时仍可完成会话绑定和原键重发', (name) => {
    const fail = () => { throw new DOMException('存储不可用', name); };
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail);
    if (name === 'SecurityError') {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(fail);
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(fail);
    }
    const snap = {
      clientRequestId: 'msg_retry', content: '原文', fileIds: [], skillCodes: [],
      connectorMode: 'AUTO', connectorIds: [], thinkingMode: 'AUTO', webSearchMode: 'AUTO',
      attachmentMetas: [], attachments: [],
    } as const;
    persistWorkbenchSubmitSnapshot(undefined, snap);
    promoteWorkbenchSubmitSnapshot('sess_retry');
    expect(readWorkbenchSubmitSnapshot('sess_retry')).toBeNull();
    expect(planWorkbenchRetry(undefined, snap)).toMatchObject({ kind: 'resend', snap: { clientRequestId: 'msg_retry' } });
  });

  it('刷新后仍能读回原请求身份和自定义空选连接器', () => {
    persistWorkbenchSubmitSnapshot(undefined, {
      clientRequestId: 'msg_keep',
      content: '原文',
      fileIds: [],
      skillCodes: [],
      connectorMode: 'CUSTOM',
      connectorIds: [],
      thinkingMode: 'DEEP',
      webSearchMode: 'ON',
      attachmentMetas: [],
      attachments: [],
    });
    promoteWorkbenchSubmitSnapshot('sess_1');
    const snap = readWorkbenchSubmitSnapshot('sess_1');
    expect(snap?.clientRequestId).toBe('msg_keep');
    expect(snap?.connectorMode).toBe('CUSTOM');
    expect(snap?.connectorIds).toEqual([]);
    expect(readWorkbenchSubmitSnapshot(undefined)).toBeNull();
  });

  it('AC-12/AC-13：重发保留动作附件技能，已有轮次编号走原轮次重试', () => {
    const snap = {
      clientRequestId: 'msg_keep',
      content: '按卡片继续',
      fileIds: ['fil_1' as FileId],
      skillCodes: ['skill.demo'],
      a2uiAction: {
        surfaceId: 'sfc_demo' as SurfaceId,
        componentId: 'cmp_1',
        actionName: 'compare_stores',
        idempotencyKey: 'msg_keep',
      },
      connectorMode: 'AUTO' as const,
      connectorIds: [],
      thinkingMode: 'AUTO' as const,
      webSearchMode: 'AUTO' as const,
      attachmentMetas: [],
      attachments: [],
    };
    persistWorkbenchSubmitSnapshot('sess_1', snap);
    const restored = readWorkbenchSubmitSnapshot('sess_1');
    expect(restored?.a2uiAction?.actionName).toBe('compare_stores');
    expect(restored?.fileIds).toEqual(['fil_1']);
    expect(restored?.skillCodes).toEqual(['skill.demo']);
    expect(planWorkbenchRetry(undefined, restored)).toMatchObject({ kind: 'resend' });
    expect(planWorkbenchRetry('atrn_ready', restored)).toEqual({ kind: 'retryTurn', turnId: 'atrn_ready' });
  });
});
