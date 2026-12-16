import type {
  KbBizScopeCategory,
  KbId,
  KbMetadata,
  KbSearchCallerSource,
  KbSearchOutputDto,
  StoreId,
  TenantContext,
} from '@lingshu/shared';

export interface KbSearchInput {
  readonly query: string;
  readonly storeId?: StoreId;
  readonly kbIds?: readonly KbId[];
  readonly bizScopes?: readonly KbBizScopeCategory[];
  /** SCOPED 策略下额外推荐的已挂载平台官方库 ID（与 bizScopes 取并集，不互相收窄） */
  readonly recommendedPlatformKbIds?: readonly KbId[];
  readonly includePlatformShared?: boolean;
  readonly metadataFilter?: KbMetadata;
  readonly topK?: number;
  readonly maxContextChars?: number;
  readonly scoreThreshold?: number;
  readonly enableRerank?: boolean;
  readonly callerSource: KbSearchCallerSource;
  readonly includeDebugScores?: boolean;
}

/** 供上层 Agent / Worker / API 复用的业务无关知识库检索端口 */
export interface KbSearchPort {
  search(ctx: TenantContext, input: KbSearchInput): Promise<KbSearchOutputDto>;
}
