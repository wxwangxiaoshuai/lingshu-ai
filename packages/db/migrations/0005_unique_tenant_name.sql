-- 0005: 租户企业名称全局唯一约束（忽略首尾空格与大小写，仅约束未软删租户）

-- 若历史/本地开发库中已存在同名未删除租户，保留最早注册记录，其余追加序号后缀以确保建索引幂等成功
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT id, name,
           ROW_NUMBER() OVER (PARTITION BY lower(btrim(name)) ORDER BY created_at ASC, id ASC) AS rn
    FROM tenants
    WHERE deleted_at IS NULL
  LOOP
    IF rec.rn > 1 THEN
      UPDATE tenants
      SET name = rec.name || '（重复' || (rec.rn - 1) || '）',
          updated_at = NOW()
      WHERE id = rec.id;
    END IF;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_tenants_active_name
  ON tenants (lower(btrim(name)))
  WHERE deleted_at IS NULL;

COMMENT ON INDEX uq_tenants_active_name IS '未软删租户企业名称全局唯一索引（忽略首尾空格与大小写，禁止同名企业重复注册）';
