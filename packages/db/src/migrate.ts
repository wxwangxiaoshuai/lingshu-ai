import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { createLogger } from '@lingshu/shared';

const logger = createLogger('db-migrate');

async function runMigrations(): Promise<void> {
  const databaseUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('缺少环境变量 DATABASE_MIGRATE_URL 或 DATABASE_URL，无法执行数据库迁移');
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const applied = await pool.query<{ version: string }>('SELECT version FROM _schema_migrations');
    const appliedSet = new Set(applied.rows.map((r) => r.version));

    for (const file of files) {
      if (appliedSet.has(file)) continue;
      const sqlText = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      logger.info({ file }, '正在执行 SQL 迁移脚本');
      await pool.query('BEGIN');
      try {
        await pool.query(sqlText);
        await pool.query('INSERT INTO _schema_migrations (version) VALUES ($1)', [file]);
        await pool.query('COMMIT');
        logger.info({ file }, 'SQL 迁移脚本执行完成');
      } catch (err) {
        await pool.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    await pool.end();
  }
}

runMigrations().catch((err) => {
  logger.error({ err }, '数据库迁移失败');
  process.exit(1);
});
