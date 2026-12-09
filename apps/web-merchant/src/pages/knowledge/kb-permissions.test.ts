import { describe, expect, it } from 'vitest';
import type { KbChunkAssetId, KbChildChunkId, KbDocumentId, KbId, KbParentChunkId, KbSearchHitDto, StoreId } from '@lingshu/shared';
import {
  canMountPlatformCatalog,
  canRetryDocument,
  canWriteKb,
  getReadOnlyReason,
  shouldCollapseStoreGroup,
} from './kb-permissions';
import {
  buildHumanMatchReasons,
  buildNaturalAttribution,
  mapMatchLevel,
  resolveSandboxEditAction,
} from './kb-sandbox-helpers';

describe('merchant kb permissions & role matrix', () => {
  const store1 = 'st_01' as StoreId;
  const store2 = 'st_02' as StoreId;

  it('collapses store group for single-store owner and keeps it for multi-store / manager', () => {
    expect(shouldCollapseStoreGroup({ role: 'tenant_owner', currentStoreId: store1, storeCount: 1 })).toBe(true);
    expect(shouldCollapseStoreGroup({ role: 'tenant_owner', currentStoreId: store1, storeCount: 2 })).toBe(false);
    expect(shouldCollapseStoreGroup({ role: 'store_manager', currentStoreId: store1, storeCount: 1 })).toBe(false);
  });

  it('enforces write boundaries matching backend assertCanWriteKb', () => {
    const owner = { role: 'tenant_owner' as const, currentStoreId: store1, storeCount: 2 };
    const manager = { role: 'store_manager' as const, currentStoreId: store1, storeCount: 2 };

    expect(canWriteKb(owner, { scope: 'TENANT_GLOBAL', storeId: null })).toBe(true);
    expect(canWriteKb(owner, { scope: 'PLATFORM_SHARED', storeId: null })).toBe(false);
    expect(canWriteKb(manager, { scope: 'TENANT_GLOBAL', storeId: null })).toBe(false);
    expect(canWriteKb(manager, { scope: 'STORE_SCOPED', storeId: store1 })).toBe(true);
    expect(canWriteKb(manager, { scope: 'STORE_SCOPED', storeId: store2 })).toBe(false);

    expect(getReadOnlyReason(manager, { scope: 'TENANT_GLOBAL' })).toBe('BRAND_FOR_MANAGER');
    expect(getReadOnlyReason(owner, { scope: 'PLATFORM_SHARED' })).toBe('PLATFORM');
    expect(canMountPlatformCatalog('tenant_owner')).toBe(true);
    expect(canMountPlatformCatalog('store_manager')).toBe(false);
  });

  it('restricts document retry to FAILED FILE/IMAGE records (P2-1)', () => {
    expect(canRetryDocument({ status: 'FAILED', sourceType: 'FILE' })).toBe(true);
    expect(canRetryDocument({ status: 'FAILED', sourceType: 'IMAGE' })).toBe(true);
    expect(canRetryDocument({ status: 'FAILED', sourceType: 'PLAIN_TEXT' })).toBe(false);
    expect(canRetryDocument({ status: 'FAILED', sourceType: 'QA_SET' })).toBe(false);
    expect(canRetryDocument({ status: 'READY', sourceType: 'FILE' })).toBe(false);
  });
});

describe('kb sandbox qualitative mapping & P1-5 edit routing', () => {
  const baseHit: KbSearchHitDto = {
    parentChunkId: 'kbp_1' as KbParentChunkId,
    matchedChildChunkId: 'kbc_1' as KbChildChunkId,
    kbId: 'kb_1' as KbId,
    scope: 'STORE_SCOPED',
    documentId: 'kbd_1' as KbDocumentId,
    documentTitle: '价目手册',
    chunkType: 'TEXT',
    sectionPath: ['热玛吉'],
    content: '单次 3999 元',
    score: 0.86,
    attachments: [{ assetId: 'kba_1' as KbChunkAssetId, mediaType: 'IMAGE', caption: '价目图' }],
    debug: {
      vectorScore: 0.88,
      ftsScore: 0.42,
      rrfScore: 0.03,
      storeBoosted: true,
      matchedChildSnippet: '热玛吉单次 3999 元',
    },
  };

  it('maps scores to qualitative levels and human-readable reasons without raw scores', () => {
    expect(mapMatchLevel(0.85)).toEqual({ label: '高度匹配', tone: 'green' });
    expect(mapMatchLevel(0.65)).toEqual({ label: '相关参考', tone: 'blue' });
    expect(mapMatchLevel(0.32)).toEqual({ label: '弱相关', tone: 'gray' });

    const reasons = buildHumanMatchReasons(baseHit);
    expect(reasons).toContain('本门店知识加权');
    expect(reasons).toContain('关键词精准命中');
    expect(buildNaturalAttribution(baseHit)).toContain('价目手册');
  });

  it('routes QA chunks to Q&A view instead of inline content edit and hides on read-only KBs (P1-5)', () => {
    expect(resolveSandboxEditAction({ chunkType: 'TEXT' }, true)).toBe('INLINE_CONTENT');
    expect(resolveSandboxEditAction({ chunkType: 'QA' }, true)).toBe('REDIRECT_QA');
    expect(resolveSandboxEditAction({ chunkType: 'TEXT' }, false)).toBe('HIDDEN');
    expect(resolveSandboxEditAction({ chunkType: 'QA' }, false)).toBe('HIDDEN');
  });
});
