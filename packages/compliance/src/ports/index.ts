import type {
  ComplianceChannel,
  ComplianceDecision,
  ComplianceHit,
  TenantContext,
  TenantId,
  TenantIndustry,
} from '@lingshu/shared';
import type { DfaRuleEntry } from '../domain/dfa-engine.js';

/**
 * packages/compliance 五个标准扩展 Port（面向 W2-3 LLM 运行时与业务宿主装配）
 */

export interface WordReplacementPair {
  readonly originalWord: string;
  readonly normalizedWord: string;
  readonly replacement: string;
}

/** Port 1：合规语义改写端口（Tier 2 兜底，W2-3 接入真实 LLM 路由） */
export interface ComplianceRewritePort {
  rewrite(input: {
    readonly ctx: TenantContext;
    readonly fieldPath: string;
    readonly text: string;
    readonly hits: readonly ComplianceHit[];
    readonly mode: 'auto' | 'full_polish';
  }): Promise<{
    readonly rewrittenText: string;
    readonly confidenceBps?: number;
    readonly wordPairs: readonly WordReplacementPair[];
  }>;
}

/** Port 2：深度语义合规复核端口（W2-3 接入，支持校准置信度） */
export interface ComplianceSemanticReviewPort {
  review(input: {
    readonly ctx: TenantContext;
    readonly text: string;
    readonly dfaHits: readonly ComplianceHit[];
  }): Promise<{
    readonly decision: ComplianceDecision;
    readonly confidenceBps: number;
    readonly reason?: string;
  }>;
}

/** Port 3：轻量决策模型打分端口（支持 Choice/Noul/Score 校准概率原语，W2-3 统一路由） */
export interface RewriteCandidateScorerPort {
  compare(input: {
    readonly word: string;
    readonly incumbentReplacement: string;
    readonly candidateReplacement: string;
    readonly incumbentStats: { accepted: number; rejected: number; wilsonScoreBps: number };
    readonly candidateStats: { accepted: number; rejected: number; wilsonScoreBps: number };
  }): Promise<{
    /** Choice 原语输出 */
    readonly winner: 'incumbent' | 'candidate' | 'tie';
    /** 校准置信度（0..10000 bps） */
    readonly confidenceBps: number;
    /** Noul 原语输出：候选词是否具备跨店通用性 */
    readonly isGenericEnough: boolean;
    /** Score 原语映射后的相对领先分差（bps） */
    readonly scoreDeltaBps: number;
    readonly reason: string;
    /** FR-18 / BR-07：是否由 logprobs 概率校准产出；缺省视为 true 兼容 Wilson 默认实现 */
    readonly calibrated?: boolean;
  }>;
}

/** Port 4：极轻脱敏审计落库回调端口（桥接现有 audit_logs，零依赖 apps/api） */
export interface ComplianceAuditSinkPort {
  record(event: {
    readonly ctx: TenantContext;
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string;
    readonly metadata: Record<string, unknown>;
  }): Promise<void>;
}

/** Port 5：快照数据加载端口（由宿主注入 PG 仓储实现） */
export interface ComplianceSnapshotData {
  readonly rules: readonly DfaRuleEntry[];
  readonly activeWhitelist: ReadonlySet<string>;
  readonly evolvedReplacements: ReadonlyMap<string, string>;
  readonly reachStartMinute: number;
  readonly reachEndMinute: number;
}

export interface ComplianceSnapshotLoaderPort {
  load(input: {
    readonly tenantId: TenantId;
    readonly industry?: TenantIndustry;
    readonly channel: ComplianceChannel;
  }): Promise<ComplianceSnapshotData>;
}

/** Port 6（可选）：Tier 2 改写后词级候选写入回调 */
export interface ComplianceCandidateRecorderPort {
  recordWordCandidates(
    tenantId: TenantId,
    pairs: readonly WordReplacementPair[],
  ): Promise<void>;
}
