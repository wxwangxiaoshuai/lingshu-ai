import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('@lingshu/db 迁移 SQL 硬约束与 RLS 校验', () => {
  const migrationPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations/0001_m1_core_tables.sql');
  const sqlText = fs.readFileSync(migrationPath, 'utf8');
  const codeOnly = sqlText
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  it('建表 SQL 严禁包含物理外键 FOREIGN KEY / REFERENCES', () => {
    expect(/\bFOREIGN\s+KEY\b/i.test(codeOnly)).toBe(false);
    expect(/\bREFERENCES\s+[a-zA-Z_"]/i.test(codeOnly)).toBe(false);
  });

  it('建表 SQL 必须包含中文表与字段注释以及 PG RLS 策略', () => {
    expect(codeOnly).toContain('COMMENT ON TABLE');
    expect(codeOnly).toContain('COMMENT ON COLUMN');
    expect(codeOnly).toContain('ENABLE ROW LEVEL SECURITY');
    expect(codeOnly).toContain('tenant_isolation_policy');
  });
});
