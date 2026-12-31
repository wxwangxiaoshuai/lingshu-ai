import type { Redis } from 'ioredis';
import { calculateUsageMetering } from '@lingshu/billing';
import {
  AppError,
  assertPermission,
  buildConnectorToolMeterKey,
  ConnectorSlugSchema,
  findOfficialConnectorTemplate,
  hasPermission,
  IdFactory,
  isTemplateAllowedByPlan,
  PLATFORM_TENANT_ID,
  RedisKeys,
  validateConnectorAuthCombination,
  type AdminConnectorReferenceCheckDto,
  type ConnectorAuditDto,
  type ConnectorAuthScope,
  type ConnectorAuthType,
  type ConnectorCapabilityCategory,
  type ConnectorDto,
  type ConnectorId,
  type ConnectorMetrics7dDto,
  type ConnectorOwnerScope,
  type ConnectorStatus,
  type ConnectorSandboxResultDto,
  type ConnectorToolOverrideItem,
  type ConnectorToolSnapshot,
  type ConnectorTransportType,
  type ConnectorVisibility,
  type Logger,
  type PlanCode,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  agentPresetRepository,
  agentSkillRepository,
  capabilityAuditRepository,
  capabilityAuthRequestRepository,
  capabilityConnectorRepository,
  capabilityCredentialRepository,
  tenantAgentBindingRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type ConnectorCredentialRow,
  type ConnectorInstallationRow,
  type ConnectorRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  toPricingMeterRuleSnapshot,
  type MeteringService,
  type PricingService,
} from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  buildAuditedResponsePreview,
  redactAuditRequestPayload,
} from '../domain/audit-redactor.js';
import { assertToolOverrideAllowed, inferToolGovernance } from '../domain/inference.js';
import { normalizeToolJsonSchema } from '../domain/json-schema-normalizer.js';
import { buildNamespacedToolName } from '../domain/namespace.js';
import { assertSafeRemoteUrl } from '../domain/ssrf-policy.js';
import { executeHttpBridgeTool } from '../adapters/http-bridge.adapter.js';
import { callMcpTool, discoverMcpTools } from '../adapters/mcp-client.adapter.js';
import type { ResilienceExecutor } from '../adapters/resilience-executor.js';
import type { CredentialVaultService } from './credential-vault.service.js';
import {
  assertSandboxRunAllowed,
  prepareAuthConfigForStorage,
  resolveConnectorCircuitTenantId,
  sanitizeAuthConfigForDto,
} from './connector-sandbox.helpers.js';

import { isConnectorAllowedByPolicy } from './runtime-bridge.service.js';

const SENSITIVE_QUERY_KEYS = new Set(['access_token', 'key', 'token', 'secret', 'sign']);

/** 对无 connector.manage 权限的角色脱敏 Webhook 路径尾段与敏感查询参数 */
export function redactSensitiveUrlForViewer(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const k of [...u.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) {
        u.searchParams.set(k, '***');
      }
    }
    u.pathname = u.pathname.replace(/(\/(?:hook|webhook|send)\/)([^/]+)$/i, '$1***');
    return u.toString();
  } catch {
    return '***';
  }
}

function redactEndpointConfigForViewer(cfg: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...cfg };
  for (const [k, v] of Object.entries(out)) {
    if (typeof v === 'string' && /^https?:\/\//i.test(v)) {
      out[k] = redactSensitiveUrlForViewer(v);
    }
  }
  return out;
}

function redactToolsSnapshotForViewer(
  tools: readonly ConnectorToolSnapshot[],
): ConnectorToolSnapshot[] {
  return tools.map((t) =>
    t.httpSpec?.urlTemplate
      ? {
          ...t,
          httpSpec: {
            ...t.httpSpec,
            urlTemplate: redactSensitiveUrlForViewer(t.httpSpec.urlTemplate),
          },
        }
      : t,
  );
}

function readSigningMeta(authConfig: Record<string, unknown>): Record<string, string> | undefined {
  const raw = authConfig.signingMeta;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface ConnectorServiceLimits {
  readonly tenantMaxConnectors: number;
  readonly userMaxConnectors: number;
  readonly maxToolsPerConnector: number;
}

export interface ConnectorServiceDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly credentialVault: CredentialVaultService;
  readonly resilienceExecutor: ResilienceExecutor;
  readonly fetchImpl: typeof fetch;
  readonly allowLocalhostDev: boolean;
  readonly pricingService?: PricingService;
  readonly meteringService?: MeteringService;
  readonly creditQueryPort?: CreditQueryPort;
  readonly resolvePlanCode?: (tenantId: TenantId) => Promise<PlanCode>;
  readonly limits?: Partial<ConnectorServiceLimits>;
  readonly logger: Logger;
}

export interface CreateConnectorParams {
  readonly ownerScope: ConnectorOwnerScope;
  readonly visibility?: ConnectorVisibility;
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly icon?: string | null;
  readonly category?: ConnectorCapabilityCategory;
  readonly transportType: ConnectorTransportType;
  readonly endpointConfig: Record<string, unknown>;
  readonly authScope: ConnectorAuthScope;
  readonly authType: ConnectorAuthType;
  readonly authConfig?: Record<string, unknown>;
  readonly httpTools?: readonly Partial<ConnectorToolSnapshot>[];
  readonly skipDiscovery?: boolean;
  readonly initialStatus?: 'DISABLED';
}

export interface UpdateConnectorParams {
  readonly visibility?: ConnectorVisibility;
  readonly name?: string;
  readonly description?: string;
  readonly icon?: string | null;
  readonly category?: ConnectorCapabilityCategory;
  readonly endpointConfig?: Record<string, unknown>;
  readonly authScope?: ConnectorAuthScope;
  readonly authType?: ConnectorAuthType;
  readonly authConfig?: Record<string, unknown>;
  readonly status?: ConnectorStatus;
  readonly toolsSnapshot?: readonly ConnectorToolSnapshot[];
}

function toConnectorDto(
  row: ConnectorRow,
  install: ConnectorInstallationRow | undefined,
  cred: ConnectorCredentialRow | undefined,
  opts?: { readonly redactTenantUrls?: boolean; readonly equippedAgentCount?: number },
): ConnectorDto {
  let credentialStatus: ConnectorDto['credentialStatus'] = 'NONE';
  if (row.authScope !== 'NONE') {
    if (!cred) {
      credentialStatus = 'NOT_CONFIGURED';
    } else if (cred.expiresAt && cred.expiresAt.getTime() <= Date.now()) {
      credentialStatus = 'EXPIRED';
    } else {
      credentialStatus = 'CONFIGURED';
    }
  }
  const tpl = findOfficialConnectorTemplate(row.templateCode);
  return {
    id: row.id as ConnectorId,
    ownerScope: row.ownerScope,
    visibility: row.visibility,
    ownerUserId: row.ownerUserId as UserId | null,
    templateCode: row.templateCode ?? null,
    templateName: tpl?.name ?? null,
    equippedAgentCount: row.ownerScope === 'TENANT' ? (opts?.equippedAgentCount ?? 0) : 0,
    slug: row.slug,
    name: row.name,
    description: row.description,
    icon: row.icon,
    category: row.category,
    transportType: row.transportType,
    endpointConfig: opts?.redactTenantUrls
      ? redactEndpointConfigForViewer(row.endpointConfig)
      : row.endpointConfig,
    authScope: row.authScope,
    authType: row.authType,
    authConfig: sanitizeAuthConfigForDto(row.authConfig),
    status: row.status,
    toolsSnapshot: opts?.redactTenantUrls
      ? redactToolsSnapshotForViewer(row.toolsSnapshot)
      : row.toolsSnapshot,
    toolCount: row.toolCount,
    toolsSyncedAt: row.toolsSyncedAt ? row.toolsSyncedAt.toISOString() : null,
    installedEnabled: install ? install.enabled : true,
    toolOverrides: install?.toolOverrides ?? {},
    credentialStatus,
    credentialMaskedHint: cred?.maskedHint ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 连接器全生命周期管理与沙箱试跑服务（支持三层归属隔离、SSRF 强校验、985 费率校验与审计） */
export function createConnectorService(deps: ConnectorServiceDeps) {
  const limits: ConnectorServiceLimits = {
    tenantMaxConnectors: deps.limits?.tenantMaxConnectors ?? 100,
    userMaxConnectors: deps.limits?.userMaxConnectors ?? 30,
    maxToolsPerConnector: deps.limits?.maxToolsPerConnector ?? 100,
  };

  async function invalidateCache(tenantId: TenantId): Promise<void> {
    await deps.redis.incr(RedisKeys.capabilityConnectorCache(tenantId)).catch(() => undefined);
  }

  /** L3 模板套餐降级写操作与沙箱试跑保护（放行只读查看、停用与删除） */
  async function assertTemplatePlanAllowedForMutation(
    ctx: TenantContext,
    row: ConnectorRow,
    opts?: { readonly isAdminApi?: boolean },
  ): Promise<void> {
    if (opts?.isAdminApi || !row.templateCode) return;
    const tpl = findOfficialConnectorTemplate(row.templateCode);
    if (!tpl) return;
    const planCode =
      ctx.entitlements?.planCode ??
      (deps.resolvePlanCode ? await deps.resolvePlanCode(ctx.tenantId) : undefined);
    if (planCode && !isTemplateAllowedByPlan(tpl, planCode)) {
      throw AppError.of({
        code: 'CONNECTOR_PLAN_UPGRADE_REQUIRED',
        httpStatus: 403,
        message: `当前套餐暂不支持编辑、启用或试跑「${tpl.name}」，升级至全能增长小队或企业定制版后恢复可用`,
        meta: { requiredPlanCode: tpl.minPlanCode, currentPlanCode: planCode },
      });
    }
  }

  /**
   * 平台官方连接器工具计费项防串绑与有效性校验：
   * 1. 单向确定关联：每个工具仅允许绑定其唯一派生的 `mcp.<slug>.<tool>`（或保留既有历史已绑键），严禁串绑到 `geo.*` / `kb.*` / 其他工具规则；
   * 2. 强校验对应规则处于 ACTIVE、FLAT_UNIT 且 freeOnFailure === true，确保失败/401 退费不被计费中心拦截。
   */
  async function validatePlatformMeterKeys(
    connectorSlug: string,
    tools: readonly ConnectorToolSnapshot[],
    existingTools?: readonly ConnectorToolSnapshot[],
  ): Promise<void> {
    const existingMeterByTool = new Map(
      (existingTools ?? []).map((t) => [t.rawToolName, t.meterKey ?? null]),
    );
    const meterKeys = new Set<string>();
    for (const tool of tools) {
      if (!tool.meterKey) continue;
      const expectedKey = buildConnectorToolMeterKey(connectorSlug, tool.rawToolName);
      const preservedLegacyKey = existingMeterByTool.get(tool.rawToolName) ?? null;
      if (tool.meterKey !== expectedKey && tool.meterKey !== preservedLegacyKey) {
        throw AppError.of({
          code: 'CONNECTOR_METER_INVALID',
          httpStatus: 422,
          message: `工具「${tool.displayName || tool.rawToolName}」仅允许绑定唯一专属计费项 ${expectedKey}，不可关联其他计价规则`,
        });
      }
      meterKeys.add(tool.meterKey);
    }
    if (meterKeys.size === 0) return;
    if (!deps.pricingService) {
      throw AppError.of({
        code: 'CONNECTOR_METER_INVALID',
        httpStatus: 500,
        message: '计费服务未装配，无法绑定计量规则',
      });
    }
    for (const meterKey of meterKeys) {
      const rule = await deps.pricingService.getActiveMeterByKey(meterKey).catch(() => null);
      // P1-1：强校验 FLAT_UNIT、已启用且 freeOnFailure === true，确保 401/失败退费不被 985 409 拦截
      if (!rule || rule.mode !== 'FLAT_UNIT' || !rule.freeOnFailure) {
        throw AppError.of({
          code: 'CONNECTOR_METER_INVALID',
          httpStatus: 422,
          message: `计量规则 ${meterKey} 必须为已启用、FLAT_UNIT 且允许失败退费（freeOnFailure=true）`,
        });
      }
    }
  }

  async function loadVisibleRow(
    ctx: TenantContext,
    connectorId: ConnectorId,
  ): Promise<{ readonly row: ConnectorRow; readonly storageTenantId: TenantId }> {
    const local = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      capabilityConnectorRepository.findById(tx, ctx.tenantId, connectorId),
    );
    if (local) {
      // 严守 BR-01：个人私有连接器仅本人可见，老板亦不可查看他人 USER 连接器
      if (local.ownerScope === 'USER' && local.ownerUserId !== ctx.userId) {
        throw AppError.of({ code: 'CONNECTOR_NOT_FOUND', httpStatus: 404, message: '连接器不存在' });
      }
      return { row: local, storageTenantId: ctx.tenantId };
    }
    const official = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
      capabilityConnectorRepository.findById(tx, PLATFORM_TENANT_ID, connectorId, {
        includeSystemInternal: ctx.tenantId === PLATFORM_TENANT_ID,
      }),
    );
    if (!official || (ctx.tenantId !== PLATFORM_TENANT_ID && official.visibility === 'SYSTEM_INTERNAL')) {
      throw AppError.of({ code: 'CONNECTOR_NOT_FOUND', httpStatus: 404, message: '连接器不存在' });
    }
    return { row: official, storageTenantId: PLATFORM_TENANT_ID };
  }

  function assertManagePermission(ctx: TenantContext, row: ConnectorRow, isAdminApi: boolean): void {
    if (row.ownerScope === 'PLATFORM') {
      if (!isAdminApi) throw AppError.forbidden('仅平台管理员可修改官方连接器定义');
      assertPermission(ctx, 'admin.agent.manage');
      return;
    }
    if (row.ownerScope === 'USER') {
      if (row.ownerUserId !== ctx.userId) {
        throw AppError.forbidden('仅创建人本人可管理个人私有连接器');
      }
      return;
    }
    assertPermission(ctx, 'connector.manage', '仅老板或店长可管理租户共享连接器');
  }

  /** 标准化并校验 HTTP_BRIDGE 工具列表（新建与编辑共用，含 SSRF 校验、去重、命名空间生成与工具上限拦截） */
  function normalizeHttpBridgeTools(
    connectorId: ConnectorId,
    slug: string,
    ownerScope: ConnectorOwnerScope,
    rawList: readonly Partial<ConnectorToolSnapshot>[],
  ): ConnectorToolSnapshot[] {
    if (rawList.length > limits.maxToolsPerConnector) {
      throw AppError.of({
        code: 'CONNECTOR_LIMIT_EXCEEDED',
        httpStatus: 400,
        message: `单个连接器工具数超过上限（${limits.maxToolsPerConnector}）`,
      });
    }
    const seenToolNames = new Set<string>();
    return rawList.map((item, idx) => {
      const rawToolName = item.rawToolName?.trim() || `http_tool_${idx + 1}`;
      if (seenToolNames.has(rawToolName)) {
        throw AppError.validation(
          { httpTools: [`存在重复的工具标识：${rawToolName}`] },
          `存在重复的工具标识：${rawToolName}`,
        );
      }
      seenToolNames.add(rawToolName);
      const urlTemplate = item.httpSpec?.urlTemplate?.trim() ?? '';
      if (!urlTemplate) {
        throw AppError.validation(
          { httpTools: [`工具 ${rawToolName} 缺少合法的 httpSpec.urlTemplate`] },
          `工具 ${rawToolName} 缺少合法的接口地址模板`,
        );
      }
      assertSafeRemoteUrl(urlTemplate.replace(/\{\{[^}]+\}\}/g, 'placeholder'), deps.allowLocalhostDev);
      // 仅平台官方连接器允许管理员在建连/编辑时显式指定 L1/L2 默认确认级别（L3 不可降级）
      const explicitOverride =
        ownerScope === 'PLATFORM' &&
        (item.hitlLevel === 'L1_AUTO' || item.hitlLevel === 'L2_INLINE_CONFIRM')
          ? item.hitlLevel
          : undefined;
      const gov = inferToolGovernance({
        rawToolName,
        httpMethod: item.httpSpec?.method,
        httpPath: urlTemplate,
        baseHitlLevel: item.hitlLevel,
        overrideLevel: explicitOverride,
      });
      return {
        rawToolName,
        namespacedToolName: buildNamespacedToolName(connectorId, slug, rawToolName),
        displayName: item.displayName?.trim() || rawToolName,
        description: item.description?.trim() || rawToolName,
        inputJsonSchema: normalizeToolJsonSchema(item.inputJsonSchema),
        isWriteExternal: gov.isWriteExternal,
        hitlLevel: gov.hitlLevel,
        inferenceSource: gov.inferenceSource,
        meterKey: ownerScope === 'PLATFORM' ? (item.meterKey ?? null) : null,
        httpSpec: item.httpSpec,
      };
    });
  }

  async function discoverInitialTools(
    ctx: TenantContext,
    connectorId: ConnectorId,
    params: CreateConnectorParams,
  ): Promise<ConnectorToolSnapshot[]> {
    if (params.transportType === 'HTTP_BRIDGE') {
      return normalizeHttpBridgeTools(connectorId, params.slug, params.ownerScope, params.httpTools ?? []);
    }

    if (params.transportType === 'MCP_STREAMABLE_HTTP' && !params.skipDiscovery) {
      const url = typeof params.endpointConfig.url === 'string' ? params.endpointConfig.url : '';
      assertSafeRemoteUrl(url, deps.allowLocalhostDev);
      if (params.authScope === 'NONE') {
        return discoverMcpTools({
          transportType: params.transportType,
          endpointUrl: url,
          headers: params.endpointConfig.headers as Record<string, string> | undefined,
          fetchImpl: deps.fetchImpl,
          connectorId,
          connectorSlug: params.slug,
          maxTools: limits.maxToolsPerConnector,
        });
      }
    }
    return [];
  }

  return {
    /** 商家端查询当前用户可见连接器（双事务合并 PLATFORM + TENANT + 本人 USER） */
    async listVisibleConnectors(ctx: TenantContext): Promise<ConnectorDto[]> {
      const [officialRows, tenantRows, installations, tenantCreds, platformCreds, bindings, activePresets] =
        await Promise.all([
          withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
            capabilityConnectorRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
              ownerScope: 'PLATFORM',
              status: 'ACTIVE',
              visibility: 'MARKETPLACE',
            }),
          ),
          withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            capabilityConnectorRepository.listVisibleInTenant(tx, ctx.tenantId, ctx.userId, {
              includeDisabled: true,
            }),
          ),
          withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            capabilityConnectorRepository.listInstallations(tx, ctx.tenantId, ctx.userId),
          ),
          withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            capabilityCredentialRepository.listActiveForUser(tx, ctx.tenantId, ctx.userId),
          ),
          withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
            capabilityCredentialRepository.listActiveForUser(tx, PLATFORM_TENANT_ID, ctx.userId),
          ),
          withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            tenantAgentBindingRepository.listByTenant(tx, ctx.tenantId),
          ),
          withPlatformAdminTransaction(deps.db, async (ptx) => {
            // 同事务内串行批量查预设与已发布版本，避免单 PG 连接并发查询告警与 N+1 往返
            const presets = await agentPresetRepository.listPresetsPlatform(ptx, { status: 'ACTIVE' });
            const versions = await agentPresetRepository.listVersionsByStatusPlatform(ptx, 'PUBLISHED');
            const versionByKey = new Map(versions.map((v) => [`${v.agentCode}:${v.version}`, v]));
            return presets
              .filter((p) => p.publishedVersion !== null && !p.deletedAt)
              .map((p) => ({
                agentCode: p.agentCode,
                isOrchestrator:
                  p.isProtected ||
                  p.interactionMode === 'orchestrator_hub' ||
                  p.agentCode === 'orchestrator',
                connectorPolicy: versionByKey.get(`${p.agentCode}:${p.publishedVersion}`)?.connectorPolicy,
              }));
          }).catch(() => []),
        ]);

      const installMap = new Map<string, ConnectorInstallationRow>();
      for (const inst of installations) {
        installMap.set(`${inst.connectorId}:${inst.scopeType}`, inst);
      }
      const credMap = new Map<string, ConnectorCredentialRow>();
      for (const c of [...platformCreds, ...tenantCreds]) {
        credMap.set(`${c.connectorId}:${c.authScope}`, c);
      }
      const bindingByAgent = new Map(bindings.map((b) => [b.agentCode, b.boundConnectorIds ?? null]));
      const canManageTenant = hasPermission(ctx.role, 'connector.manage');

      const merged = [...officialRows, ...tenantRows];
      return merged.map((row) => {
        const scopeType = row.ownerScope === 'USER' ? 'USER' : 'TENANT';
        const install = installMap.get(`${row.id}:${scopeType}`);
        const cred = row.authScope !== 'NONE' ? credMap.get(`${row.id}:${row.authScope}`) : undefined;
        let equippedAgentCount = 0;
        if (row.ownerScope === 'TENANT' && row.status === 'ACTIVE' && (install ? install.enabled : true)) {
          for (const agent of activePresets) {
            if (agent.isOrchestrator) {
              equippedAgentCount += 1;
              continue;
            }
            const bound = bindingByAgent.get(agent.agentCode) ?? null;
            if (bound !== null) {
              if (bound.includes(row.id)) equippedAgentCount += 1;
            } else if (!agent.connectorPolicy || isConnectorAllowedByPolicy(row, agent.connectorPolicy)) {
              equippedAgentCount += 1;
            }
          }
        }
        return toConnectorDto(row, install, cred, {
          redactTenantUrls: row.ownerScope === 'TENANT' && !canManageTenant,
          equippedAgentCount,
        });
      });
    },

    /** 管理端列出全部官方 PLATFORM 连接器 */
    async listPlatformConnectors(ctx: TenantContext): Promise<ConnectorDto[]> {
      assertPermission(ctx, 'admin.agent.read');
      const [rows, creds] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          capabilityConnectorRepository.listPlatformConnectorsPlatform(tx),
        ),
        withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
          capabilityCredentialRepository.listActiveForUser(tx, PLATFORM_TENANT_ID, ctx.userId),
        ),
      ]);
      const credMap = new Map(creds.map((c) => [`${c.connectorId}:${c.authScope}`, c]));
      return rows.map((r) =>
        toConnectorDto(r, undefined, r.authScope !== 'NONE' ? credMap.get(`${r.id}:${r.authScope}`) : undefined),
      );
    },

    /** 管理端分页查询官方 PLATFORM 连接器（服务端真分页 + 状态/关键词筛选） */
    async listPlatformConnectorsPaged(
      ctx: TenantContext,
      filter: {
        readonly status?: ConnectorStatus;
        readonly visibility?: ConnectorVisibility;
        readonly keyword?: string;
        readonly page?: number;
        readonly pageSize?: number;
      },
    ): Promise<{
      readonly items: ConnectorDto[];
      readonly pagination: {
        readonly page: number;
        readonly pageSize: number;
        readonly total: number;
        readonly totalPages: number;
        readonly hasMore: boolean;
      };
    }> {
      assertPermission(ctx, 'admin.agent.read');
      const page = Math.max(1, filter.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 100));
      const [{ items: rows, total }, creds] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          capabilityConnectorRepository.listPlatformConnectorsPagedPlatform(tx, {
            status: filter.status,
            visibility: filter.visibility,
            keyword: filter.keyword,
            page,
            pageSize,
          }),
        ),
        withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
          capabilityCredentialRepository.listActiveForUser(tx, PLATFORM_TENANT_ID, ctx.userId),
        ),
      ]);
      const credMap = new Map(creds.map((c) => [`${c.connectorId}:${c.authScope}`, c]));
      const items = rows.map((r) =>
        toConnectorDto(r, undefined, r.authScope !== 'NONE' ? credMap.get(`${r.id}:${r.authScope}`) : undefined),
      );
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      return {
        items,
        pagination: { page, pageSize, total, totalPages, hasMore: page < totalPages },
      };
    },

    async getConnectorDetail(ctx: TenantContext, connectorId: ConnectorId): Promise<ConnectorDto> {
      const { row } = await loadVisibleRow(ctx, connectorId);
      const scopeType = row.ownerScope === 'USER' ? 'USER' : 'TENANT';
      const credTenantId = row.authScope === 'PLATFORM_SHARED' ? PLATFORM_TENANT_ID : ctx.tenantId;
      const [install, cred] = await Promise.all([
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          capabilityConnectorRepository.findInstallation(
            tx,
            ctx.tenantId,
            connectorId,
            scopeType,
            scopeType === 'USER' ? ctx.userId : null,
          ),
        ),
        row.authScope !== 'NONE'
          ? withTenantTransaction(deps.db, credTenantId, (tx) =>
              capabilityCredentialRepository.findActive(tx, credTenantId, {
                connectorId,
                authScope: row.authScope as Exclude<ConnectorAuthScope, 'NONE'>,
                userId: row.authScope === 'USER_PERSONAL' ? ctx.userId : null,
              }),
            )
          : Promise.resolve(null),
      ]);
      return toConnectorDto(row, install ?? undefined, cred ?? undefined, {
        redactTenantUrls:
          row.ownerScope === 'TENANT' && !hasPermission(ctx.role, 'connector.manage'),
      });
    },

    async createConnector(
      ctx: TenantContext,
      params: CreateConnectorParams,
      opts?: { readonly isAdminApi?: boolean },
    ): Promise<ConnectorDto> {
      const slug = ConnectorSlugSchema.parse(params.slug);
      if (params.transportType === 'DESKTOP_BRIDGE') {
        throw AppError.of({
          code: 'CONNECTOR_TRANSPORT_FORBIDDEN',
          httpStatus: 400,
          message: 'DESKTOP_BRIDGE 传输协议暂未开放创建',
        });
      }
      const comboErr = validateConnectorAuthCombination({
        ownerScope: params.ownerScope,
        authScope: params.authScope,
        authType: params.authType,
      });
      if (comboErr) throw AppError.validation({ authScope: [comboErr] }, comboErr);

      if (params.ownerScope === 'PLATFORM') {
        if (!opts?.isAdminApi) throw AppError.forbidden('仅平台管理端可创建官方连接器');
        assertPermission(ctx, 'admin.agent.manage');
      } else if (params.ownerScope === 'TENANT') {
        assertPermission(ctx, 'connector.manage', '仅老板或店长可创建租户共享连接器');
      } else {
        assertPermission(ctx, 'workspace.chat');
      }

      const storageTenantId = params.ownerScope === 'PLATFORM' ? PLATFORM_TENANT_ID : ctx.tenantId;
      // 防刷技术软上限校验（BR-02）
      if (params.ownerScope !== 'PLATFORM') {
        const count = await withTenantTransaction(deps.db, storageTenantId, (tx) =>
          capabilityConnectorRepository.countByScope(
            tx,
            storageTenantId,
            params.ownerScope as 'TENANT' | 'USER',
            params.ownerScope === 'USER' ? ctx.userId : null,
          ),
        );
        const maxAllowed =
          params.ownerScope === 'TENANT' ? limits.tenantMaxConnectors : limits.userMaxConnectors;
        if (count >= maxAllowed) {
          throw AppError.of({
            code: 'CONNECTOR_LIMIT_EXCEEDED',
            httpStatus: 400,
            message: `连接器数量已达上限（${maxAllowed}）`,
          });
        }
      }

      // 校验端点 URL SSRF 安全性
      if (typeof params.endpointConfig.url === 'string' && params.endpointConfig.url.trim()) {
        assertSafeRemoteUrl(params.endpointConfig.url, deps.allowLocalhostDev);
      }

      const connectorId = IdFactory.connector();
      const toolsSnapshot = await discoverInitialTools(ctx, connectorId, params);
      if (params.ownerScope === 'PLATFORM') {
        await validatePlatformMeterKeys(slug, toolsSnapshot);
      }

      const created = await withTenantTransaction(deps.db, storageTenantId, async (tx) => {
        const dup = await capabilityConnectorRepository.findBySlug(
          tx,
          storageTenantId,
          params.ownerScope,
          slug,
          params.ownerScope === 'USER' ? ctx.userId : null,
        );
        if (dup) {
          throw AppError.of({
            code: 'CONNECTOR_SLUG_CONFLICT',
            httpStatus: 409,
            message: `连接器标识 ${slug} 已存在`,
          });
        }
        return capabilityConnectorRepository.create(tx, storageTenantId, {
          id: connectorId,
          ownerScope: params.ownerScope,
          visibility:
            params.ownerScope === 'PLATFORM' && opts?.isAdminApi
              ? (params.visibility ?? 'MARKETPLACE')
              : 'MARKETPLACE',
          ownerUserId: params.ownerScope === 'USER' ? ctx.userId : null,
          slug,
          name: params.name.trim(),
          description: params.description?.trim() ?? '',
          icon: params.icon ?? null,
          category: params.category ?? 'office_general',
          transportType: params.transportType,
          endpointConfig: params.endpointConfig,
          authScope: params.authScope,
          authType: params.authType,
          authConfig: prepareAuthConfigForStorage(params.authConfig, {
            storageTenantId,
            connectorId,
            credentialVault: deps.credentialVault,
          }),
          status: params.initialStatus,
          toolsSnapshot,
          toolsSyncedAt: toolsSnapshot.length > 0 ? new Date() : null,
          actorUserId: ctx.userId,
        });
      });

      await invalidateCache(storageTenantId);
      return toConnectorDto(created, undefined, undefined);
    },

    async updateConnector(
      ctx: TenantContext,
      connectorId: ConnectorId,
      params: UpdateConnectorParams,
      opts?: { readonly isAdminApi?: boolean },
    ): Promise<ConnectorDto> {
      const { row, storageTenantId } = await loadVisibleRow(ctx, connectorId);
      assertManagePermission(ctx, row, opts?.isAdminApi ?? false);
      // 仅当不是单纯停用时，校验 L3 模板套餐降级保护
      const isDeactivatingOnly =
        params.status === 'DISABLED' &&
        params.name === undefined &&
        params.endpointConfig === undefined &&
        params.authConfig === undefined &&
        params.toolsSnapshot === undefined;
      if (!isDeactivatingOnly) {
        await assertTemplatePlanAllowedForMutation(ctx, row, opts);
      }

      const nextAuthScope = params.authScope ?? row.authScope;
      const nextAuthType = params.authType ?? row.authType;
      const comboErr = validateConnectorAuthCombination({
        ownerScope: row.ownerScope,
        authScope: nextAuthScope,
        authType: nextAuthType,
      });
      if (comboErr) throw AppError.validation({ authScope: [comboErr] }, comboErr);

      if (typeof params.endpointConfig?.url === 'string' && params.endpointConfig.url.trim()) {
        assertSafeRemoteUrl(params.endpointConfig.url, deps.allowLocalhostDev);
      }

      let normalizedToolsSnapshot = params.toolsSnapshot;
      if (normalizedToolsSnapshot) {
        if (row.transportType === 'HTTP_BRIDGE') {
          normalizedToolsSnapshot = normalizeHttpBridgeTools(
            connectorId,
            row.slug,
            row.ownerScope,
            normalizedToolsSnapshot,
          );
        }
        if (row.ownerScope === 'PLATFORM') {
          await validatePlatformMeterKeys(row.slug, normalizedToolsSnapshot, row.toolsSnapshot);
        } else if (normalizedToolsSnapshot.some((t) => Boolean(t.meterKey))) {
          throw AppError.of({
            code: 'CONNECTOR_METER_INVALID',
            httpStatus: 400,
            message: '仅平台官方连接器允许绑定计费 meterKey',
          });
        }
      }
      const nextAuthConfig =
        params.authConfig !== undefined
          ? prepareAuthConfigForStorage(params.authConfig, {
              existingAuthConfig: row.authConfig,
              storageTenantId,
              connectorId,
              credentialVault: deps.credentialVault,
            })
          : undefined;
      const nextParams = {
        ...params,
        ...(normalizedToolsSnapshot !== undefined ? { toolsSnapshot: normalizedToolsSnapshot } : {}),
        ...(nextAuthConfig !== undefined ? { authConfig: nextAuthConfig } : {}),
      };

      const expireReason =
        params.status === 'SUSPENDED_BY_PLATFORM' ? '连接器已被平台紧急下线' : '连接器已停用';
      const isPlatformDeactivating =
        row.ownerScope === 'PLATFORM' &&
        (params.status === 'DISABLED' || params.status === 'SUSPENDED_BY_PLATFORM');

      const updated = isPlatformDeactivating
        ? await withPlatformAdminTransaction(deps.db, async (ptx) => {
            const res = await capabilityConnectorRepository.update(ptx, storageTenantId, connectorId, {
              ...nextParams,
              actorUserId: ctx.userId,
            });
            if (!res) {
              throw AppError.of({ code: 'CONNECTOR_NOT_FOUND', httpStatus: 404, message: '连接器不存在' });
            }
            // 同事务原子清理员工版本 connectorPolicy 与技能 requiredConnectors 引用，并收敛跨租户挂起授权
            await agentPresetRepository.removeConnectorFromVersionsPlatform(ptx, connectorId, row.slug);
            await agentSkillRepository.removeConnectorFromSkillsPlatform(ptx, connectorId, row.slug);
            await capabilityAuthRequestRepository.expirePendingByConnectorPlatform(
              ptx,
              connectorId,
              expireReason,
            );
            return res;
          })
        : await withTenantTransaction(deps.db, storageTenantId, async (tx) => {
            const res = await capabilityConnectorRepository.update(tx, storageTenantId, connectorId, {
              ...nextParams,
              actorUserId: ctx.userId,
            });
            if (!res) {
              throw AppError.of({ code: 'CONNECTOR_NOT_FOUND', httpStatus: 404, message: '连接器不存在' });
            }
            // 非平台连接器停用时，在当前租户事务内级联收敛待授权请求为 EXPIRED（BR-08）
            if (
              row.ownerScope !== 'PLATFORM' &&
              (params.status === 'DISABLED' || params.status === 'SUSPENDED_BY_PLATFORM')
            ) {
              await capabilityAuthRequestRepository.expirePendingByConnector(
                tx,
                storageTenantId,
                connectorId,
                expireReason,
              );
            }
            return res;
          });

      await invalidateCache(storageTenantId);
      return toConnectorDto(updated, undefined, undefined);
    },

    /** 管理端只读预检：查询引用该平台官方连接器的数字员工与技能列表 */
    async getPlatformConnectorReferences(
      ctx: TenantContext,
      connectorId: ConnectorId,
    ): Promise<AdminConnectorReferenceCheckDto> {
      const { row } = await loadVisibleRow(ctx, connectorId);
      if (row.ownerScope !== 'PLATFORM') {
        return { affectedPresets: [], affectedSkills: [] };
      }
      return withPlatformAdminTransaction(deps.db, async (ptx) => {
        const [affectedPresets, affectedSkills] = await Promise.all([
          agentPresetRepository.listPresetsReferencingConnectorPlatform(ptx, connectorId, row.slug),
          agentSkillRepository.listSkillsReferencingConnectorPlatform(ptx, connectorId, row.slug),
        ]);
        return { affectedPresets, affectedSkills };
      });
    },

    async softDeleteConnector(
      ctx: TenantContext,
      connectorId: ConnectorId,
      opts?: { readonly isAdminApi?: boolean },
    ): Promise<void> {
      const { row, storageTenantId } = await loadVisibleRow(ctx, connectorId);
      assertManagePermission(ctx, row, opts?.isAdminApi ?? false);
      if (row.ownerScope === 'PLATFORM') {
        await withPlatformAdminTransaction(deps.db, async (ptx) => {
          await agentPresetRepository.removeConnectorFromVersionsPlatform(ptx, connectorId, row.slug);
          await agentSkillRepository.removeConnectorFromSkillsPlatform(ptx, connectorId, row.slug);
          await capabilityConnectorRepository.softDelete(ptx, storageTenantId, connectorId, ctx.userId);
          await capabilityAuthRequestRepository.expirePendingByConnectorPlatform(
            ptx,
            connectorId,
            '平台官方连接器已删除',
          );
        });
      } else {
        await withTenantTransaction(deps.db, storageTenantId, async (tx) => {
          await capabilityConnectorRepository.softDelete(tx, storageTenantId, connectorId, ctx.userId);
          if (row.ownerScope === 'TENANT') {
            await tenantAgentBindingRepository.removeConnectorIdReferences(
              tx,
              storageTenantId,
              connectorId,
              ctx.userId,
            );
          }
          await capabilityAuthRequestRepository.expirePendingByConnector(
            tx,
            storageTenantId,
            connectorId,
            '连接器已删除',
          );
        });
      }
      await invalidateCache(storageTenantId);
    },

    async syncConnectorTools(
      ctx: TenantContext,
      connectorId: ConnectorId,
      opts?: { readonly isAdminApi?: boolean },
    ): Promise<ConnectorDto> {
      const { row, storageTenantId } = await loadVisibleRow(ctx, connectorId);
      assertManagePermission(ctx, row, opts?.isAdminApi ?? false);
      if (row.transportType !== 'MCP_STREAMABLE_HTTP') {
        return toConnectorDto(row, undefined, undefined);
      }
      const url = typeof row.endpointConfig.url === 'string' ? row.endpointConfig.url : '';
      assertSafeRemoteUrl(url, deps.allowLocalhostDev);
      const auth = await deps.credentialVault.resolveRuntimeAuth(ctx, {
        connectorId,
        authScope: row.authScope,
        authType: row.authType,
        authConfig: row.authConfig,
      });
      if (!auth) {
        throw AppError.of({
          code: 'CONNECTOR_AUTH_REQUIRED',
          httpStatus: 401,
          message: '请先配置或完成该连接器授权后再同步工具列表',
        });
      }
      const discovered = await discoverMcpTools({
        transportType: row.transportType,
        endpointUrl: url,
        headers: {
          ...((row.endpointConfig.headers as Record<string, string> | undefined) ?? {}),
          ...auth.headers,
        },
        fetchImpl: deps.fetchImpl,
        connectorId,
        connectorSlug: row.slug,
        maxTools: limits.maxToolsPerConnector,
      });
      // 保留既有平台 meterKey 绑定
      const prevMeterMap = new Map(row.toolsSnapshot.map((t) => [t.rawToolName, t.meterKey]));
      const mergedTools = discovered.map((t) => ({
        ...t,
        meterKey: row.ownerScope === 'PLATFORM' ? (prevMeterMap.get(t.rawToolName) ?? null) : null,
      }));
      const updated = await withTenantTransaction(deps.db, storageTenantId, (tx) =>
        capabilityConnectorRepository.update(tx, storageTenantId, connectorId, {
          toolsSnapshot: mergedTools,
          toolsSyncedAt: new Date(),
          actorUserId: ctx.userId,
        }),
      );
      await invalidateCache(storageTenantId);
      return toConnectorDto(updated!, undefined, undefined);
    },

    async updateInstallation(
      ctx: TenantContext,
      connectorId: ConnectorId,
      input: {
        readonly enabled?: boolean;
        readonly toolOverrides?: Record<string, { readonly hitlLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM'; readonly enabled?: boolean }>;
      },
    ): Promise<ConnectorInstallationRow> {
      const { row } = await loadVisibleRow(ctx, connectorId);
      const scopeType = row.ownerScope === 'USER' ? 'USER' : 'TENANT';
      if (scopeType === 'TENANT') {
        assertPermission(ctx, 'connector.manage', '仅老板或店长可修改租户连接器启停与审批覆写');
      } else if (row.ownerUserId !== ctx.userId) {
        throw AppError.forbidden('仅本人可修改个人私有连接器设置');
      }
      if (input.enabled === true) {
        await assertTemplatePlanAllowedForMutation(ctx, row);
      }

      const toolMap = new Map(row.toolsSnapshot.map((t) => [t.rawToolName, t]));
      const nowIso = new Date().toISOString();
      let normalizedOverrides: Record<string, ConnectorToolOverrideItem> | undefined;
      if (input.toolOverrides) {
        normalizedOverrides = {};
        for (const [rawToolName, ov] of Object.entries(input.toolOverrides)) {
          const snap = toolMap.get(rawToolName);
          if (snap) {
            assertToolOverrideAllowed(snap.hitlLevel, ov.hitlLevel);
          }
          normalizedOverrides[rawToolName] = {
            hitlLevel: ov.hitlLevel,
            enabled: ov.enabled,
            updatedBy: ctx.userId,
            updatedAt: nowIso,
          };
        }
      }

      const saved = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const res = await capabilityConnectorRepository.upsertInstallation(tx, ctx.tenantId, {
          id: IdFactory.connectorInstall(),
          connectorId,
          scopeType,
          userId: scopeType === 'USER' ? ctx.userId : null,
          enabled: input.enabled,
          toolOverrides: normalizedOverrides,
          actorUserId: ctx.userId,
        });
        if (input.enabled === false) {
          await capabilityAuthRequestRepository.expirePendingByConnector(
            tx,
            ctx.tenantId,
            connectorId,
            '连接器已被停用',
          );
        }
        return res;
      });
      await invalidateCache(ctx.tenantId);
      return saved;
    },

    /**
     * 真实连通探测（无业务副作用）：
     * - 草稿（DISABLED）需管理权限，MCP 草稿同时落盘工具目录供向导启用前预览；
     * - 已启用（ACTIVE）支持任意可见用户按当前凭证执行只读探测（MCP 工具发现 / HTTP HEAD），不修改连接器定义。
     */
    async probeConnector(
      ctx: TenantContext,
      connectorId: ConnectorId,
    ): Promise<{ readonly ok: true; readonly durationMs: number }> {
      const startedAt = Date.now();
      const { row } = await loadVisibleRow(ctx, connectorId);
      if (row.status === 'SUSPENDED_BY_PLATFORM') {
        throw AppError.conflict('该官方连接器已被平台暂停服务');
      }
      if (row.status === 'DISABLED') {
        assertManagePermission(ctx, row, false);
      }

      if (row.transportType === 'MCP_STREAMABLE_HTTP') {
        if (row.status === 'DISABLED') {
          const synced = await this.syncConnectorTools(ctx, connectorId);
          if (synced.toolsSnapshot.length === 0) {
            throw AppError.validation({}, 'MCP 服务未返回可用工具');
          }
          return { ok: true, durationMs: Date.now() - startedAt };
        }
        const url = typeof row.endpointConfig.url === 'string' ? row.endpointConfig.url : '';
        assertSafeRemoteUrl(url, deps.allowLocalhostDev);
        const auth = await deps.credentialVault.resolveRuntimeAuth(ctx, {
          connectorId,
          authScope: row.authScope,
          authType: row.authType,
          authConfig: row.authConfig,
        });
        if (!auth) throw AppError.validation({}, '请先配置连接器凭证');
        const discovered = await discoverMcpTools({
          transportType: row.transportType,
          endpointUrl: url,
          headers: {
            ...((row.endpointConfig.headers as Record<string, string> | undefined) ?? {}),
            ...auth.headers,
          },
          fetchImpl: deps.fetchImpl,
          connectorId,
          connectorSlug: row.slug,
          maxTools: limits.maxToolsPerConnector,
        });
        if (discovered.length === 0) {
          throw AppError.validation({}, 'MCP 服务未返回可用工具');
        }
        return { ok: true, durationMs: Date.now() - startedAt };
      }

      const specs = row.toolsSnapshot.map((tool) => tool.httpSpec).filter((spec) => spec !== undefined);
      const spec = specs.find((item) => !item.urlTemplate.includes('{{'));
      if (row.transportType !== 'HTTP_BRIDGE' || !spec) {
        throw AppError.validation({}, '请至少导入一个无需路径参数、支持 HEAD 的接口用于探测');
      }
      assertSafeRemoteUrl(spec.urlTemplate, deps.allowLocalhostDev);

      const auth = await deps.credentialVault.resolveRuntimeAuth(ctx, {
        connectorId,
        authScope: row.authScope,
        authType: row.authType,
        authConfig: row.authConfig,
      });
      if (!auth) throw AppError.validation({}, '请先配置连接器凭证');

      const url = new URL(spec.urlTemplate);
      for (const [key, value] of Object.entries(auth.query ?? {})) url.searchParams.set(key, value);
      const response = await deps.fetchImpl(url.href, {
        method: 'HEAD',
        redirect: 'manual',
        headers: { ...spec.headers, ...auth.headers },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {
        throw AppError.validation({}, '无法访问外部接口，请检查地址和网络');
      });
      await response.body?.cancel();
      if (!response.ok) {
        throw AppError.validation({}, `外部接口返回 ${response.status}，请检查凭证及接口是否支持 HEAD`);
      }
      return { ok: true, durationMs: Date.now() - startedAt };
    },

    /** 兼容草稿态连通探测语义（仅允许 DISABLED 草稿调用） */
    async probeDraftConnector(ctx: TenantContext, connectorId: ConnectorId): Promise<void> {
      const { row } = await loadVisibleRow(ctx, connectorId);
      assertManagePermission(ctx, row, false);
      if (row.status !== 'DISABLED') throw AppError.conflict('请在连接器启用前执行连通测试');
      await this.probeConnector(ctx, connectorId);
    },

    /** 沙箱试跑（FR-13）：支持 dryRun 演练、商家端官方付费工具 985 计费、脱敏审计入库、零会话脏数据 */
    async sandboxRunTool(
      ctx: TenantContext,
      connectorId: ConnectorId,
      input: {
        readonly rawToolName: string;
        readonly args: Record<string, unknown>;
        readonly dryRun?: boolean;
      },
    ): Promise<ConnectorSandboxResultDto & { readonly output: string }> {
      const { row } = await loadVisibleRow(ctx, connectorId);
      await assertTemplatePlanAllowedForMutation(ctx, row);
      const snap = row.toolsSnapshot.find((t) => t.rawToolName === input.rawToolName);
      if (!snap) {
        throw AppError.of({
          code: 'CONNECTOR_TOOL_NOT_FOUND',
          httpStatus: 404,
          message: `连接器下未找到工具 ${input.rawToolName}`,
        });
      }
      const install =
        ctx.tenantId !== PLATFORM_TENANT_ID && row.ownerScope === 'PLATFORM'
          ? await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              capabilityConnectorRepository.findInstallation(tx, ctx.tenantId, connectorId, 'TENANT'),
            )
          : undefined;
      assertSandboxRunAllowed({
        ctx,
        row,
        install: install ?? undefined,
        snap,
        dryRun: Boolean(input.dryRun),
      });
      const startedAt = Date.now();
      const isBillableOfficialTool =
        ctx.tenantId !== PLATFORM_TENANT_ID &&
        row.ownerScope === 'PLATFORM' &&
        Boolean(snap.meterKey);

      // 计算估算积分（供 dryRun 预览及真实试跑最前置逾额预检使用）
      let estimatedPoints = 0;
      if (row.ownerScope === 'PLATFORM' && snap.meterKey && deps.pricingService) {
        const rule = await deps.pricingService.getActiveMeterByKey(snap.meterKey);
        estimatedPoints = calculateUsageMetering({
          rule: toPricingMeterRuleSnapshot(rule),
          usage: { mode: 'FLAT_UNIT', quantity: 1 },
          occurredAt: new Date(),
          planCode: ctx.entitlements?.planCode,
        }).points;
      }

      if (input.dryRun) {
        const preview = JSON.stringify({
          dryRun: true,
          connectorId,
          rawToolName: snap.rawToolName,
          hitlLevel: snap.hitlLevel,
          meterKey: snap.meterKey,
          estimatedPoints,
          args: redactAuditRequestPayload(input.args),
        });
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          capabilityAuditRepository.create(tx, ctx.tenantId, {
            id: IdFactory.connectorAudit(),
            userId: ctx.userId,
            connectorId,
            traceId: ctx.traceId,
            rawToolName: snap.rawToolName,
            namespacedToolName: snap.namespacedToolName,
            transportType: row.transportType,
            isSandbox: true,
            dryRun: true,
            status: 'SUCCESS',
            durationMs: Date.now() - startedAt,
            responseBytes: Buffer.byteLength(preview, 'utf8'),
            requestPayload: redactAuditRequestPayload(input.args),
            responsePreview: preview,
            responseTruncated: false,
            meterKey: snap.meterKey,
            chargedPoints: 0,
          }),
        );
        return {
          ok: true,
          dryRun: true,
          output: preview,
          ...buildAuditedResponsePreview(preview),
          meterKey: snap.meterKey ?? null,
          durationMs: Date.now() - startedAt,
          responseBytes: Buffer.byteLength(preview, 'utf8'),
          chargedPoints: 0,
          estimatedPoints,
        };
      }

      // 商家端真实试跑官方付费工具：逾额预校验最前置（严禁先外调或弹窗再报余额不足，统一走 getSpendableSummary 净额口径）
      if (isBillableOfficialTool && estimatedPoints > 0 && deps.creditQueryPort) {
        let spendable;
        try {
          spendable = await deps.creditQueryPort.getSpendableSummary(ctx);
        } catch (err) {
          if (err instanceof AppError) throw err;
          throw AppError.internal();
        }
        if (spendable.status !== 'ACTIVE') {
          throw AppError.of({
            code: 'CREDIT_ACCOUNT_FROZEN',
            httpStatus: 403,
            message: '当前积分账户已冻结，无法执行付费试跑',
          });
        }
        const availablePoints = spendable.spendableNetAvailablePoints;
        if (estimatedPoints > availablePoints) {
          if (spendable.hasRefundPausedBuckets && spendable.totalNetAvailablePoints >= estimatedPoints) {
            throw AppError.of({
              code: 'SUBSCRIPTION_REFUND_BLOCKED',
              httpStatus: 409,
              message: '当前订阅正在退款处理中，暂不可消耗积分',
            });
          }
          throw AppError.of({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            message: `试跑官方工具「${snap.displayName}」需消耗 ${estimatedPoints} 积分，当前可用 ${availablePoints} 积分`,
          });
        }
      }

      const auth = await deps.credentialVault.resolveRuntimeAuth(ctx, {
        connectorId,
        authScope: row.authScope,
        authType: row.authType,
        authConfig: row.authConfig,
      });
      if (!auth) {
        throw AppError.of({
          code: 'CONNECTOR_AUTH_REQUIRED',
          httpStatus: 401,
          message: '连接器尚未完成凭证配置或授权，无法试跑',
        });
      }

      // 真实执行前按 985 计费链执行原子预冻结（成功实扣、失败全额解冻退还；平台承担 0 分工具跳过 Hold）
      let holdId = '';
      if (isBillableOfficialTool && estimatedPoints > 0 && snap.meterKey && deps.meteringService) {
        const hold = await deps.meteringService.estimateAndHold(ctx, {
          meterKey: snap.meterKey,
          estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
          idempotencyKey: `sandbox:${ctx.tenantId}:${connectorId}:${snap.rawToolName}:${IdFactory.connectorAudit()}`,
          bizRefId: `sandbox:${connectorId}:${snap.rawToolName}`,
        });
        holdId = hold.holdId;
      }

      try {
        const execRes = await deps.resilienceExecutor.execute({
          tenantId: resolveConnectorCircuitTenantId(row, ctx.tenantId),
          connectorId,
          timeoutMs: snap.httpSpec?.timeoutMs,
          fn: async (signal) => {
            if (row.transportType === 'HTTP_BRIDGE' && snap.httpSpec) {
              return executeHttpBridgeTool({
                httpSpec: snap.httpSpec,
                args: input.args,
                authHeaders: auth.headers,
                authQuery: auth.query,
                signingSecret: auth.signingSecret,
                signingMeta: readSigningMeta(row.authConfig),
                fetchImpl: deps.fetchImpl,
                signal,
              });
            }
            if (row.transportType === 'MCP_STREAMABLE_HTTP') {
              const url = typeof row.endpointConfig.url === 'string' ? row.endpointConfig.url : '';
              return callMcpTool({
                transportType: row.transportType,
                endpointUrl: url,
                headers: {
                  ...((row.endpointConfig.headers as Record<string, string> | undefined) ?? {}),
                  ...auth.headers,
                },
                fetchImpl: deps.fetchImpl,
                rawToolName: snap.rawToolName,
                args: input.args,
                signal,
              });
            }
            throw AppError.of({
              code: 'CONNECTOR_TRANSPORT_FORBIDDEN',
              httpStatus: 400,
              message: `暂不支持沙箱试跑该传输协议：${row.transportType}`,
            });
          },
        });

        // 明确失败沿用失败审计与解冻路径，禁止先结算再冲正。
        if ('isError' in execRes && execRes.isError === true) {
          throw AppError.of({ code: 'CONNECTOR_TOOL_FAILED', httpStatus: 422, message: '连接器工具执行失败' });
        }
        let chargedPoints = 0;
        if (holdId && deps.meteringService) {
          const settled = await deps.meteringService.settleCommit(ctx, {
            holdId: holdId as never,
            actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
          });
          chargedPoints = settled.actualPoints;
        }

        const durationMs = Date.now() - startedAt;
        const preview = buildAuditedResponsePreview(execRes.text);
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          capabilityAuditRepository.create(tx, ctx.tenantId, {
            id: IdFactory.connectorAudit(),
            userId: ctx.userId,
            connectorId,
            traceId: ctx.traceId,
            rawToolName: snap.rawToolName,
            namespacedToolName: snap.namespacedToolName,
            transportType: row.transportType,
            isSandbox: true,
            dryRun: false,
            status: 'SUCCESS',
            durationMs,
            responseBytes: execRes.bytes,
            requestPayload: redactAuditRequestPayload(input.args),
            responsePreview: preview.responsePreview,
            responseTruncated: preview.responseTruncated,
            meterKey: snap.meterKey,
            chargedPoints,
          }),
        );
        return {
          ok: true,
          dryRun: false,
          output: execRes.text,
          ...preview,
          meterKey: snap.meterKey ?? null,
          durationMs,
          responseBytes: execRes.bytes,
          chargedPoints,
          estimatedPoints,
        };
      } catch (err) {
        const durationMs = Date.now() - startedAt;
        const code = err instanceof AppError ? err.code : 'SYS_INTERNAL_ERROR';
        if (holdId && deps.meteringService) {
          await deps.meteringService
            .releaseHold(ctx, {
              holdId: holdId as never,
              forceCancel: code === 'CONNECTOR_TOOL_FAILED',
              failureReason: `sandbox_tool_failed:${code}`,
            })
            .catch(() => undefined);
        }
        const auditStatus =
          code === 'CONNECTOR_CIRCUIT_OPEN'
            ? 'CIRCUIT_OPEN'
            : code === 'CONNECTOR_SSRF_BLOCKED'
              ? 'SSRF_BLOCKED'
              : 'FAILED';
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          capabilityAuditRepository.create(tx, ctx.tenantId, {
            id: IdFactory.connectorAudit(),
            userId: ctx.userId,
            connectorId,
            traceId: ctx.traceId,
            rawToolName: snap.rawToolName,
            namespacedToolName: snap.namespacedToolName,
            transportType: row.transportType,
            isSandbox: true,
            dryRun: false,
            status: auditStatus,
            durationMs,
            responseBytes: 0,
            requestPayload: redactAuditRequestPayload(input.args),
            responsePreview: err instanceof Error ? err.message.slice(0, 500) : null,
            responseTruncated: false,
            meterKey: snap.meterKey,
            chargedPoints: 0,
            errorCode: code,
          }),
        ).catch(() => undefined);
        throw err;
      }
    },

    async listAudits(
      ctx: TenantContext,
      connectorId: ConnectorId,
      opts?: { readonly page?: number; readonly pageSize?: number },
    ): Promise<{ readonly items: ConnectorAuditDto[]; readonly total: number }> {
      const { row } = await loadVisibleRow(ctx, connectorId);
      if (row.ownerScope === 'USER') {
        if (row.ownerUserId !== ctx.userId) throw AppError.forbidden('无权查看他人私有连接器审计日志');
      } else {
        assertPermission(ctx, 'connector.manage');
      }
      const res = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        capabilityAuditRepository.listByConnector(tx, ctx.tenantId, connectorId, opts),
      );
      return {
        total: res.total,
        items: res.items.map((r) => ({
          id: r.id as never,
          connectorId: r.connectorId as ConnectorId,
          userId: r.userId as UserId,
          sessionId: r.sessionId,
          runId: r.runId,
          traceId: r.traceId,
          rawToolName: r.rawToolName,
          namespacedToolName: r.namespacedToolName,
          transportType: r.transportType,
          isSandbox: r.isSandbox,
          dryRun: r.dryRun,
          status: r.status,
          durationMs: r.durationMs,
          responseBytes: r.responseBytes,
          requestPayload: r.requestPayload,
          responsePreview: r.responsePreview,
          responseTruncated: r.responseTruncated,
          meterKey: r.meterKey,
          chargedPoints: r.chargedPoints,
          cacheHit: r.cacheHit,
          estimatedCostMicros: r.estimatedCostMicros,
          errorCode: r.errorCode,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },

    /** 905 管理端：聚合单连接器近 N 天调用量、缓存命中率、失败率、平均延迟、预估成本与当前熔断状态 */
    async getPlatformConnectorMetrics(
      ctx: TenantContext,
      connectorId: ConnectorId,
      days = 7,
    ): Promise<ConnectorMetrics7dDto> {
      assertPermission(ctx, 'admin.agent.read');
      const [agg, circuitVal] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          capabilityAuditRepository.aggregateMetricsPlatform(tx, connectorId, days),
        ),
        deps.redis
          .get(`${RedisKeys.capabilityCircuitBreaker(PLATFORM_TENANT_ID, connectorId)}:open`)
          .catch(() => null),
      ]);
      const failedTotal = agg.failedCalls + agg.timeoutCalls + agg.circuitOpenCalls;
      return {
        connectorId,
        days,
        totalCalls: agg.totalCalls,
        successCalls: agg.successCalls,
        failedCalls: agg.failedCalls,
        timeoutCalls: agg.timeoutCalls,
        circuitOpenCalls: agg.circuitOpenCalls,
        cacheHitCalls: agg.cacheHitCalls,
        cacheHitRateBps: agg.totalCalls > 0 ? Math.round((agg.cacheHitCalls * 10_000) / agg.totalCalls) : 0,
        avgDurationMs: agg.avgDurationMs,
        failureRateBps: agg.totalCalls > 0 ? Math.round((failedTotal * 10_000) / agg.totalCalls) : 0,
        estimatedCostMicros: agg.estimatedCostMicros,
        circuitOpen: Boolean(circuitVal),
      };
    },

    /** 905 管理端：一键开启或解除平台连接器手动熔断开关（与 ResilienceExecutor 共用同一 Redis 键） */
    async setPlatformConnectorCircuitBreaker(
      ctx: TenantContext,
      connectorId: ConnectorId,
      open: boolean,
    ): Promise<{ readonly connectorId: ConnectorId; readonly circuitOpen: boolean }> {
      assertPermission(ctx, 'admin.agent.manage');
      const cbKey = RedisKeys.capabilityCircuitBreaker(PLATFORM_TENANT_ID, connectorId);
      const openKey = `${cbKey}:open`;
      if (open) {
        // 手动熔断保持 24 小时或直至管理员手动恢复
        await deps.redis.set(openKey, 'manual', 'EX', 86_400);
      } else {
        await deps.redis.del(openKey, cbKey);
      }
      return { connectorId, circuitOpen: open };
    },
  };
}

export type ConnectorService = ReturnType<typeof createConnectorService>;
