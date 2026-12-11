import { sql } from 'drizzle-orm';
import { withPlatformAdminTransaction, type LingShuDb } from '../client.js';

interface FixtureMatch {
  readonly table: string;
  readonly column: string;
  readonly value: string;
}

/** 真机测试按已知夹具标识清理，并在 RLS 平台上下文内验证删除结果。 */
export async function deleteCapabilityTestFixtures(
  db: LingShuDb,
  fixtures: readonly FixtureMatch[],
): Promise<void> {
  await withPlatformAdminTransaction(db, async (tx) => {
    for (const { table, column, value } of fixtures) {
      const from = sql`${sql.identifier(table)} WHERE ${sql.identifier(column)} = ${value}`;
      await tx.execute(sql`DELETE FROM ${from}`);
      const remaining = await tx.execute(sql`SELECT 1 FROM ${from} LIMIT 1`);
      if (remaining.rows.length) throw new Error(`测试夹具清理失败：${table}`);
    }
  });
}
