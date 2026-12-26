import type { ToolBillingGatePort } from '@lingshu/agent-runtime';
import type { CommentMiningService } from '@lingshu/core-domains/comment-mining';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { WebSearchProviderPort } from '../infra/web-search/index.js';
import type { DesktopPackDispatcherPort } from './open-desktop.pack.js';
import { createDesktopCommentsScanTool } from './open-desktop-comments.tools.js';
import { createDesktopGeoProbeTool } from './open-desktop-geo.tool.js';
import { createDesktopContentInspectTools } from './open-desktop-inspect.tools.js';
import { createDesktopContentSearchTool } from './open-desktop-search.tool.js';

export interface CreateOpenDesktopIntelToolsDeps {
  readonly dispatcher: DesktopPackDispatcherPort;
  readonly webSearchProvider?: WebSearchProviderPort | null;
  readonly creditQueryPort?: CreditQueryPort;
  readonly toolBillingGate?: ToolBillingGatePort;
  readonly commentMiningService?: CommentMiningService;
}

/** 聚合 925 桌面公域情报、GEO 实测与 924 公域评论区找客户工具集 */
export function createOpenDesktopIntelTools(deps: CreateOpenDesktopIntelToolsDeps) {
  return [
    createDesktopContentSearchTool(deps),
    ...createDesktopContentInspectTools(deps.dispatcher),
    createDesktopGeoProbeTool(deps.dispatcher),
    ...(deps.commentMiningService
      ? [createDesktopCommentsScanTool({ commentMiningService: deps.commentMiningService })]
      : []),
  ];
}
