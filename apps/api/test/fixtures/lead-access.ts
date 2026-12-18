import { expect } from 'vitest';
import { withPlatformAdminTransaction } from '@lingshu/db';
import type { LeadId } from '@lingshu/shared';
import type { LeadCenterFixture } from './lead-center.js';

export async function verifyLeadAccess(fixture: LeadCenterFixture) {
  const { app, tenantId, store1Id, store2Id, ownerCookie, manager1Cookie, operator1Cookie, dbHandle, seedSuffix } = fixture;
  // 配置默认路由与归因规则，测试规则启停与删除
  const cfgRes = await app.inject({
    method: 'PUT',
    url: '/api/v1/merchant/leads/routing-config',
    headers: { cookie: ownerCookie },
    payload: {
      autoHandoffEnabled: true,
      defaultAgentCode: 'wecom_basic',
      highIntentSlaMinutes: 15,
      normalSlaMinutes: 120,
    },
  });
  expect(cfgRes.statusCode).toBe(200);

  const ruleRes = await app.inject({
    method: 'POST',
    url: '/api/v1/merchant/leads/attribution-rules',
    headers: { cookie: ownerCookie },
    payload: {
      name: '测试活码规则',
      ruleType: 'PAGE_PARAM',
      matchValue: `geo_http_${seedSuffix}`,
      targetChannel: 'GEO_PAGE',
      isEnabled: true,
    },
  });
  expect(ruleRes.statusCode).toBe(201);
  const ruleId = ruleRes.json().data.id as string;

  const toggleRes = await app.inject({
    method: 'PATCH',
    url: `/api/v1/merchant/leads/attribution-rules/${ruleId}`,
    headers: { cookie: ownerCookie },
    payload: { isEnabled: false },
  });
  expect(toggleRes.statusCode).toBe(200);
  expect(toggleRes.json().data.isEnabled).toBe(false);

  // 分别在 S1 和 S2 录入线索
  const rawPhoneS1 = `13911${seedSuffix}`;
  const c1 = await app.inject({
    method: 'POST',
    url: '/api/v1/merchant/leads',
    headers: { cookie: ownerCookie },
    payload: {
      storeId: store1Id,
      customerName: '一店客户甲',
      phone: rawPhoneS1,
      sourceChannel: 'GEO_PAGE',
      intentLevel: 'A',
      autoHandoff: false,
    },
  });
  expect(c1.statusCode).toBe(201);
  const lead1Id = c1.json().data.leadId as LeadId;

  const c2 = await app.inject({
    method: 'POST',
    url: '/api/v1/merchant/leads',
    headers: { cookie: ownerCookie },
    payload: {
      storeId: store2Id,
      customerName: '二店客户乙',
      phone: `13922${seedSuffix}`,
      sourceChannel: 'WECOM_PRIVATE',
      intentLevel: 'B',
      autoHandoff: false,
    },
  });
  expect(c2.statusCode).toBe(201);
  const lead2Id = c2.json().data.leadId as LeadId;

  // S1 店长仅可见 S1 线索，跨店访问 S2 线索返回 403
  const m1List = await app.inject({
    method: 'GET',
    url: '/api/v1/merchant/leads',
    headers: { cookie: manager1Cookie },
  });
  expect(m1List.statusCode).toBe(200);
  const m1Ids = (m1List.json().data.items as Array<{ id: string }>).map((x) => x.id);
  expect(m1Ids).toContain(lead1Id);
  expect(m1Ids).not.toContain(lead2Id);

  const m1Cross = await app.inject({
    method: 'GET',
    url: `/api/v1/merchant/leads/${lead2Id}`,
    headers: { cookie: manager1Cookie },
  });
  expect([403, 404]).toContain(m1Cross.statusCode);

  // store_operator 权限边界：允许查看/跟进，但禁止交接、规则配置与归因纠偏
  const opProgress = await app.inject({
    method: 'PATCH',
    url: `/api/v1/merchant/leads/${lead1Id}/progress`,
    headers: { cookie: operator1Cookie },
    payload: {
      targetStatus: 'CONTACTING',
      note: '运营首次电话跟进',
      nextFollowUpAt: new Date(Date.now() + 3_600_000).toISOString(),
    },
  });
  expect(opProgress.statusCode).toBe(200);
  expect(opProgress.json().data.nextFollowUpAt).toBeTruthy();

  const opHandoff = await app.inject({
    method: 'POST',
    url: `/api/v1/merchant/leads/${lead1Id}/handoff`,
    headers: { cookie: operator1Cookie },
    payload: {},
  });
  expect(opHandoff.statusCode).toBe(403);

  const opRule = await app.inject({
    method: 'POST',
    url: '/api/v1/merchant/leads/attribution-rules',
    headers: { cookie: operator1Cookie },
    payload: { name: '越权规则', ruleType: 'SECRET_CODE', matchValue: 'abc', targetChannel: 'GEO_PAGE' },
  });
  expect(opRule.statusCode).toBe(403);

  // reveal-phone 返回明文并写入 audit_logs，且审计日志绝不含手机号原文
  const revealRes = await app.inject({
    method: 'POST',
    url: `/api/v1/merchant/leads/${lead1Id}/reveal-phone`,
    headers: { cookie: manager1Cookie },
    payload: {},
  });
  expect(revealRes.statusCode).toBe(200);
  expect(revealRes.json().data.phone).toBe(rawPhoneS1);

  const auditRows = await withPlatformAdminTransaction(dbHandle.db, async (ptx) => {
    const res = await ptx.execute(
      `SELECT action, after_snapshot FROM audit_logs WHERE tenant_id = '${tenantId}' AND target_id = '${lead1Id}'`,
    );
    return res.rows as Array<{ action: string; after_snapshot: unknown }>;
  });
  expect(auditRows.some((r) => r.action === 'lead.phone_revealed')).toBe(true);
  expect(JSON.stringify(auditRows)).not.toContain(rawPhoneS1);
}
