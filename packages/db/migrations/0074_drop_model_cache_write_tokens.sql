-- ============================================================================
-- Migration 0074: 移除显式写缓存统计列与现行计价规则中的写缓存字段
-- 规则：全栈仅保留前缀匹配隐式缓存（input_cached_tokens），不再记录或计价显式写缓存。
-- 说明：pricing_meter_versions 不可变历史快照保持原样，读取侧由 Zod 兼容忽略旧键。
-- ============================================================================

ALTER TABLE model_invocation_logs
  DROP COLUMN IF EXISTS cache_write_tokens;

UPDATE pricing_meters
SET cost_config = cost_config - 'cacheWritePricePerMillionMicros',
    charge_config = charge_config - 'cacheWritePointsPerMillion'
WHERE (cost_config ? 'cacheWritePricePerMillionMicros')
   OR (charge_config ? 'cacheWritePointsPerMillion');
