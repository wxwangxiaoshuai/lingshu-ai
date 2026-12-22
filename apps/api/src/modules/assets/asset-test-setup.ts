import {readFile} from 'node:fs/promises';
import type {createDbPool} from '@lingshu/db';
import type {TenantContext} from '@lingshu/shared';
import type {FastifyInstance} from 'fastify';
import {expect} from 'vitest';

export async function setup(name: string, ctx: TenantContext, admin: ReturnType<typeof createDbPool>) {
  const analysis=await readFile(new URL('../../../../../packages/db/migrations/0054_asset_analysis.sql',import.meta.url),'utf8');
  const migration = await readFile(new URL('../../../../../packages/db/migrations/0053_media_assets.sql',import.meta.url),'utf8');
  const m0055 = (await readFile(new URL('../../../../../packages/db/migrations/0055_storage_source_scope.sql',import.meta.url),'utf8'))
    .replaceAll('ADD COLUMN ', 'ADD COLUMN IF NOT EXISTS ')
    .replaceAll('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS ');
  const m0056 = (await readFile(new URL('../../../../../packages/db/migrations/0056_generated_media_scope.sql',import.meta.url),'utf8'))
    .replaceAll('ADD COLUMN ', 'ADD COLUMN IF NOT EXISTS ')
    .replaceAll('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS ');
  const client = await admin.pool.connect();
  try {
    await client.query(`CREATE SCHEMA ${name}; SET search_path=${name},public;
      CREATE TABLE tenants (LIKE public.tenants INCLUDING ALL);
      CREATE TABLE stores (LIKE public.stores INCLUDING ALL);
      CREATE TABLE users (LIKE public.users INCLUDING ALL);
      CREATE TABLE model_invocation_logs (LIKE public.model_invocation_logs INCLUDING ALL);
      CREATE TABLE model_async_jobs (LIKE public.model_async_jobs INCLUDING ALL);
      CREATE TABLE recovery_cases (LIKE public.recovery_cases INCLUDING ALL);
      CREATE TABLE recovery_events (LIKE public.recovery_events INCLUDING ALL);
      CREATE TABLE credit_accounts (LIKE public.credit_accounts INCLUDING ALL);
      CREATE TABLE credit_buckets (LIKE public.credit_buckets INCLUDING ALL);
      CREATE TABLE credit_holds (LIKE public.credit_holds INCLUDING ALL);
      CREATE TABLE credit_ledger (LIKE public.credit_ledger INCLUDING ALL);
      CREATE TABLE credit_ledger_allocations (LIKE public.credit_ledger_allocations INCLUDING ALL);
      CREATE TABLE storage_files (LIKE public.storage_files INCLUDING ALL);
      CREATE TABLE storage_file_parse_caches (LIKE public.storage_file_parse_caches INCLUDING ALL);
      ${migration}
      ${analysis}
      ${m0055}
      ${m0056}
      GRANT USAGE ON SCHEMA ${name} TO lingshu_app;
      GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${name} TO lingshu_app;`);
    await client.query(`insert into tenants(id,name,status,entitlements_snapshot)
      values ($1,$2,'ACTIVE','{"planCode":"PRO"}')`,[ctx.tenantId,name]);
    await client.query(`insert into stores(id,tenant_id,name) values ($1,$2,'测试门店')`,[ctx.storeId,ctx.tenantId]);
    await client.query(`insert into users(id,tenant_id,store_id,mobile,display_name,password_hash,role)
      values ($1,$2,$3,$4,'运营','disabled',$5)`,[ctx.userId,ctx.tenantId,ctx.storeId,name,ctx.role]);
  } finally {
    client.release();
  }
}

export async function checkQuote(app:FastifyInstance,name:string,admin:ReturnType<typeof createDbPool>) {
  const quote=(mediaTypes:string[])=>app.inject({method:'POST',url:'/assets/quote',payload:{mediaTypes}});
  expect((await quote(Array(21).fill('IMAGE'))).statusCode).toBe(422);
  expect((await quote(['IMAGE','VIDEO','AUDIO'])).statusCode).toBe(503);
  await admin.pool.query('update '+name+'.tenants set is_frozen=true');
  try {
    expect((await quote(['IMAGE'])).statusCode).toBe(403);
  } finally {
    await admin.pool.query('update '+name+'.tenants set is_frozen=false');
  }
  const attempts=await admin.pool.query('select count(*) from '+name+'.asset_attempts');
  expect(attempts.rows[0].count).toBe('0');
}
