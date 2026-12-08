import { Jieba } from '@node-rs/jieba';

export interface TokenizerPort {
  /** 输出空格分隔词串（保留词序与词频），供 PG to_tsvector('simple', $1) 索引 */
  tokenizeForIndex(text: string): string;
  /** 输出去重且安全截断的 PG tsquery 词元数组（空数组时调用方跳过全文路） */
  tokenizeForQuery(query: string): readonly string[];
  /** 将词元数组拼装为安全的 PG OR tsquery 字符串（空数组返回空串） */
  toOrTsQuery(query: string): string;
}

const MODEL_CODE_RE = /[A-Za-z0-9][A-Za-z0-9._-]{1,}/g;
const MAX_QUERY_TOKENS = 24;
const STOP_SINGLE_CHARS = new Set([
  '的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '个', '上',
  '也', '很', '到', '说', '要', '去', '你', '会', '着', '没', '看', '好', '这', '那',
  '吗', '呢', '吧', '啊', '哦', '嗯', '呀', '请', '问',
]);

function sanitizeToken(raw: string): string {
  const w = raw.trim().toLowerCase();
  if (!w) return '';
  if (w.length === 1 && STOP_SINGLE_CHARS.has(w)) return '';
  // 剥离 tsquery 保留字符与纯标点
  const cleaned = w.replace(/[&|!:'()*\\<>[\]{}?,。，！？；：“”‘’、（）【】《》\s]+/g, '');
  if (!cleaned || !/[\u4e00-\u9fa5a-z0-9]/i.test(cleaned)) return '';
  if (cleaned.length === 1 && STOP_SINGLE_CHARS.has(cleaned)) return '';
  return cleaned;
}

/**
 * 基于 @node-rs/jieba 的应用层中文分词器（零 PG 插件依赖，100% 兼容托管 RDS）：
 * - 索引端：cutForSearch 多粒度切分，保留完整词序与词频（供 PG ts_rank 计算 TF/位置权重）
 * - 查询端：cut 切分 + 英文/数字型号保留，去重并限制上限 24 个词元防 GIN 拖慢
 */
export function createJiebaTokenizer(): TokenizerPort {
  const jieba = new Jieba();

  return {
    tokenizeForIndex(text: string): string {
      if (!text.trim()) return '';
      const tokens: string[] = [];
      for (const seg of jieba.cutForSearch(text, true)) {
        const safe = sanitizeToken(seg);
        if (safe) tokens.push(safe);
      }
      for (const m of text.matchAll(MODEL_CODE_RE)) {
        const code = m[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
        if (code) tokens.push(code);
      }
      return tokens.join(' ');
    },

    tokenizeForQuery(query: string): readonly string[] {
      if (!query.trim()) return [];
      const seen = new Set<string>();
      for (const m of query.matchAll(MODEL_CODE_RE)) {
        const code = m[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
        if (code) seen.add(code);
        if (seen.size >= MAX_QUERY_TOKENS) break;
      }
      if (seen.size < MAX_QUERY_TOKENS) {
        for (const seg of jieba.cut(query, true)) {
          const safe = sanitizeToken(seg);
          if (safe) seen.add(safe);
          if (seen.size >= MAX_QUERY_TOKENS) break;
        }
      }
      return [...seen].slice(0, MAX_QUERY_TOKENS);
    },

    toOrTsQuery(query: string): string {
      const tokens = this.tokenizeForQuery(query);
      if (tokens.length === 0) return '';
      return tokens.join(' | ');
    },
  };
}
