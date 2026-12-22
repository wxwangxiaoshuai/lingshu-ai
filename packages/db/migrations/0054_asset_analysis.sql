-- 视觉、文字和语音按策略指纹独立命中。用户描述与模型摘要分开保留，防止重算覆盖商家编辑。
ALTER TABLE storage_file_parse_caches DROP CONSTRAINT storage_file_parse_caches_modality_check;
ALTER TABLE storage_file_parse_caches ADD CONSTRAINT storage_file_parse_caches_modality_check
  CHECK (modality IN ('image', 'audio', 'document', 'video'));
COMMENT ON COLUMN storage_file_parse_caches.modality IS '解析模态：图片、音频、文档或视频';

ALTER TABLE media_assets ADD COLUMN ai_summary text, ADD COLUMN ocr_text text;
COMMENT ON COLUMN media_assets.ai_summary IS '经核账与合规复检后发布的营销摘要';
COMMENT ON COLUMN media_assets.ocr_text IS '图片及视频采样帧中的识别文字';
