ALTER TABLE model_async_jobs ADD COLUMN origin_store_id text;
COMMENT ON COLUMN model_async_jobs.origin_store_id IS '提交生成任务时的门店，原件转存及复核沿用此归属';
CREATE INDEX idx_majob_origin_store ON model_async_jobs (tenant_id,origin_store_id);
COMMENT ON COLUMN storage_files.origin_store_id IS '聊天附件或生成产物的发起门店，空值表示无门店上下文';
COMMENT ON COLUMN asset_attempts.breakdown IS '执行中暂存最近的原始分步回执，完成准备后改存费用明细';
