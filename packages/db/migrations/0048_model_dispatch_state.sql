ALTER TABLE model_async_jobs ADD COLUMN dispatch_state jsonb;
COMMENT ON COLUMN model_async_jobs.dispatch_state IS '内部派发阶段与恢复依据';
