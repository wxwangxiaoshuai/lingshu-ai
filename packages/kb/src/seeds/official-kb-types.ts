import type {
  KbAudience,
  KbBizScopeCategory,
  KbDocumentId,
  KbId,
  TenantIndustry,
  TenantSubIndustry,
} from '@lingshu/shared';

/** 官方知识库单篇 Markdown 文档定义 */
export interface OfficialKbDocSpec {
  readonly id: KbDocumentId;
  readonly title: string;
  readonly audience: KbAudience;
  /** 仅行业官方库文档使用：精准二级赛道编码或 'all' */
  readonly subIndustry?: TenantSubIndustry | 'all';
  readonly content: string;
}

/** 官方知识库单条高频标准问答 */
export interface OfficialKbQaItemSpec {
  readonly question: string;
  readonly similarQuestions: readonly string[];
  readonly answer: string;
}

/** 官方知识库标准问答集（QA_SET）定义 */
export interface OfficialKbQaSetSpec {
  readonly id: KbDocumentId;
  readonly title: string;
  readonly audience: KbAudience;
  readonly subIndustry?: TenantSubIndustry | 'all';
  readonly items: readonly OfficialKbQaItemSpec[];
}

/** 单个平台级官方知识库完整种子定义 */
export interface OfficialKbSeedSpec {
  readonly id: KbId;
  readonly name: string;
  readonly description: string;
  readonly icon: string;
  readonly industry: TenantIndustry | null;
  readonly bizScope: KbBizScopeCategory;
  readonly documents: readonly OfficialKbDocSpec[];
  readonly qaSet: OfficialKbQaSetSpec;
}

/** 官方知识库向量化提供方接口（归属 PLATFORM_TENANT_ID，零租户积分扣减） */
export interface OfficialKbEmbeddingProvider {
  readonly modelKey: string;
  readonly dimensions: number;
  embedBatch(texts: readonly string[]): Promise<readonly (readonly number[])[]>;
}

/** 单次官方知识库 Seed 执行结果摘要 */
export interface SeedOfficialKbResult {
  readonly createdKbs: number;
  readonly updatedKbs: number;
  readonly skippedKbs: number;
  readonly createdDocs: number;
  readonly updatedDocs: number;
  readonly unchangedDocs: number;
  readonly skippedDocs: number;
  readonly failedDocs: readonly {
    readonly kbId: KbId;
    readonly documentId: KbDocumentId;
    readonly title: string;
    readonly errorCode: string;
    readonly errorMessage: string;
  }[];
}
