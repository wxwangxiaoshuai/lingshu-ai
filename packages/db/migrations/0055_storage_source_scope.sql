ALTER TABLE storage_files ADD COLUMN origin_store_id text, ADD COLUMN source_released_at timestamptz;
COMMENT ON COLUMN storage_files.origin_store_id IS '聊天附件上传时的门店，空值表示无门店上下文';
COMMENT ON COLUMN storage_files.source_released_at IS '来源已释放原件的时间，最后一个保留引用移除后回收';
CREATE INDEX idx_storage_files_origin_store ON storage_files (tenant_id,origin_store_id);
