import type { ComplianceGuardService } from '@lingshu/compliance';
import type { MeteringService, PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort, CreditService } from '@lingshu/core-domains/credit';
import type { StorageProviderPort } from '@lingshu/core-domains/infra/storage';
import type { DbPoolHandle } from '@lingshu/db';
import type {
  AgentSessionLauncherPort,
  AgentToolGovernanceRegistry,
  HitlGatePort,
  ToolSpec,
} from '@lingshu/agent-runtime';
import type { KbManagementService, KbSearchPort } from '@lingshu/kb';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import type { RedisHandle } from '@lingshu/redis';
import type { Logger } from '@lingshu/shared';
import type { AgentWorkerEnv } from './config/env.js';
import { assembleWorkerSystemPacks } from './system-packs/index.js';
import { wireGeoDomain } from './wiring/geo-domain.wiring.js';
import { wireInfraAndOrg } from './wiring/infra-and-org.wiring.js';
import { wireMapAndLegalDomains } from './wiring/map-and-legal.wiring.js';
import { wireRuntimeAndServer } from './wiring/runtime-and-server.wiring.js';
import { wireViralDomain } from './wiring/viral-domain.wiring.js';
import { wireWecomDomain } from './wiring/wecom-domain.wiring.js';

export interface BuildAgentWorkerAppOptions {
  readonly env: AgentWorkerEnv;
  readonly modelRuntime: ModelRuntimeClient;
  readonly dbHandle?: DbPoolHandle;
  readonly redisHandle?: RedisHandle;
  readonly creditQueryPort?: CreditQueryPort;
  readonly creditService?: CreditService;
  readonly pricingService?: PricingService;
  readonly meteringService?: MeteringService;
  readonly kbSearchPort?: KbSearchPort;
  readonly kbManagementService?: KbManagementService;
  readonly complianceGuard?: ComplianceGuardService;
  readonly hitlGate?: HitlGatePort;
  readonly toolGovernanceRegistry?: AgentToolGovernanceRegistry;
  readonly extraTools?: readonly ToolSpec[];
  readonly storageProviderOverride?: StorageProviderPort;
  readonly logger?: Logger;
}

export interface AgentWorkerApp {
  readonly logger: Logger;
  readonly launcher: AgentSessionLauncherPort;
  readonly port: number;
  readonly workerId: string;
  isReady(): Promise<boolean>;
  triggerPoll(): Promise<void>;
  close(): Promise<void>;
}

/** 组装无状态 apps/agent-worker 宿主应用（单向拓扑委托 wiring/* 子模块完成各业务域装配） */
export async function buildAgentWorkerApp(opts: BuildAgentWorkerAppOptions): Promise<AgentWorkerApp> {
  const base = await wireInfraAndOrg(opts);
  const geo = wireGeoDomain(opts, base);
  const viral = wireViralDomain(opts, base);
  const wecom = wireWecomDomain(opts, base);
  const mapAndLegal = wireMapAndLegalDomains(opts, base, geo.geoComplianceCheck);

  const { registry: systemPackRegistry, customCardBuilders } = assembleWorkerSystemPacks({
    desktopAssetSyncDispatcher: base.desktopAssetSyncDispatcher,
    assetVersion: async (tenantId) => {
      const { version } = await base.defaultCompliance.snapshotCache.getSnapshot({ tenantId, channel: 'GENERAL' });
      return version.startsWith('degraded') ? '' : version;
    },
    db: base.dbHandle.db,
    creditQueryPort: opts.creditQueryPort,
    skillCatalog: base.skillCatalog,
    kbSearchPort: opts.kbSearchPort,
    kbManagementService: opts.kbManagementService,
    storeService: base.storeService,
    teamService: base.teamService,
    inviteService: base.inviteService,
    agentDossierOpsService: base.agentDossierOpsService,
    agentSkillService: base.agentSkillService,
    connectorQueryPort: base.connectorQueryPort,
    complianceMerchantService: base.complianceMerchantService,
    agentMemoryService: base.agentMemoryService,
    proactiveRoutineService: base.proactiveRoutineService,
    proactiveRoutineExecutor: base.proactiveRoutineExecutor,
    leadIngestPort: base.leadIngestPort,
    leadHandoffBus: base.leadHandoffBus,
    leadAttributionQueryPort: base.leadAttributionQueryPort,
    leadManagementService: base.leadManagementService,
    webSearchProvider: base.webSearchProvider,
    webFetchImpl: base.openWebFetch,
    handsDispatcher: base.modelAsyncHandsAdapter,
    modelRuntime: opts.modelRuntime,
    pricingService: opts.pricingService,
    complianceGuard: base.complianceGuard,
    fileQueryPort: base.fileQueryPort,
    desktopDispatcher: base.desktopDispatcher,
    desktopStatusPort: base.desktopStatusPort,
    desktopSlotSelector: base.desktopSlotSelector,
    commentMiningService: mapAndLegal.commentMiningService,
    weatherIntelService: base.weatherIntelService,
    toolBillingGate: base.runtimeBridge.toolBillingGate,
    geoPackDeps: geo.geoPackDeps,
    mapPackDeps: mapAndLegal.mapPackDeps,
    viralPackDeps: viral.viralPackDeps,
    wecomPackDeps: wecom.wecomPackDeps,
    legalPackDeps: mapAndLegal.legalPackDeps,
  });

  const runtime = await wireRuntimeAndServer(opts, base, { systemPackRegistry, customCardBuilders });

  return {
    logger: base.logger,
    launcher: runtime.launcher,
    port: runtime.internalServer.port,
    workerId: runtime.poller.workerId,
    isReady: runtime.isReady,
    triggerPoll: runtime.poller.triggerDrain,
    async close() {
      const steps: Array<[string, () => Promise<unknown>]> = [
        ['poller.stop', () => runtime.poller.stop()],
        ['inFlight.beginGracefulDrain', () => runtime.inFlight.beginGracefulDrain(opts.env.AGENT_SHUTDOWN_GRACE_MS)],
        ['internalServer.close', () => runtime.internalServer.close()],
        ['desktopHandsGateway.close', () => base.desktopHandsGateway.close()],
        ['wecomQueueRegistry.close', () => wecom.wecomQueueRegistry.close()],
        ['desktopRpcSub.quit', () => base.desktopRpcSub.quit().catch(() => base.desktopRpcSub.disconnect())],
        ['otelTracer.flush', () => runtime.otelTracer.flush()],
        ['pubsubHandle.close', () => base.pubsubHandle.close()],
      ];
      if (base.ownsRedis) steps.push(['redisHandle.close', () => base.redisHandle.close()]);
      if (base.ownsDb) steps.push(['dbHandle.close', () => base.dbHandle.close()]);
      for (const [name, fn] of steps) {
        try {
          await fn();
        } catch (err) {
          base.logger.warn({ err, step: name }, 'agent-worker 关闭步骤异常，继续释放后续资源');
        }
      }
    },
  };
}
