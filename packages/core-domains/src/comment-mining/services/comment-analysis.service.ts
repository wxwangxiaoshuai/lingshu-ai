import type {
  CommentPlatform,
  CommentScanMode,
  LeadIntentLevel,
  RawScannedComment,
  TenantContext,
} from '@lingshu/shared';
import { checkAndSanitizeAntiSwallow } from '../domain/anti-swallow.js';
import type { CommentAnalysisLlmPort, CommentMiningCompliancePort } from '../ports.js';

const AI_BATCH_SIZE = 30;
const MAX_B_SCRIPTS = 10;

const HIGH_INTENT_RE = /(?:怎么卖|多少钱|价格|价位|收费|在哪|地址|位置|定位|预约|怎么约|求链接|发链接|团购|套餐|有店吗|门店|同城|去店里|联系方式)/u;
const MEDIUM_INTENT_RE = /(?:效果怎么样|好用吗|推荐|求问|请问|适合|有没有|什么时候|营业时间|体验)/u;

export interface AnalyzedCommentResult {
  readonly raw: RawScannedComment;
  readonly intentLevel: LeadIntentLevel;
  readonly intentTags: readonly string[];
  readonly publicReplyFriendly: string | null;
  readonly publicReplyProfessional: string | null;
  readonly privateReplyScript: string | null;
  readonly compliancePassed: boolean;
}

export interface BatchAnalysisOutput {
  readonly items: readonly AnalyzedCommentResult[];
  readonly atmosphereSummary: string;
  readonly hookSuggestion: string | null;
}

function heuristicGrade(text: string): { readonly intentLevel: LeadIntentLevel; readonly intentTags: string[] } {
  const tags: string[] = [];
  if (/(?:多少钱|价格|价位|收费|怎么卖|套餐|团购)/u.test(text)) tags.push('问价');
  if (/(?:在哪|地址|位置|定位|门店|有店吗)/u.test(text)) tags.push('问地址');
  if (/(?:求链接|发链接|怎么买)/u.test(text)) tags.push('求链接');
  if (/(?:预约|怎么约|去店里)/u.test(text)) tags.push('想预约');
  if (tags.length > 0 || HIGH_INTENT_RE.test(text)) {
    return { intentLevel: 'A', intentTags: tags.length > 0 ? tags.slice(0, 3) : ['高意向咨询'] };
  }
  if (MEDIUM_INTENT_RE.test(text)) {
    return { intentLevel: 'B', intentTags: ['一般咨询'] };
  }
  return { intentLevel: 'C', intentTags: [] };
}

function buildFallbackScripts(
  scanMode: CommentScanMode,
  bookingShortUrl?: string | null,
): {
  readonly publicReplyFriendly: string;
  readonly publicReplyProfessional: string;
  readonly privateReplyScript: string;
} {
  const bookingHint = bookingShortUrl ? `可以直接点这里看详情与预约：${bookingShortUrl}` : '可以告诉我您的具体需求，我帮您整理详细方案。';
  if (scanMode === 'OWN_WORKS') {
    return {
      publicReplyFriendly: '感谢关注！详细方案和门店指引我都整理好放在主页置顶啦，也可以私信我发您参考～',
      publicReplyProfessional: '您好，关于您关心的具体项目与预约安排，我们已为您整理了完整说明，欢迎私信或查看主页置顶了解详情。',
      privateReplyScript: `您好，看到您在评论区的留言啦！${bookingHint}`,
    };
  }
  return {
    publicReplyFriendly: '刚好之前了解过这方面，踩过几次坑总结了一点经验，有需要可以交流下参考思路～',
    publicReplyProfessional: '同城关注这类需求的比较多，选的时候建议重点看服务明细和售后保障，欢迎一起交流避坑经验。',
    privateReplyScript: `您好，看到您也在了解这块，我这边整理了一份避坑对比清单，${bookingHint}`,
  };
}

/** 串行执行：确定性防吞评前置替换 + 980 合规闸门复检（BR-05） */
export async function verifyAndSanitizePublicReply(
  ctx: TenantContext,
  text: string,
  compliancePort?: CommentMiningCompliancePort,
): Promise<{
  readonly passed: boolean;
  readonly finalText: string;
  readonly blockedReasons: readonly string[];
  readonly sanitizedHints: readonly string[];
}> {
  const anti = checkAndSanitizeAntiSwallow(text);
  let candidate = anti.sanitizedText;
  // 防吞评自动替换仅作为提示信息，不污染最终合规通过态（P0-3）
  const sanitizedHints: readonly string[] = [...anti.hits];
  const blockedReasons: string[] = [];

  if (compliancePort) {
    const res = await compliancePort.checkAndRewritePublicReply(ctx, candidate);
    candidate = res.finalText;
    if (!res.passed) {
      blockedReasons.push(...(res.blockedReasons ?? ['命中内容合规风险词']));
    }
  }
  // 复检改写后文本是否彻底清除防吞评高危词
  const recheck = checkAndSanitizeAntiSwallow(candidate);
  if (!recheck.passed) {
    blockedReasons.push(...recheck.hits);
  }
  return {
    passed: recheck.passed && blockedReasons.length === 0,
    finalText: recheck.sanitizedText,
    blockedReasons,
    sanitizedHints,
  };
}

/**
 * 批量 AI 意向分级与双话术生成（事务外执行，单批 ≤ 30 条，跳过 C 级节约积分）
 */
export async function analyzeCommentsBatch(
  ctx: TenantContext,
  deps: {
    readonly llmPort?: CommentAnalysisLlmPort;
    readonly compliancePort?: CommentMiningCompliancePort;
  },
  input: {
    readonly platform: CommentPlatform;
    readonly scanMode: CommentScanMode;
    readonly workTitle: string;
    readonly storeProfileSummary: string;
    readonly bookingShortUrl?: string | null;
    readonly comments: readonly RawScannedComment[];
  },
): Promise<BatchAnalysisOutput> {
  if (input.comments.length === 0) {
    return {
      items: [],
      atmosphereSummary: '本次未发现新增未处理评论。',
      hookSuggestion: null,
    };
  }

  // 1. 按 30 条/批执行 AI 意向分级
  const graded = new Map<number, { intentLevel: LeadIntentLevel; intentTags: readonly string[] }>();
  let atmosphereSummary = '';
  let hookSuggestion: string | null = null;

  for (let offset = 0; offset < input.comments.length; offset += AI_BATCH_SIZE) {
    const slice = input.comments.slice(offset, offset + AI_BATCH_SIZE);
    if (deps.llmPort) {
      try {
        const res = await deps.llmPort.gradeBatch(ctx, {
          platform: input.platform,
          scanMode: input.scanMode,
          workTitle: input.workTitle,
          comments: slice.map((c, idx) => ({
            index: offset + idx,
            authorNickname: c.authorNickname,
            ipLocation: c.ipLocation,
            commentText: c.commentText,
          })),
        });
        for (const item of res.items) {
          graded.set(item.index, {
            intentLevel: item.intentLevel,
            intentTags: item.intentTags.slice(0, 4),
          });
        }
        if (!atmosphereSummary && res.atmosphereSummary) atmosphereSummary = res.atmosphereSummary;
        if (!hookSuggestion && res.hookSuggestion) hookSuggestion = res.hookSuggestion;
      } catch {
        // LLM 单批容错回退至启发式规则，不阻断整批结算
      }
    }
    for (let i = 0; i < slice.length; i += 1) {
      const idx = offset + i;
      if (!graded.has(idx)) {
        graded.set(idx, heuristicGrade(slice[i]!.commentText));
      }
    }
  }

  // 2. 筛选全部 A 级 + 最多前 10 条 B 级生成双话术（C 级跳过节约成本）
  const scriptTargetIndices: number[] = [];
  let bCount = 0;
  for (let i = 0; i < input.comments.length; i += 1) {
    const level = graded.get(i)?.intentLevel ?? 'C';
    if (level === 'A') {
      scriptTargetIndices.push(i);
    } else if (level === 'B' && bCount < MAX_B_SCRIPTS) {
      scriptTargetIndices.push(i);
      bCount += 1;
    }
  }

  const generatedScripts = new Map<
    number,
    { publicReplyFriendly: string; publicReplyProfessional: string; privateReplyScript: string }
  >();

  if (deps.llmPort && scriptTargetIndices.length > 0) {
    for (let offset = 0; offset < scriptTargetIndices.length; offset += AI_BATCH_SIZE) {
      const chunkIdx = scriptTargetIndices.slice(offset, offset + AI_BATCH_SIZE);
      try {
        const res = await deps.llmPort.generateScriptsBatch(ctx, {
          platform: input.platform,
          scanMode: input.scanMode,
          workTitle: input.workTitle,
          storeProfileSummary: input.storeProfileSummary,
          bookingShortUrl: input.bookingShortUrl,
          items: chunkIdx.map((idx) => ({
            index: idx,
            authorNickname: input.comments[idx]!.authorNickname,
            commentText: input.comments[idx]!.commentText,
            intentTags: graded.get(idx)?.intentTags ?? [],
          })),
        });
        for (const s of res) {
          generatedScripts.set(s.index, {
            publicReplyFriendly: s.publicReplyFriendly,
            publicReplyProfessional: s.publicReplyProfessional,
            privateReplyScript: s.privateReplyScript,
          });
        }
      } catch {
        // 容错回退至模板话术
      }
    }
  }

  // 3. 对所有产出的公域话术执行防吞评确定性清洗 + 980 合规双检
  const scriptTargetSet = new Set(scriptTargetIndices);
  const results: AnalyzedCommentResult[] = [];
  for (let i = 0; i < input.comments.length; i += 1) {
    const raw = input.comments[i]!;
    const grade = graded.get(i) ?? { intentLevel: 'C' as LeadIntentLevel, intentTags: [] };
    if (!scriptTargetSet.has(i)) {
      results.push({
        raw,
        intentLevel: grade.intentLevel,
        intentTags: grade.intentTags,
        publicReplyFriendly: null,
        publicReplyProfessional: null,
        privateReplyScript: null,
        compliancePassed: true,
      });
      continue;
    }

    const base = generatedScripts.get(i) ?? buildFallbackScripts(input.scanMode, input.bookingShortUrl);
    const [friendlyCheck, profCheck] = await Promise.all([
      verifyAndSanitizePublicReply(ctx, base.publicReplyFriendly, deps.compliancePort),
      verifyAndSanitizePublicReply(ctx, base.publicReplyProfessional, deps.compliancePort),
    ]);

    results.push({
      raw,
      intentLevel: grade.intentLevel,
      intentTags: grade.intentTags,
      publicReplyFriendly: friendlyCheck.finalText,
      publicReplyProfessional: profCheck.finalText,
      privateReplyScript: base.privateReplyScript,
      compliancePassed: friendlyCheck.passed && profCheck.passed,
    });
  }

  return {
    items: results,
    atmosphereSummary:
      atmosphereSummary ||
      `本次共分析 ${input.comments.length} 条新增评论，其中 A 级高意向 ${
        results.filter((r) => r.intentLevel === 'A').length
      } 条。`,
    hookSuggestion,
  };
}
