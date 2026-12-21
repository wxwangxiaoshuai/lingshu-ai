import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  IdFactory, normalizeLegacyGeoIndustryCode,
  type DesktopSlotId,
  type GeoKeywordId,
  type TenantId,
} from '@lingshu/shared';
import {
  createDbPool,
  geoAnchorPages,
  geoPublicRepository,
  geoRepository,
  geoSourceAuthorityGraph,
  geoSyndicateContents,
  tenantRepository,
  tenants,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '../index.js';

const MIGRATION_0052_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../migrations/0052_geo_extended_channels_and_sub_industry.sql',
);

describe('GEO 933 DB 0052 migration & repository PG integration (T2 / TC-09)', () => {
  const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
  if (!dbUrl) {
    throw new Error('缺少 TEST_DATABASE_URL 或 TEST_RLS_DATABASE_URL');
  }
  const handle = createDbPool({ connectionString: dbUrl });
  const adminHandle = createDbPool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/lingshu_ai',
  });

  const createdTenantIds: TenantId[] = [];
  const createdGraphDomains: string[] = [];

  afterAll(async () => {
    try {
      await withPlatformAdminTransaction(adminHandle.db, async (tx) => {
        if (createdTenantIds.length > 0) {
          await tx.delete(geoSyndicateContents).where(inArray(geoSyndicateContents.tenantId, createdTenantIds));
          await tx.delete(geoAnchorPages).where(inArray(geoAnchorPages.tenantId, createdTenantIds));
          await tx.delete(tenants).where(inArray(tenants.id, createdTenantIds));
        }
        if (createdGraphDomains.length > 0) {
          await tx
            .delete(geoSourceAuthorityGraph)
            .where(inArray(geoSourceAuthorityGraph.citedDomain, createdGraphDomains));
        }
      });
    } finally {
      await handle.close();
      await adminHandle.close();
    }
  });

  it('0052 迁移 SQL 无物理外键、可幂等重跑并合并 legal+finance 冲突行与清洗 _route.industryCode', async () => {
    const migrationSql = fs.readFileSync(MIGRATION_0052_PATH, 'utf8');
    expect(migrationSql).not.toMatch(/FOREIGN\s+KEY/i);
    expect(migrationSql).not.toMatch(/REFERENCES\s+/i);

    // 迁移会覆盖统计窗口，限定在当前连接的临时表，禁止解析到共享库同名表或索引。
    await withPlatformAdminTransaction(handle.db, async (tx) => {
      for (const table of ['tenants', 'geo_anchor_pages', 'geo_syndicate_contents',
        'geo_probe_results', 'geo_source_authority_graph']) {
        await tx.execute(sql.raw(`CREATE TEMP TABLE ${table} ON COMMIT DROP AS SELECT * FROM public.${table} WITH NO DATA`));
      }
      await tx.execute(sql`SET LOCAL search_path TO pg_temp, pg_catalog`);
      const codes = ['general', 'education', 'catering', 'dental', 'medical_beauty', 'home_decor',
        'auto_service', 'pet_service', 'fitness', 'b2b_saas', 'legal', 'finance'];
      await tx.execute(sql`INSERT INTO geo_anchor_pages (id, industry_code, draft_snapshot_json, published_snapshot_json)
        SELECT code, code, jsonb_build_object('_route',jsonb_build_object('industryCode',code),'address','成都市武侯区测试路 1 号'),
          jsonb_build_object('_route',jsonb_build_object('industryCode',code))
        FROM unnest(ARRAY[${sql.join(codes.map(code => sql`${code}::text`),sql`,`)}]) AS code`);
      await tx.execute(sql`INSERT INTO geo_source_authority_graph
        (id, industry_code, engine, cited_domain, content_form_tag, window_days, citation_count, weighted_rank_score)
        VALUES ('a','legal','DOUBAO','merge.invalid','QA_DEEP_ARTICLE',30,7,700),
               ('b','finance','DOUBAO','merge.invalid','QA_DEEP_ARTICLE',30,5,500)`);
      await tx.execute(sql.raw(migrationSql));
      await tx.execute(sql`DROP TABLE pg_temp._geo_graph_merged_933`);
      await tx.execute(sql.raw(migrationSql));
      const rows = await tx.select().from(geoAnchorPages);
      expect(rows).toHaveLength(codes.length);
      for (const row of rows) {
        const expected = normalizeLegacyGeoIndustryCode(row.id);
        expect(row.industryCode).toBe(expected.industry);
        expect(row.subIndustryCode).toBe(expected.subIndustry);
        expect(row.draftSnapshotJson).toMatchObject({ _route: { industryCode: expected.industry }, address: '成都市武侯区测试路 1 号' });
        expect(row.publishedSnapshotJson).toMatchObject({ _route: { industryCode: expected.industry } });
      }
      const merged = await geoPublicRepository.listSourceAuthorityGraphPlatform(tx, {
        industryCode: 'b2b_service', subIndustryCode: 'legal_finance', engine: 'DOUBAO', windowDays: 30,
      });
      expect(merged).toHaveLength(1);
      expect(merged[0]).toMatchObject({ citedDomain: 'merge.invalid', citationCount: 12, weightedRankScore: 1200 });
    });
  });

  it('仓储：东八区日频统计、AnyDbTx 只读图谱隔离与行业平滑同步保留事实', async () => {
    const tenantId = IdFactory.tenant();
    createdTenantIds.push(tenantId);
    const slotId = IdFactory.desktopSlot() as DesktopSlotId;
    const kwId = IdFactory.geoKeyword() as GeoKeywordId;
    const domain = `test-anytx-${Date.now()}.example.com`;
    createdGraphDomains.push(domain);

    const todayStart = new Date('2026-12-20T16:00:00.000Z'); // 东八区 2026-12-21 00:00:00
    const todayEnd = new Date('2026-12-21T16:00:00.000Z');

    await withPlatformAdminTransaction(adminHandle.db, async (tx) => {
      await tx.insert(geoSourceAuthorityGraph).values([
        {
          id: IdFactory.geoSourceAuthorityGraph(),
          industryCode: 'beauty_health',
          subIndustryCode: '',
          engine: 'DOUBAO',
          citedDomain: domain,
          contentFormTag: 'QA_DEEP_ARTICLE',
          windowDays: 30,
          citationCount: 25,
          weightedRankScore: 2500,
        },
        {
          id: IdFactory.geoSourceAuthorityGraph(),
          industryCode: 'beauty_health',
          subIndustryCode: 'dental',
          engine: 'DOUBAO',
          citedDomain: domain,
          contentFormTag: 'QA_DEEP_ARTICLE',
          windowDays: 30,
          citationCount: 10,
          weightedRankScore: 1000,
        },
      ]);
    });

    await withTenantTransaction(handle.db, tenantId, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantId,
        name: `日频测试租户_${Date.now()}`,
        industry: 'beauty_health',
        subIndustry: 'dental',
      });
      const c1 = await geoRepository.createSyndicateContent(tx, tenantId, {
        keywordId: kwId,
        channel: 'XIAOHONGSHU',
        publishMode: 'AUTO_PUBLISH',
        title: '今日已发',
        summary: '摘要',
        bodyMarkdown: '正文',
        complianceState: 'PASS',
        publishStatus: 'PUBLISHED',
        targetSlotId: slotId,
        idempotencyKey: `idem_1_${Date.now()}`,
      });
      await geoRepository.updateSyndicateContent(tx, tenantId, c1.id as never, {
        dispatchedAt: new Date('2026-12-21T02:00:00.000Z'),
      });

      const c2 = await geoRepository.createSyndicateContent(tx, tenantId, {
        keywordId: kwId,
        channel: 'XIAOHONGSHU',
        publishMode: 'AUTO_PUBLISH',
        title: '明日排期',
        summary: '摘要',
        bodyMarkdown: '正文',
        complianceState: 'PASS',
        publishStatus: 'SCHEDULED',
        targetSlotId: slotId,
        idempotencyKey: `idem_2_${Date.now()}`,
      });
      await geoRepository.updateSyndicateContent(tx, tenantId, c2.id as never, {
        scheduledAt: new Date('2026-12-22T02:00:00.000Z'),
      });

      const todayCount = await geoRepository.countSlotDailySyndicateUsage(tx, tenantId, slotId, todayStart, todayEnd);
      expect(todayCount).toBe(1);

      // 商家侧在 TenantTx 内通过 AnyDbTx 读取大类聚合行（subIndustryCode: ''），绝不与细分行叠加翻倍
      const graphRows = await geoPublicRepository.listSourceAuthorityGraphReadonly(tx, {
        industryCode: 'beauty_health',
        subIndustryCode: '',
        engine: 'DOUBAO',
        windowDays: 30,
      });
      const aggHit = graphRows.find((r) => r.citedDomain === domain);
      expect(aggHit?.citationCount).toBe(25);
    });
  });
});
