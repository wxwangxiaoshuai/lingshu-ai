import {createAssetEncoder} from '@lingshu/model-runtime';
import {createAssetService,createAssetDistribution} from '@lingshu/core-domains/assets';
import {createSysAssetsPack, type DesktopAssetSyncDispatchPort} from './sys-assets.pack.js';
import type {
  AgentDossierOpsService,
  AgentMemoryService,
  AgentOpsConnectorQueryPort,
  AgentSkillService,
  DesktopSlotSelector,
  DesktopStatusQueryPort,
  ProactiveRoutineExecutor,
  ProactiveRoutineService,
  WeatherIntelService,
} from '@lingshu/core-domains/agent-ops';
import type { ComplianceMerchantService } from '@lingshu/core-domains/compliance';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type {
  HandoffBusPort,
  LeadAttributionQueryPort,
  LeadIngestPort,
  LeadManagementService,
} from '@lingshu/core-domains/lead';
import type { InviteService, StoreService, TeamService } from '@lingshu/core-domains/org';
import type { LingShuDb } from '@lingshu/db';
import type { KbManagementService, KbSearchPort } from '@lingshu/kb';
import {
  createSystemCapabilityPackRegistry,
  type DbSkillCatalogAdapter,
  type HandsDispatchPort,
  type HitlCustomCardBuilder,
  type SystemCapabilityPackRegistry,
  type ToolBillingGatePort,
} from '@lingshu/agent-runtime';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import { createSysAgentOpsCardBuilders, createSysAgentOpsPack } from './sys-agent-ops.pack.js';
import { createSysApprovalPack } from './sys-approval.pack.js';
import { createSysComplianceCardBuilders, createSysCompliancePack } from './sys-compliance.pack.js';
import { createSysLegalPack, type SysLegalPackDeps } from './sys-legal.pack.js';
import { createSysKbChunkEditCardBuilder } from './sys-kb.helpers.js';
import { createSysKbPack } from './sys-kb.pack.js';
import { createSysMemoryCardBuilders, createSysMemoryPack } from './sys-memory.pack.js';
import { createSysNavPack } from './sys-nav.pack.js';
import { createSysOverviewPack } from './sys-overview.pack.js';
import { createSysRoutineCardBuilders, createSysRoutinePack } from './sys-routine.pack.js';
import { createSysLeadCardBuilders, createSysLeadPack } from './sys-lead.pack.js';
import {geoBuilders} from './geo-approvals.js';
import { createSysGeoPack, type SysGeoPackDeps } from './sys-geo.pack.js';
import { createSysViralPack, type SysViralPackDeps } from './sys-viral.pack.js';
import { createSysWecomCardBuilders, createSysWecomPack, type SysWecomPackDeps } from './sys-wecom.pack.js';
import { createSysMapPack, type SysMapPackDeps } from './sys-map.pack.js';
import { createSysStoreTeamCardBuilders } from './sys-store-team.cards.js';
import { createSysStoreTeamPack } from './sys-store-team.pack.js';
import { createOpenWebPack } from './open-web.pack.js';
import { createOpenMediaCardBuilders, createOpenMediaPack } from './open-media.pack.js';
import {
  createOpenDesktopCardBuilders,
  createOpenDesktopPack,
  type DesktopPackDispatcherPort,
} from './open-desktop.pack.js';
import type { WebSearchProviderPort } from '../infra/web-search/index.js';

export interface AssembleSystemPacksDeps {
  readonly db: LingShuDb;
  readonly creditQueryPort?: CreditQueryPort;
  readonly skillCatalog?: DbSkillCatalogAdapter;
  readonly kbSearchPort?: KbSearchPort;
  readonly kbManagementService?: KbManagementService;
  readonly storeService?: StoreService;
  readonly teamService?: TeamService;
  readonly inviteService?: InviteService;
  readonly agentDossierOpsService?: AgentDossierOpsService;
  readonly agentSkillService?: AgentSkillService;
  readonly connectorQueryPort?: AgentOpsConnectorQueryPort;
  readonly complianceMerchantService?: ComplianceMerchantService;
  readonly agentMemoryService?: AgentMemoryService;
  readonly proactiveRoutineService?: ProactiveRoutineService;
  readonly proactiveRoutineExecutor?: ProactiveRoutineExecutor;
  readonly leadIngestPort?: LeadIngestPort;
  readonly leadHandoffBus?: HandoffBusPort;
  readonly leadAttributionQueryPort?: LeadAttributionQueryPort;
  readonly leadManagementService?: LeadManagementService;
  readonly webSearchProvider?: WebSearchProviderPort | null;
  readonly webFetchImpl?: typeof fetch;
  readonly handsDispatcher?: HandsDispatchPort;
  readonly modelRuntime?: ModelRuntimeClient;
  readonly pricingService?: PricingService;
  readonly complianceGuard?: ComplianceGuardService;
  readonly fileQueryPort?: FileQueryPort;
  readonly desktopDispatcher?: DesktopPackDispatcherPort;
  readonly desktopStatusPort?: DesktopStatusQueryPort;
  readonly desktopSlotSelector?: DesktopSlotSelector;
  readonly commentMiningService?: import('@lingshu/core-domains/comment-mining').CommentMiningService;
  readonly toolBillingGate?: ToolBillingGatePort;
  readonly assetVersion?:Parameters<typeof createAssetDistribution>[0]['version'];
  readonly desktopAssetSyncDispatcher?: DesktopAssetSyncDispatchPort;
  readonly geoPackDeps?: SysGeoPackDeps;
  readonly viralPackDeps?: SysViralPackDeps;
  readonly wecomPackDeps?: Omit<SysWecomPackDeps, 'db'>;
  readonly mapPackDeps?: SysMapPackDeps;
  readonly legalPackDeps?: Omit<SysLegalPackDeps, 'db'>;
  readonly weatherIntelService?: WeatherIntelService;
}

/** 统一装配商家端 AI 总管家全量 8 个系统能力包与自定义 HITL 卡片构建器 */
export function assembleWorkerSystemPacks(deps: AssembleSystemPacksDeps): {
  readonly registry: SystemCapabilityPackRegistry;
  readonly customCardBuilders: ReadonlyMap<string, HitlCustomCardBuilder>;
} {
  const registry = createSystemCapabilityPackRegistry([
    createSysOverviewPack({
      db: deps.db,
      creditQueryPort: deps.creditQueryPort,
      skillCatalog: deps.skillCatalog,
      desktopStatusPort: deps.desktopStatusPort,
      slotSelector: deps.desktopSlotSelector,
      weatherIntelService: deps.weatherIntelService,
    }),
    createSysNavPack(),
    ...(deps.assetVersion?[createSysAssetsPack(createAssetDistribution({db:deps.db,version:deps.assetVersion,
      encode:deps.modelRuntime?createAssetEncoder(deps.modelRuntime):undefined}),createAssetService(deps.db),deps.desktopAssetSyncDispatcher)]:[]),
    createSysApprovalPack({ db: deps.db }),
    createSysLegalPack({ db: deps.db, ...(deps.legalPackDeps ?? {}) }),
    createSysKbPack({
      db: deps.db,
      kbSearchPort: deps.kbSearchPort,
      kbManagementService: deps.kbManagementService,
    }),
    createSysStoreTeamPack({
      db: deps.db,
      storeService: deps.storeService,
      teamService: deps.teamService,
      inviteService: deps.inviteService,
    }),
    createSysAgentOpsPack({
      db: deps.db,
      agentDossierOpsService: deps.agentDossierOpsService,
      agentSkillService: deps.agentSkillService,
      connectorQueryPort: deps.connectorQueryPort,
    }),
    createSysCompliancePack({
      db: deps.db,
      complianceMerchantService: deps.complianceMerchantService,
    }),
    createSysMemoryPack({
      db: deps.db,
      agentMemoryService: deps.agentMemoryService,
      storeService: deps.storeService,
    }),
    createSysRoutinePack({
      db: deps.db,
      routineService: deps.proactiveRoutineService,
      routineExecutor: deps.proactiveRoutineExecutor,
    }),
    createSysLeadPack({
      db: deps.db,
      leadIngestPort: deps.leadIngestPort,
      leadHandoffBus: deps.leadHandoffBus,
      leadAttributionQueryPort: deps.leadAttributionQueryPort,
      leadManagementService: deps.leadManagementService,
    }),
    createSysGeoPack(deps.geoPackDeps ?? {}),
    createSysViralPack(deps.viralPackDeps ?? {}),
    createSysWecomPack({ db: deps.db, ...(deps.wecomPackDeps ?? {}) }),
    createSysMapPack({
      ...(deps.mapPackDeps ?? {}),
      webSearchProvider: deps.mapPackDeps?.webSearchProvider ?? deps.webSearchProvider,
    }),
    ...(deps.webSearchProvider && deps.webFetchImpl
      ? [
          createOpenWebPack({
            searchProvider: deps.webSearchProvider,
            ssrfFetch: deps.webFetchImpl,
          }),
        ]
      : []),
    ...(deps.handsDispatcher && deps.modelRuntime
      ? [
          createOpenMediaPack({
            handsDispatcher: deps.handsDispatcher,
            modelRuntime: deps.modelRuntime,
            pricingService: deps.pricingService,
            creditQueryPort: deps.creditQueryPort,
            complianceGuard: deps.complianceGuard,
            fileQueryPort: deps.fileQueryPort,
          }),
        ]
      : []),
    ...(deps.desktopDispatcher && deps.complianceGuard
      ? [
          createOpenDesktopPack({
            dispatcher: deps.desktopDispatcher,
            complianceGuard: deps.complianceGuard,
            webSearchProvider: deps.webSearchProvider,
            creditQueryPort: deps.creditQueryPort,
            toolBillingGate: deps.toolBillingGate,
            commentMiningService: deps.commentMiningService,
          }),
        ]
      : []),
  ]);

  const customCardBuilders = new Map<string, HitlCustomCardBuilder>([
    ['sys_kb_update_chunk', createSysKbChunkEditCardBuilder({ db: deps.db })],
    ...createSysStoreTeamCardBuilders({
      storeService: deps.storeService,
      teamService: deps.teamService,
      inviteService: deps.inviteService,
    }),
    ...createSysAgentOpsCardBuilders({
      db: deps.db,
      agentDossierOpsService: deps.agentDossierOpsService,
      agentSkillService: deps.agentSkillService,
      connectorQueryPort: deps.connectorQueryPort,
    }),
    ...createSysComplianceCardBuilders({
      db: deps.db,
      complianceMerchantService: deps.complianceMerchantService,
    }),
    ...createSysMemoryCardBuilders({
      db: deps.db,
      agentMemoryService: deps.agentMemoryService,
      storeService: deps.storeService,
    }),
    ...createSysRoutineCardBuilders({
      db: deps.db,
      routineService: deps.proactiveRoutineService,
      routineExecutor: deps.proactiveRoutineExecutor,
    }),
    ...createSysLeadCardBuilders(),
    ...geoBuilders(deps.geoPackDeps??{}),
    ...createSysWecomCardBuilders({
      db: deps.db,
      assetSearchPort: deps.wecomPackDeps?.assetSearchPort,
    }),
    ...(deps.modelRuntime
      ? createOpenMediaCardBuilders({
          modelRuntime: deps.modelRuntime,
          pricingService: deps.pricingService,
          creditQueryPort: deps.creditQueryPort,
        })
      : []),
    ...(deps.desktopDispatcher
      ? createOpenDesktopCardBuilders({ dispatcher: deps.desktopDispatcher })
      : []),
  ]);

  return { registry, customCardBuilders };
}

export { createSysOverviewPack } from './sys-overview.pack.js';
export { createSysNavPack, buildDeepLinkNavSurfaceMessage } from './sys-nav.pack.js';
export { createSysApprovalPack } from './sys-approval.pack.js';
export { createSysKbPack } from './sys-kb.pack.js';
export { createSysKbChunkEditCardBuilder } from './sys-kb.helpers.js';
export { createSysStoreTeamPack } from './sys-store-team.pack.js';
export { createSysStoreTeamCardBuilders } from './sys-store-team.cards.js';
export { createSysAgentOpsPack, createSysAgentOpsCardBuilders } from './sys-agent-ops.pack.js';
export { createSysRoutinePack, createSysRoutineCardBuilders } from './sys-routine.pack.js';
export { createSysLeadPack, createSysLeadCardBuilders, buildLeadHandoffSurfaceMessage } from './sys-lead.pack.js';
export { createSysGeoPack, buildGeoDiagnosisCardSurface, type SysGeoPackDeps } from './sys-geo.pack.js';
export { createSysViralPack, type SysViralPackDeps } from './sys-viral.pack.js';
export { createSysWecomCardBuilders, createSysWecomPack, type SysWecomPackDeps } from './sys-wecom.pack.js';
export {
  createSysMapPack,
  buildMapLeadRadarCardSurface,
  buildMapPoiCompetitorRadarCardSurface,
  type SysMapPackDeps,
} from './sys-map.pack.js';
export { createSysCompliancePack, createSysComplianceCardBuilders } from './sys-compliance.pack.js';
export { createSysLegalPack, type SysLegalPackDeps } from './sys-legal.pack.js';
export { createSysMemoryPack, createSysMemoryCardBuilders } from './sys-memory.pack.js';
export { createOpenWebPack, buildWebSourcesSurfaceMessage } from './open-web.pack.js';
export { createOpenMediaPack, createOpenMediaCardBuilders } from './open-media.pack.js';
export { buildMediaConfirmCard, buildMediaGeneratingCard } from './open-media.cards.js';
export {
  createOpenDesktopPack,
  createOpenDesktopCardBuilders,
  buildDesktopExecutionCard,
  type DesktopPackDispatcherPort,
} from './open-desktop.pack.js';
