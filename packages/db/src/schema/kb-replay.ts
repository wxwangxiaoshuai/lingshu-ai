import { boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type { KbSourceType } from '@lingshu/shared';

/** 知识库文档版本可重放输入 */
export const kbDocumentReplayInputs = pgTable('kb_document_replay_inputs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  documentId: text('document_id').notNull(),
  targetVersion: integer('target_version').notNull(),
  sourceType: text('source_type').$type<KbSourceType>().notNull(),
  plainText: text('plain_text'),
  qaItemsJson: jsonb('qa_items_json').$type<readonly Record<string, unknown>[] | null>(),
  forceOcr: boolean('force_ocr'),
  imageParseMode: text('image_parse_mode'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type KbDocumentReplayInputRow = typeof kbDocumentReplayInputs.$inferSelect;
