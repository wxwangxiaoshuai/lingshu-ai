import { describe, expect, it } from 'vitest';
import { TENANT_TABLE_REGISTRY } from './client.js';

describe('GEO 934 DB Schema & Tenant Table Registry (T2)', () => {
  const EXPECTED_GEO_TENANT_TABLES = [
    'geo_tenant_states',
    'geo_monthly_quotas',
    'geo_intent_keywords',
    'geo_probe_runs',
    'geo_probe_results',
    'geo_anchor_pages',
    'geo_anchor_slug_redirects',
    'geo_syndicate_contents',
    'geo_poi_audits',
  ] as const;

  it('registers all 9 GEO tenant tables in TENANT_TABLE_REGISTRY.strictTenantTables', () => {
    for (const table of EXPECTED_GEO_TENANT_TABLES) {
      expect(
        TENANT_TABLE_REGISTRY.strictTenantTables.has(table),
        `expected ${table} in strictTenantTables`,
      ).toBe(true);
    }
  });

  it('excludes platform-level anonymized geo_source_authority_graph from strictTenantTables', () => {
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('geo_source_authority_graph')).toBe(false);
  });
});
