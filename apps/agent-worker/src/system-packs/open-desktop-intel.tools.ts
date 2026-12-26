import type { ToolBillingGatePort } from '@lingshu/agent-runtime';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { WebSearchProviderPort } from '../infra/web-search/index.js';
import type { DesktopPackDispatcherPort } from './open-desktop.pack.js';
import { createDesktopGeoProbeTool } from './open-desktop-geo.tool.js';
import { createDesktopContentInspectTools } from './open-desktop-inspect.tools.js';
import { createDesktopContentSearchTool } from './open-desktop-search.tool.js';

export interface CreateOpenDesktopIntelToolsDeps {
  readonly dispatcher: DesktopPackDispatcherPort;
  readonly webSearchProvider?: WebSearchProviderPort | null;
  readonly creditQueryPort?: CreditQueryPort;
  readonly toolBillingGate?: ToolBillingGatePort;
}

/** 聚合 925 桌面公域情报与 GEO 实测工具集（按职责拆分至独立单文件，均满足 ≤ 300 行约束） */
export function createOpenDesktopIntelTools(deps: CreateOpenDesktopIntelToolsDeps) {
  return [
    createDesktopContentSearchTool(deps),
    ...createDesktopContentInspectTools(deps.dispatcher),
    createDesktopGeoProbeTool(deps.dispatcher),
  ];
}
