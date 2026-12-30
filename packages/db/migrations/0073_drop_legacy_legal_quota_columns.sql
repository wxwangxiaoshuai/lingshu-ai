-- ============================================================================
-- Migration 0073: 清理 AI 法务历史废弃配额/免费窗口列
-- 规则：AI 法务能力全套餐放开，统一通过算力积分按量结算，不再保留试用免费标记与 24h 免费回看列。
-- ============================================================================

ALTER TABLE legal_contract_reviews
  DROP COLUMN IF EXISTS is_trial_free;

ALTER TABLE legal_contract_diffs
  DROP COLUMN IF EXISTS is_trial_free;

ALTER TABLE legal_company_checks
  DROP COLUMN IF EXISTS cache_free_until;
