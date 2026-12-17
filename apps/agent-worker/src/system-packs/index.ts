import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { LingShuDb } from '@lingshu/db';
import type { KbManagementService, KbSearchPort } from '@lingshu/kb';
import {
  createSystemCapabilityPackRegistry,
  type DbSkillCatalogAdapter,
  type HitlCustomCardBuilder,
  type SystemCapabilityPackRegistry,
} from '@lingshu/agent-runtime';
import { createSysApprovalPack } from './sys-approval.pack.js';
import { createSysKbChunkEditCardBuilder } from './sys-kb.helpers.js';
import { createSysKbPack } from './sys-kb.pack.js';
import { createSysNavPack } from './sys-nav.pack.js';
import { createSysOverviewPack } from './sys-overview.pack.js';

export interface AssembleSystemPacksDeps {
  readonly db: LingShuDb;
  readonly creditQueryPort?: CreditQueryPort;
  readonly skillCatalog?: DbSkillCatalogAdapter;
  readonly kbSearchPort?: KbSearchPort;
  readonly kbManagementService?: KbManagementService;
}

/** 统一装配商家端 AI 总管家首批 4 个标杆系统能力包与自定义 HITL 卡片构建器 */
export function assembleWorkerSystemPacks(deps: AssembleSystemPacksDeps): {
  readonly registry: SystemCapabilityPackRegistry;
  readonly customCardBuilders: ReadonlyMap<string, HitlCustomCardBuilder>;
} {
  const registry = createSystemCapabilityPackRegistry([
    createSysOverviewPack({
      db: deps.db,
      creditQueryPort: deps.creditQueryPort,
      skillCatalog: deps.skillCatalog,
    }),
    createSysNavPack(),
    createSysApprovalPack({ db: deps.db }),
    createSysKbPack({
      db: deps.db,
      kbSearchPort: deps.kbSearchPort,
      kbManagementService: deps.kbManagementService,
    }),
  ]);

  const customCardBuilders = new Map<string, HitlCustomCardBuilder>([
    ['sys_kb_update_chunk', createSysKbChunkEditCardBuilder({ db: deps.db })],
  ]);

  return { registry, customCardBuilders };
}

export { createSysOverviewPack } from './sys-overview.pack.js';
export { createSysNavPack, buildDeepLinkNavSurfaceMessage } from './sys-nav.pack.js';
export { createSysApprovalPack } from './sys-approval.pack.js';
export { createSysKbPack } from './sys-kb.pack.js';
export { createSysKbChunkEditCardBuilder } from './sys-kb.helpers.js';
