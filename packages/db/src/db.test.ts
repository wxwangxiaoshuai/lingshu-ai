import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const COL_LINE_RE =
  /^([a-zA-Z_][a-zA-Z0-9_]*)\s+(?:TEXT|VARCHAR|CHAR|INTEGER|INT|BIGINT|SMALLINT|SERIAL|BIGSERIAL|BOOLEAN|BOOL|TIMESTAMPTZ|TIMESTAMP|DATE|JSONB|JSON|UUID|BYTEA|VECTOR|REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL)\b/i;

describe('@lingshu/db 迁移 SQL 硬约束与 RLS 校验', () => {
  const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
  const sqlFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  it('所有迁移 SQL 严禁包含物理外键 FOREIGN KEY / REFERENCES', () => {
    expect(sqlFiles.length).toBeGreaterThanOrEqual(2);
    for (const file of sqlFiles) {
      const raw = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      const codeOnly = raw
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n');
      expect(/\bFOREIGN\s+KEY\b/i.test(codeOnly)).toBe(false);
      expect(/\bREFERENCES\s+[a-zA-Z_"]/i.test(codeOnly)).toBe(false);
    }
  });

  it('建表 SQL 的每张表与每一个字段都必须包含中文 COMMENT 注释，且含 PG RLS 策略', () => {
    const m1Sql = fs.readFileSync(path.join(migrationsDir, '0001_m1_core_tables.sql'), 'utf8');
    const m2Sql = fs.readFileSync(path.join(migrationsDir, '0002_tenants_rls.sql'), 'utf8');
    const codeOnly = m1Sql
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');

    const tableMatches = [...codeOnly.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([\s\S]*?)\)\s*;/gi)];
    expect(tableMatches.length).toBe(11);

    for (const [, tableName, body] of tableMatches) {
      if (!body) throw new Error('未匹配到建表字段');
      expect(new RegExp(`COMMENT\\s+ON\\s+TABLE\\s+${tableName}\\s+IS`, 'i').test(codeOnly)).toBe(true);
      for (const line of body.split('\n')) {
        const colMatch = line.trim().match(COL_LINE_RE);
        if (!colMatch) continue;
        const colName = colMatch[1];
        expect(new RegExp(`COMMENT\\s+ON\\s+COLUMN\\s+${tableName}\\.${colName}\\s+IS`, 'i').test(codeOnly)).toBe(true);
      }
    }

    expect(codeOnly).toContain('ENABLE ROW LEVEL SECURITY');
    expect(m2Sql).toContain('ALTER TABLE tenants ENABLE ROW LEVEL SECURITY');
    expect(m2Sql).toContain('tenant_isolation_policy');
  });
});
