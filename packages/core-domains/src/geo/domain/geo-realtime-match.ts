/**
 * 925 即兴 AI 搜店实测结果确定性匹配纯函数（解耦 WSS 信令层，复用 934 确定性竞品策略）
 * - 门店提及：按门店名/别名忽略大小写精确包含匹配；
 * - 竞品识别：仅从租户已配置竞品名单中确定性匹配，绝不引入不可靠正则臆断。
 */
export interface MatchRealtimeGeoAnswerInput {
  readonly answerSummary: string;
  readonly storeNames: readonly string[];
  readonly configuredCompetitors: readonly string[];
}

export interface MatchRealtimeGeoAnswerResult {
  readonly brandMentioned: boolean;
  readonly matchedCompetitors: readonly string[];
}

export function matchRealtimeGeoAnswer(
  input: MatchRealtimeGeoAnswerInput,
): MatchRealtimeGeoAnswerResult {
  const normalizedAnswer = input.answerSummary.trim().toLowerCase();
  if (!normalizedAnswer) {
    return { brandMentioned: false, matchedCompetitors: [] };
  }

  const brandMentioned = input.storeNames.some((name) => {
    const clean = name.trim().toLowerCase();
    return clean.length >= 2 && normalizedAnswer.includes(clean);
  });

  const seen = new Set<string>();
  const matchedCompetitors: string[] = [];
  for (const comp of input.configuredCompetitors) {
    const raw = comp.trim();
    const key = raw.toLowerCase();
    if (key.length < 2 || seen.has(key)) continue;
    if (normalizedAnswer.includes(key)) {
      seen.add(key);
      matchedCompetitors.push(raw);
    }
  }

  return { brandMentioned, matchedCompetitors: matchedCompetitors.slice(0, 12) };
}
