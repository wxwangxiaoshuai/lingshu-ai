import { expect, it } from 'vitest';
import { IdFactory, type TenantContext } from '@lingshu/shared';
import { assertAssetTarget, canAccessAsset, assetLight, checkAssetFile, pickAssetAnchor } from './policy.js';
import { distributeAssetMetrics, rankAssets } from './ranking.js';

const actor = {
  role: 'store_operator', storeId: IdFactory.store(), tenantId: IdFactory.tenant(),
  userId: IdFactory.user(), traceId: IdFactory.trace(),
} satisfies TenantContext;
const local = {
  tenantId: actor.tenantId, storeId: actor.storeId, uploadedBy: actor.userId,
  status: 'ACTIVE', light: 'PASS', ruleVersion: 'v1', analysis: 'READY',
} as const;
const shared = { ...local, storeId: null };

it('跨店、共享写入、运营越权和缺店均拒绝', () => {
  expect(canAccessAsset(actor, local, 'edit')).toBe(true);
  expect(canAccessAsset(actor, { ...local, uploadedBy: IdFactory.user() }, 'edit')).toBe(false);
  expect(canAccessAsset(actor, local, 'manage')).toBe(false);
  expect(canAccessAsset(actor, { ...local, storeId: IdFactory.store() }, 'read')).toBe(false);
  expect(canAccessAsset(actor, { ...shared, tenantId: IdFactory.tenant() }, 'read')).toBe(false);
  const manager = { ...actor, role: 'store_manager' } as const;
  expect(canAccessAsset(manager, shared, 'edit')).toBe(false);
  expect(canAccessAsset(manager, local, 'manage')).toBe(true);
  const { storeId, ...missing } = actor;
  expect(() => assertAssetTarget(missing, storeId, false)).toThrow();
});

it('复检保留画面风险和未完成状态', () => {
  expect(assetLight(false, 'PASS', 'PASS')).toBe('UNCHECKED');
  expect(assetLight(true, 'BLOCKED', 'PASS')).toBe('BLOCKED');
  expect(assetLight(false, 'UNCHECKED', 'BLOCKED')).toBe('BLOCKED');
  expect(assetLight(true, 'WARNING', 'PASS')).toBe('WARNING');
});

it('主视觉失效按本店顺位，再回退共享', () => {
  const old = { ...local, ruleVersion: 'v0' };
  const list = [old, local, shared];
  expect(pickAssetAnchor(actor, null, 'v1', list, [shared])).toBe(local);
  expect(pickAssetAnchor(actor, null, 'v1', list.slice(0,1), [shared])).toBe(shared);
  expect(pickAssetAnchor(actor, null, 'v2', list, [shared])).toBeNull();
});

it('视频按试用与付费边界及实际字节验收', () => {
  const probe = { durationMs: 180000, decoded: true, declaredBytes: 100 * 1024 ** 2 };
  expect(checkAssetFile('TRIAL','video/mp4',probe.declaredBytes,probe)).toBe('VIDEO');
  expect(() => checkAssetFile('TRIAL','video/mp4',10,{ ...probe, durationMs: 180001 })).toThrow();
  expect(() => checkAssetFile('PRO','video/mp4',probe.declaredBytes+1,probe)).toThrow();
  expect(() => checkAssetFile('PRO','video/mp4',10,{ ...probe, durationMs: 600000 })).toThrow();
  expect(() => checkAssetFile('PRO','image/jpeg',10,{ ...probe, decoded: false })).toThrow();
});

it('保留第百名并列组，冷却只调整同分组', () => {
  const now = new Date();
  const items = Array.from({ length: 102 }, (_, i) => ({
    id: IdFactory.asset(), keyword: Math.max(1, 100-i), distance: null, lastAccountUse: i === 100 ? null : now, order: i,
  }));
  const result = rankAssets(items, now);
  expect(result).toHaveLength(102);
  expect(result[99]?.item).toBe(items[100]);
  expect(rankAssets(items, new Date(+now+7*86400000))[99]?.item).toBe(items[101]);
});

it('线索按唯一素材稳定均分且守恒', () => {
  const a = IdFactory.asset(), b = IdFactory.asset();
  expect(distributeAssetMetrics([b,a,b], 5, "EQUAL")).toEqual([a,b].sort().map((assetId,i) => ({assetId,count:3-i})));
});
