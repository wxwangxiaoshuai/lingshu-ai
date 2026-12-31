import { z } from 'zod';
import { calculateUsageMetering } from '@lingshu/billing';
import {
  AppError,
  connectorFailure,
  findOfficialConnectorTemplate,
  hasPermission,
  IdFactory,
  isTemplateAllowedByPlan,
  PLATFORM_TENANT_ID,
  type A2UIV1Message,
  type AgentConnectorPolicy,
  type AgentRunId,
  type AgentTurnId,
  type ConnectorAuthMode,
  type ConnectorCapabilityCategory,
  type ConnectorId,
  type HitlLevel,
  type Logger,
  type PermissionCode,
  type PlanCode,
  type SessionId,
  type SurfaceId,
  type TenantContext,
} from '@lingshu/shared';
import {
  capabilityAuditRepository,
  connectorDispatchRepository,
  capabilityAuthRequestRepository,
  capabilityConnectorRepository,
  withTenantTransaction,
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
import { inferToolGovernance } from '../domain/inference.js';
import { normalizeToolJsonSchema } from '../domain/json-schema-normalizer.js';
import { executeHttpBridgeTool } from '../adapters/http-bridge.adapter.js';
import { callMcpTool } from '../adapters/mcp-client.adapter.js';
import type { ResilienceExecutor } from '../adapters/resilience-executor.js';
import type { CredentialVaultService } from './credential-vault.service.js';
import { resolveConnectorCircuitTenantId } from './connector-sandbox.helpers.js';

const AUTH_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const FALLBACK_ZOD_SCHEMA = z.record(z.unknown());

/** 与 @lingshu/agent-runtime ToolSpec 结构对齐（零跨包循环依赖） */
export interface DynamicResolvedToolSpec {
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
  readonly parameters: z.ZodTypeAny;
  readonly rawJsonSchema: Record<string, unknown>;
  readonly hitlLevel: HitlLevel;
  readonly isWriteExternal: boolean;
  readonly recoveryPolicy?: 'SAFE_RETRY' | 'IDEMPOTENT_REPLAY' | 'VERIFY_BEFORE_RETRY' | 'MANUAL_RECONCILE';
  readonly delegatable: boolean;
  readonly connectorId: string;
  readonly rawToolName: string;
  readonly meterKey: string | null;
  readonly dynamicGovernance: {
    readonly connectorId: string;
    readonly rawToolName: string;
    readonly ownerScope: 'PLATFORM' | 'TENANT' | 'USER';
    readonly authScope: 'NONE' | 'PLATFORM_SHARED' | 'TENANT_SHARED' | 'USER_PERSONAL';
    readonly hitlLevel: HitlLevel;
    readonly isWriteExternal: boolean;
    readonly requiredPermission?: PermissionCode;
    readonly meterKey?: string | null;
    readonly rawJsonSchema?: Record<string, unknown>;
    readonly allowAutoApproveOverride: boolean;
  };
  execute(ctx: TenantContext, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
}

export interface RuntimeBridgeDeps {
  readonly db: LingShuDb;
  readonly credentialVault: CredentialVaultService;
  readonly resilienceExecutor: ResilienceExecutor;
  readonly fetchImpl: typeof fetch;
  readonly pricingService?: PricingService;
  readonly meteringService?: MeteringService;
  readonly creditQueryPort?: CreditQueryPort;
  readonly logger: Logger;
}

function buildConnectorAuthCard(input: {
  readonly authRequestId: string;
  readonly connectorId: string;
  readonly connectorName: string;
  readonly connectorIcon?: string | null;
  readonly authMode: ConnectorAuthMode;
  readonly authScope?: 'PLATFORM_SHARED' | 'TENANT_SHARED' | 'USER_PERSONAL';
  readonly canConfigureInPlace: boolean;
  readonly requestedScopes: readonly string[];
  readonly expiresAt: Date;
  readonly summary: string;
}): A2UIV1Message {
  return {
    version: '1.0',
    updateComponents: {
      // 确定性合法 SurfaceId（满足 SurfaceIdSchema sfc_ 前缀校验），便于后续 updateDataModel(/status) 精准命中
      surfaceId: `sfc_${input.authRequestId}` as SurfaceId,
      components: [
        {
          id: `cauth_${input.authRequestId}`,
          component: 'connector_auth',
          props: {
            authRequestId: input.authRequestId,
            connectorId: input.connectorId,
            connectorName: input.connectorName,
            connectorIcon: input.connectorIcon ?? undefined,
            authMode: input.authMode,
            ...(input.authScope ? { authScope: input.authScope } : {}),
            canConfigureInPlace: input.canConfigureInPlace,
            requestedScopes: [...input.requestedScopes],
            status: 'PENDING',
            expiresAt: input.expiresAt.toISOString(),
            summary: input.summary,
          },
        },
      ],
    },
  };
}

function buildCreditInsufficientCard(requiredPoints: number, availablePoints: number): A2UIV1Message {
  return {
    version: '1.0',
    updateComponents: {
      surfaceId: IdFactory.surface(),
      components: [
        {
          id: `credit_block_${Date.now()}`,
          component: 'credit_insufficient',
          props: { requiredPoints, availablePoints },
        },
      ],
    },
  };
}

/** 运行期数字员工外部工具三态装配上下文 */
export interface RuntimeAgentConnectorScope {
  readonly isOrchestrator: boolean;
  /** 三态：null=跟随岗位默认推荐；[]=明确禁止所有 TENANT 连接器；非空=显式允许列表 */
  readonly boundConnectorIds: readonly string[] | null;
}

/** 判定连接器是否在员工连接器权限上界策略（connectorPolicy）允许范围内（P0-1） */
export function isConnectorAllowedByPolicy(
  connector: { readonly id: string; readonly slug: string; readonly category: string },
  policy?: AgentConnectorPolicy,
): boolean {
  if (!policy || policy.mode === 'ALL') return true;
  if (policy.mode === 'NONE') return false;
  if (policy.allowedConnectorIds.includes(connector.id) || policy.allowedConnectorIds.includes(connector.slug)) {
    return true;
  }
  return policy.allowedCategories.includes(connector.category as ConnectorCapabilityCategory);
}

/** L3 模板降级运行期拦截判定（BR-02） */
export function isRowBlockedByTemplatePlan(row: Pick<ConnectorRow, 'templateCode'>, planCode?: PlanCode): boolean {
  if (!row.templateCode || !planCode) return false;
  const tpl = findOfficialConnectorTemplate(row.templateCode);
  return Boolean(tpl && !isTemplateAllowedByPlan(tpl, planCode));
}

/**
 * 运行期外部连接器三态过滤纯函数（FR-06 / BR-04）：
 * 1. connectorPolicy.mode === 'NONE' -> []
 * 2. 工作台 929 单轮屏蔽 selectedConnectorIds=[] -> []
 * 3. L3 模板套餐降级拦截
 * 4. 工作台 929 单轮显式点选交集（最高优先级）
 * 5. USER 个人私有连接器不受租户 boundConnectorIds 影响，仅受岗位上界约束
 * 6. TENANT / PLATFORM：总管家或 boundConnectorIds===null 走默认策略；专项员工显式绑定（含 []）严格按绑定列表
 */
export function filterScopedConnectors<T extends { readonly row: ConnectorRow }>(
  enabled: readonly T[],
  opts: {
    readonly selectedConnectorIds?: readonly string[];
    readonly connectorPolicy?: AgentConnectorPolicy;
    readonly agentScope?: RuntimeAgentConnectorScope;
    readonly planCode?: PlanCode;
  },
): T[] {
  if (opts.connectorPolicy?.mode === 'NONE') return [];
  if (opts.selectedConnectorIds !== undefined && opts.selectedConnectorIds.length === 0) return [];

  const selectedSet = opts.selectedConnectorIds ? new Set(opts.selectedConnectorIds) : null;
  const boundSet =
    opts.agentScope && !opts.agentScope.isOrchestrator && opts.agentScope.boundConnectorIds !== null
      ? new Set(opts.agentScope.boundConnectorIds)
      : null;

  return enabled.filter(({ row }) => {
    if (isRowBlockedByTemplatePlan(row, opts.planCode)) return false;
    if (selectedSet && !selectedSet.has(row.id)) return false;
    if (row.ownerScope === 'USER') {
      return !opts.connectorPolicy || isConnectorAllowedByPolicy(row, opts.connectorPolicy);
    }
    if (boundSet !== null) {
      return boundSet.has(row.id);
    }
    return !opts.connectorPolicy || isConnectorAllowedByPolicy(row, opts.connectorPolicy);
  });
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

/**
 * 面向 @lingshu/agent-runtime 的三窄 Port 统一适配器（CapabilityProvider / ToolAuthGate / ToolBillingGate）
 */
export function createRuntimeBridgeService(deps: RuntimeBridgeDeps) {
  async function loadEnabledConnectors(
    ctx: TenantContext,
  ): Promise<Array<{ readonly row: ConnectorRow; readonly install?: ConnectorInstallationRow }>> {
    const [officialRows, tenantRows, installations] = await Promise.all([
      withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        capabilityConnectorRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
          ownerScope: 'PLATFORM',
          visibility: 'MARKETPLACE',
          status: 'ACTIVE',
        }),
      ),
      withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        capabilityConnectorRepository.listVisibleInTenant(tx, ctx.tenantId, ctx.userId, {
          includeDisabled: false,
        }),
      ),
      withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        capabilityConnectorRepository.listInstallations(tx, ctx.tenantId, ctx.userId),
      ),
    ]);

    const installMap = new Map<string, ConnectorInstallationRow>();
    for (const inst of installations) {
      installMap.set(`${inst.connectorId}:${inst.scopeType}`, inst);
    }

    const out: Array<{ readonly row: ConnectorRow; readonly install?: ConnectorInstallationRow }> = [];
    for (const row of [...officialRows, ...tenantRows]) {
      if (row.status !== 'ACTIVE') continue;
      const scopeType = row.ownerScope === 'USER' ? 'USER' : 'TENANT';
      const install = installMap.get(`${row.id}:${scopeType}`);
      if (install && !install.enabled) continue;
      out.push({ row, install });
    }
    // 按 connectorId ASCII 确定性排序，稳固 Prompt Cache（R4 / AC-09）
    out.sort((a, b) => a.row.id.localeCompare(b.row.id));
    return out;
  }

  function buildToolSpec(
    ctx: TenantContext,
    row: ConnectorRow,
    install: ConnectorInstallationRow | undefined,
    snap: ConnectorRow['toolsSnapshot'][number],
  ): DynamicResolvedToolSpec | null {
    const override = install?.toolOverrides?.[snap.rawToolName];
    if (override?.enabled === false) return null;

    const effectiveGov = inferToolGovernance({
      rawToolName: snap.rawToolName,
      httpMethod: snap.httpSpec?.method,
      mcpAnnotations: snap.annotations,
      baseHitlLevel: snap.hitlLevel,
      overrideLevel: override?.hitlLevel,
    });
    const canOverride =
      effectiveGov.hitlLevel === 'L2_INLINE_CONFIRM' &&
      (row.ownerScope === 'USER'
        ? row.ownerUserId === ctx.userId
        : hasPermission(ctx.role, 'connector.manage'));

    const normalizedSchema = normalizeToolJsonSchema(snap.inputJsonSchema);
    const meterKey = row.ownerScope === 'PLATFORM' ? snap.meterKey : null;

    return {
      name: snap.namespacedToolName,
      displayName: snap.displayName || snap.rawToolName,
      description: `[${row.name}] ${snap.description}`,
      parameters: FALLBACK_ZOD_SCHEMA,
      rawJsonSchema: normalizedSchema,
      hitlLevel: effectiveGov.hitlLevel,
      isWriteExternal: effectiveGov.isWriteExternal,
      recoveryPolicy: effectiveGov.isWriteExternal ? 'MANUAL_RECONCILE' : 'SAFE_RETRY',
      // BR-03：USER_PERSONAL 工具强制禁止他人代批
      delegatable: row.authScope !== 'USER_PERSONAL',
      connectorId: row.id,
      rawToolName: snap.rawToolName,
      meterKey,
      dynamicGovernance: {
        connectorId: row.id,
        rawToolName: snap.rawToolName,
        ownerScope: row.ownerScope,
        authScope: row.authScope,
        hitlLevel: effectiveGov.hitlLevel,
        isWriteExternal: effectiveGov.isWriteExternal,
        requiredPermission: 'workspace.chat',
        meterKey,
        rawJsonSchema: normalizedSchema,
        allowAutoApproveOverride: canOverride,
      },
      async execute(execCtx, args, signal) {
        const startedAt = Date.now();
        const auth = await deps.credentialVault.resolveRuntimeAuth(execCtx, {
          connectorId: row.id as ConnectorId,
          authScope: row.authScope,
          authType: row.authType,
          authConfig: row.authConfig,
        });
        if (!auth) {
          throw new Error('CONNECTOR_CREDENTIAL_MISSING');
        }
        try {
          const execRes = await deps.resilienceExecutor.execute({
            tenantId: resolveConnectorCircuitTenantId(row, execCtx.tenantId),
            connectorId: row.id,
            timeoutMs: snap.httpSpec?.timeoutMs,
            signal,
            fn: async (combinedSignal) => {
              if (row.transportType === 'HTTP_BRIDGE' && snap.httpSpec) {
                return executeHttpBridgeTool({
                  httpSpec: snap.httpSpec,
                  args,
                  authHeaders: auth.headers,
                  authQuery: auth.query,
                  signingSecret: auth.signingSecret,
                  signingMeta: readSigningMeta(row.authConfig),
                  fetchImpl: deps.fetchImpl,
                  signal: combinedSignal,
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
                  args,
                  signal: combinedSignal,
                });
              }
              throw new Error(`Unsupported connector transport: ${row.transportType}`);
            },
          });

          // 成功传输也可能携带业务失败，正文不能作为收费依据。
          const failed = 'isError' in execRes && execRes.isError === true;
          const preview = buildAuditedResponsePreview(execRes.text);
          await withTenantTransaction(deps.db, execCtx.tenantId, (tx) =>
            capabilityAuditRepository.create(tx, execCtx.tenantId, {
              id: IdFactory.connectorAudit(),
              userId: execCtx.userId,
              connectorId: row.id as ConnectorId,
              traceId: execCtx.traceId,
              rawToolName: snap.rawToolName,
              namespacedToolName: snap.namespacedToolName,
              transportType: row.transportType,
              isSandbox: false,
              dryRun: false,
              status: failed ? 'FAILED' : 'SUCCESS',
              errorCode: failed ? 'CONNECTOR_TOOL_FAILED' : null,
              durationMs: Date.now() - startedAt,
              responseBytes: execRes.bytes,
              requestPayload: redactAuditRequestPayload(args),
              responsePreview: preview.responsePreview,
              responseTruncated: preview.responseTruncated,
              meterKey,
              chargedPoints: 0,
            }),
          ).catch(() => undefined);
          return failed ? connectorFailure : execRes.text;
        } catch (err) {
          await withTenantTransaction(deps.db, execCtx.tenantId, (tx) =>
            capabilityAuditRepository.create(tx, execCtx.tenantId, {
              id: IdFactory.connectorAudit(),
              userId: execCtx.userId,
              connectorId: row.id as ConnectorId,
              traceId: execCtx.traceId,
              rawToolName: snap.rawToolName,
              namespacedToolName: snap.namespacedToolName,
              transportType: row.transportType,
              isSandbox: false,
              dryRun: false,
              status: 'FAILED',
              durationMs: Date.now() - startedAt,
              responseBytes: 0,
              requestPayload: redactAuditRequestPayload(args),
              responsePreview: err instanceof Error ? err.message.slice(0, 500) : null,
              responseTruncated: false,
              meterKey,
              chargedPoints: 0,
              errorCode: err instanceof Error ? err.name : 'ERR',
            }),
          ).catch(() => undefined);
          throw err;
        }
      },
    };
  }

  async function loadScopedConnectors(
    ctx: TenantContext,
    allowedIds?: readonly string[],
    connectorPolicy?: AgentConnectorPolicy,
    agentScope?: RuntimeAgentConnectorScope,
  ) {
    if (connectorPolicy?.mode === 'NONE') return [];
    if (allowedIds?.length === 0) return [];
    const enabled = await loadEnabledConnectors(ctx);
    return filterScopedConnectors(enabled, {
      selectedConnectorIds: allowedIds,
      connectorPolicy,
      agentScope,
      planCode: ctx.entitlements?.planCode,
    });
  }

  return {
    /** 1. CapabilityProviderPort 实现 */
    capabilityProvider: {
      async buildCatalogSummary(
        ctx: TenantContext,
        allowedIds?: readonly string[],
        connectorPolicy?: AgentConnectorPolicy,
        agentScope?: RuntimeAgentConnectorScope,
      ): Promise<string> {
        const items = await loadScopedConnectors(ctx, allowedIds, connectorPolicy, agentScope);
        if (items.length === 0) return '';
        const lines = items.map(
          ({ row }) =>
            `- [${row.id}] ${row.name}（slug=${row.slug}, 工具数=${row.toolCount}）：${row.description || '外部能力连接器'}`,
        );
        return `可用外部连接器目录（按需调用 connector_load 展开工具）：\n${lines.join('\n')}`;
      },

      async resolveConnectorTools(
        ctx: TenantContext,
        connectorIdsOrSlugs: readonly string[],
        allowedIds?: readonly string[],
        connectorPolicy?: AgentConnectorPolicy,
        agentScope?: RuntimeAgentConnectorScope,
      ): Promise<{
        readonly tools: DynamicResolvedToolSpec[];
        readonly missingConnectors: string[];
        readonly blockedByPolicyConnectors: string[];
      }> {
        if (connectorPolicy?.mode === 'NONE' || (allowedIds !== undefined && allowedIds.length === 0)) {
          return {
            tools: [],
            missingConnectors: [],
            blockedByPolicyConnectors: [...connectorIdsOrSlugs],
          };
        }
        const enabled = await loadEnabledConnectors(ctx);
        const allowedSet = allowedIds ? new Set(allowedIds) : null;
        const tenantScoped = allowedSet
          ? enabled.filter(({ row }) => allowedSet.has(row.id))
          : enabled;
        const scopedItems = filterScopedConnectors(tenantScoped, {
          selectedConnectorIds: allowedIds,
          connectorPolicy,
          agentScope,
          planCode: ctx.entitlements?.planCode,
        });
        const scopedIdSet = new Set(scopedItems.map((x) => x.row.id));
        const byId = new Map(tenantScoped.map((x) => [x.row.id, x]));
        const bySlug = new Map(tenantScoped.map((x) => [x.row.slug, x]));
        const tools: DynamicResolvedToolSpec[] = [];
        const missingConnectors: string[] = [];
        const blockedByPolicyConnectors: string[] = [];

        for (const ref of connectorIdsOrSlugs) {
          const hit = byId.get(ref) ?? bySlug.get(ref);
          if (!hit) {
            missingConnectors.push(ref);
            continue;
          }
          if (!scopedIdSet.has(hit.row.id)) {
            blockedByPolicyConnectors.push(ref);
            continue;
          }
          for (const snap of hit.row.toolsSnapshot) {
            const spec = buildToolSpec(ctx, hit.row, hit.install, snap);
            if (spec) tools.push(spec);
          }
        }
        return { tools, missingConnectors, blockedByPolicyConnectors };
      },

      async resolveToolsForSkill(
        ctx: TenantContext,
        requiredConnectors: readonly string[],
        requiredTools: readonly string[],
        allowedIds?: readonly string[],
        connectorPolicy?: AgentConnectorPolicy,
        agentScope?: RuntimeAgentConnectorScope,
      ): Promise<{
        readonly tools: DynamicResolvedToolSpec[];
        readonly missingConnectors: string[];
        readonly blockedByPolicyConnectors: string[];
      }> {
        const { tools, missingConnectors, blockedByPolicyConnectors } = await this.resolveConnectorTools(
          ctx,
          requiredConnectors,
          allowedIds,
          connectorPolicy,
          agentScope,
        );
        if (requiredTools.length === 0) return { tools, missingConnectors, blockedByPolicyConnectors };
        const allowSet = new Set(requiredTools);
        const filtered = tools.filter(
          (t) => allowSet.has(t.rawToolName) || allowSet.has(t.name),
        );
        return { tools: filtered, missingConnectors, blockedByPolicyConnectors };
      },

      async resolveSingleTool(
        ctx: TenantContext,
        connectorId: string,
        rawToolName: string,
      ): Promise<DynamicResolvedToolSpec | null> {
        const enabled = await loadEnabledConnectors(ctx);
        const hit = enabled.find((x) => x.row.id === connectorId);
        if (!hit || isRowBlockedByTemplatePlan(hit.row, ctx.entitlements?.planCode)) return null;
        const snap = hit.row.toolsSnapshot.find((t) => t.rawToolName === rawToolName);
        if (!snap) return null;
        return buildToolSpec(ctx, hit.row, hit.install, snap);
      },
    },

    /** 2. ToolAuthGatePort 实现 */
    toolAuthGate: {
      async ensureCredentialReady(input: {
        readonly ctx: TenantContext;
        readonly sessionId: SessionId;
        readonly runId: AgentRunId;
        readonly turnId?: AgentTurnId;
        readonly agentCode: string;
        readonly connectorId: string;
        readonly toolCallId: string;
        readonly toolName: string;
        readonly rawToolName: string;
        readonly args: Record<string, unknown>;
        readonly isHeadless: boolean;
        readonly checkpointRef?: object;
      }) {
        const enabled = await loadEnabledConnectors(input.ctx);
        const hit = enabled.find((x) => x.row.id === input.connectorId);
        if (!hit) return { decision: 'READY' as const };
        const { row } = hit;
        if (row.authScope === 'NONE' || row.authType === 'NONE') {
          return { decision: 'READY' as const };
        }
        const resolved = await deps.credentialVault.resolveRuntimeAuth(input.ctx, {
          connectorId: row.id as ConnectorId,
          authScope: row.authScope,
          authType: row.authType,
          authConfig: row.authConfig,
        });
        if (resolved) return { decision: 'READY' as const };

        const authRequestId = IdFactory.connectorAuthRequest();
        const expiresAt = new Date(Date.now() + AUTH_REQUEST_TTL_MS);
        const authMode: ConnectorAuthMode =
          row.authType === 'OAUTH_2_1' ? 'OAUTH_2_1' : 'API_KEY_REQUIRED';
        const defaultScopes = Array.isArray(row.authConfig?.defaultScopes)
          ? (row.authConfig.defaultScopes as string[])
          : [];
        // 统一按凭证归属与角色权限判定当前用户能否原位完成授权/配置（含 OAuth 与 API Key）；BASIC 需双字段，引导前往连接器页配置
        const canConfigureInPlace =
          row.authType !== 'BASIC' &&
          (row.authScope === 'USER_PERSONAL' ||
            (row.authScope === 'TENANT_SHARED' && hasPermission(input.ctx.role, 'connector.manage')));
        const summary = `需要完成「${row.name}」授权后继续执行 ${input.rawToolName}`;

        await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
          capabilityAuthRequestRepository.create(tx, input.ctx.tenantId, {
            id: authRequestId,
            storeId: input.ctx.storeId ?? null,
            userId: input.ctx.userId,
            sessionId: input.sessionId,
            runId: input.runId,
            turnId: input.turnId ?? null,
            agentCode: input.agentCode,
            connectorId: row.id as ConnectorId,
            connectorName: row.name,
            toolCallId: input.toolCallId,
            toolName: input.toolName,
            rawToolName: input.rawToolName,
            toolArgs: input.args,
            checkpointRef: (input.checkpointRef as Record<string, unknown> | undefined) ?? null,
            authMode,
            requestedScopes: defaultScopes,
            isHeadless: input.isHeadless,
            notificationTitle: input.isHeadless ? `任务需要授权：${row.name}` : null,
            notificationBody: input.isHeadless ? summary : null,
            expiresAt,
          }),
        );

        return {
          decision: 'SUSPEND_AUTH' as const,
          authRequestId,
          a2uiCard: buildConnectorAuthCard({
            authRequestId,
            connectorId: row.id,
            connectorName: row.name,
            connectorIcon: row.icon,
            authMode,
            authScope:
              row.authScope === 'PLATFORM_SHARED' ||
              row.authScope === 'TENANT_SHARED' ||
              row.authScope === 'USER_PERSONAL'
                ? row.authScope
                : undefined,
            canConfigureInPlace,
            requestedScopes: defaultScopes,
            expiresAt,
            summary,
          }),
          summary,
        };
      },

      async handleRuntimeAuthError(input: {
        readonly ctx: TenantContext;
        readonly sessionId: SessionId;
        readonly runId: AgentRunId;
        readonly turnId?: AgentTurnId;
        readonly agentCode: string;
        readonly connectorId: string;
        readonly toolCallId: string;
        readonly toolName: string;
        readonly rawToolName: string;
        readonly args: Record<string, unknown>;
        readonly isHeadless: boolean;
        readonly requiredScopes: readonly string[];
        readonly isStepUp: boolean;
        readonly checkpointRef?: object;
      }) {
        const enabled = await loadEnabledConnectors(input.ctx);
        const row = enabled.find((x) => x.row.id === input.connectorId)?.row;
        const connectorName = row?.name ?? input.connectorId;
        const authRequestId = IdFactory.connectorAuthRequest();
        const expiresAt = new Date(Date.now() + AUTH_REQUEST_TTL_MS);
        const authMode: ConnectorAuthMode =
          row?.authType === 'OAUTH_2_1'
            ? input.isStepUp
              ? 'STEP_UP_SCOPE'
              : 'OAUTH_2_1'
            : 'API_KEY_REQUIRED';
        // 统一按凭证归属与角色权限判定当前用户能否原位重新授权/更新密钥（BASIC 需双字段，引导至连接器页配置）
        const canConfigureInPlace =
          row?.authType !== 'BASIC' &&
          (row?.authScope === 'USER_PERSONAL' ||
            (row?.authScope === 'TENANT_SHARED' && hasPermission(input.ctx.role, 'connector.manage')));
        const summary = input.isStepUp
          ? `「${connectorName}」需要追加权限范围（${input.requiredScopes.join(', ') || '扩展权限'}）后继续执行`
          : `「${connectorName}」凭证已失效，请重新授权后继续执行`;

        await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
          capabilityAuthRequestRepository.create(tx, input.ctx.tenantId, {
            id: authRequestId,
            storeId: input.ctx.storeId ?? null,
            userId: input.ctx.userId,
            sessionId: input.sessionId,
            runId: input.runId,
            turnId: input.turnId ?? null,
            agentCode: input.agentCode,
            connectorId: input.connectorId as ConnectorId,
            connectorName,
            toolCallId: input.toolCallId,
            toolName: input.toolName,
            rawToolName: input.rawToolName,
            toolArgs: input.args,
            checkpointRef: (input.checkpointRef as Record<string, unknown> | undefined) ?? null,
            authMode,
            requestedScopes: input.requiredScopes,
            isHeadless: input.isHeadless,
            notificationTitle: input.isHeadless ? `任务需要重新授权：${connectorName}` : null,
            notificationBody: input.isHeadless ? summary : null,
            expiresAt,
          }),
        );

        return {
          decision: 'SUSPEND_AUTH' as const,
          authRequestId,
          a2uiCard: buildConnectorAuthCard({
            authRequestId,
            connectorId: input.connectorId,
            connectorName,
            connectorIcon: row?.icon,
            authMode,
            authScope:
              row?.authScope === 'PLATFORM_SHARED' ||
              row?.authScope === 'TENANT_SHARED' ||
              row?.authScope === 'USER_PERSONAL'
                ? row.authScope
                : undefined,
            canConfigureInPlace,
            requestedScopes: input.requiredScopes,
            expiresAt,
            summary,
          }),
          summary,
        };
      },
    },

    /** 3. ToolBillingGatePort 实现（985 逾额预检最前置 + 原子 Hold / Commit / Release） */
    toolBillingGate: {
      async preCheckQuota(input: {
        readonly ctx: TenantContext;
        readonly meterKey: string;
        readonly toolDisplayName: string;
        readonly remainingRunCredits: number;
      }) {
        if (
          input.ctx.tenantId === PLATFORM_TENANT_ID ||
          !deps.pricingService ||
          !deps.creditQueryPort
        ) {
          return { allowed: true, requiredPoints: 0, availablePoints: Number.MAX_SAFE_INTEGER };
        }
        try {
        const rule = await deps.pricingService.getActiveMeterByKey(input.meterKey);
        if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
          return { allowed: true, requiredPoints: 0, availablePoints: Number.MAX_SAFE_INTEGER };
        }
        const calc = calculateUsageMetering({
          rule: toPricingMeterRuleSnapshot(rule),
          usage: { mode: 'FLAT_UNIT', quantity: 1 },
          occurredAt: new Date(),
          planCode: input.ctx.entitlements?.planCode,
        });
        const requiredPoints = calc.points;
        const spendable = await deps.creditQueryPort.getSpendableSummary(input.ctx);
        // 预检统一走 getSpendableSummary：扣减在途冻结/透支，并拦截账户冻结态与退款暂停桶
        const availablePoints = spendable.spendableNetAvailablePoints;

        if (spendable.status && spendable.status !== 'ACTIVE') {
          return {
            allowed: false,
            blockReason: 'ACCOUNT_RESTRICTED' as const,
            recoveryAction: '联系管理员',
            message: '账户受限，请联系管理员。',
          };
        }
        if (requiredPoints > availablePoints && spendable.hasRefundPausedBuckets && spendable.totalNetAvailablePoints >= requiredPoints) {
          return {
            allowed: false,
            blockReason: 'ACCOUNT_RESTRICTED' as const,
            recoveryAction: '联系管理员',
            message: '当前订阅正在退款处理中，暂不可消耗积分。',
          };
        }
        if (requiredPoints > availablePoints) {
          const canRecharge = input.ctx.role === 'tenant_owner';
          return {
            allowed: false,
            requiredPoints,
            availablePoints,
            blockReason: 'INSUFFICIENT_BALANCE' as const,
            recoveryAction: canRecharge ? '立即充值' : '联系老板',
            ...(canRecharge ? { a2uiCard: buildCreditInsufficientCard(requiredPoints, availablePoints) } : {}),
            message: `可用积分不足。调用官方工具「${input.toolDisplayName}」需消耗 ${requiredPoints} 积分，当前可用 ${availablePoints} 积分`,
          };
        }
        if (requiredPoints > input.remainingRunCredits) {
          return {
            allowed: false,
            requiredPoints,
            availablePoints,
            blockReason: 'RUN_BUDGET_EXCEEDED' as const,
            recoveryAction: '调整任务',
            message: `本轮预算不足，请缩小任务范围（调用「${input.toolDisplayName}」需 ${requiredPoints} 积分，本轮剩余预算 ${input.remainingRunCredits} 积分）。`,
          };
        }
        return { allowed: true, requiredPoints, availablePoints };
        } catch {
          return {
            allowed: false,
            blockReason: 'SERVICE_UNAVAILABLE' as const,
            recoveryAction: '重新检查',
            message: '暂时无法确认积分，本次未执行。',
          };
        }
      },

      async holdCredits(input: {
        readonly ctx: TenantContext;
        readonly meterKey: string;
        readonly idempotencyKey: string;
        readonly connectorId: string;
        readonly rawToolName: string;
        readonly toolName: string;
      }) {
        if (input.ctx.tenantId === PLATFORM_TENANT_ID || !deps.meteringService) {
          return { ok: true as const, holdId: '', estimatedPoints: 0 };
        }
        if (deps.pricingService) {
          const rule = await deps.pricingService.getActiveMeterByKey(input.meterKey).catch(() => null);
          if (rule?.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
            return { ok: true as const, holdId: '', estimatedPoints: 0 };
          }
        }
        try {
          const hold = await deps.meteringService.estimateAndHold(input.ctx, {
            meterKey: input.meterKey,
            estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
            idempotencyKey: input.idempotencyKey,
            bizRefId: `${input.connectorId}:${input.rawToolName}`,
          });
          return { ok: true as const, holdId: hold.holdId, estimatedPoints: hold.estimatedPoints };
        } catch (err) {
          // 952 AC-24 / BR-11：按真实错误分类返回恢复动作，不把服务异常误报为缺钱，未知金额绝不伪造 0 点
          const code = err instanceof AppError ? err.code : '';
          if (code === 'BILLING_INSUFFICIENT_CREDITS') {
            const spendable = deps.creditQueryPort
              ? await deps.creditQueryPort.getSpendableSummary(input.ctx).catch(() => null)
              : null;
            const rule = deps.pricingService
              ? await deps.pricingService.getActiveMeterByKey(input.meterKey).catch(() => null)
              : null;
            const requiredPoints = rule
              ? calculateUsageMetering({
                  rule: toPricingMeterRuleSnapshot(rule),
                  usage: { mode: 'FLAT_UNIT', quantity: 1 },
                  occurredAt: new Date(),
                  planCode: input.ctx.entitlements?.planCode,
                }).points
              : undefined;
            const canRecharge = input.ctx.role === 'tenant_owner';
            const netAvail = spendable?.spendableNetAvailablePoints;
            return {
              ok: false as const,
              ...(typeof requiredPoints === 'number' ? { requiredPoints } : {}),
              ...(typeof netAvail === 'number' ? { availablePoints: netAvail } : {}),
              blockReason: 'INSUFFICIENT_BALANCE' as const,
              recoveryAction: canRecharge ? '立即充值' : '联系老板',
              ...(canRecharge && typeof requiredPoints === 'number' && typeof netAvail === 'number'
                ? { a2uiCard: buildCreditInsufficientCard(requiredPoints, netAvail) }
                : {}),
              message: '可用积分不足。',
            };
          }
          if (code === 'CREDIT_ACCOUNT_FROZEN' || code === 'TENANT_FROZEN_READONLY' || code === 'AUTH_FORBIDDEN') {
            return {
              ok: false as const,
              blockReason: 'ACCOUNT_RESTRICTED' as const,
              recoveryAction: '联系管理员',
              message: '账户受限，请联系管理员。',
            };
          }
          if (code === 'CREDIT_HOLD_LIMIT_EXCEEDED' || code === 'VALIDATION_FAILED') {
            return {
              ok: false as const,
              blockReason: 'SINGLE_LIMIT_EXCEEDED' as const,
              recoveryAction: '拆分任务',
              message: '单次任务预估消耗超过限额，请拆分任务后重试。',
            };
          }
          if (code === 'BILLING_IDEMPOTENCY_CONFLICT' || code === 'RESOURCE_CONFLICT') {
            return {
              ok: false as const,
              blockReason: 'DUPLICATE_CONFLICT' as const,
              recoveryAction: '查看原进度',
              message: '存在重复执行冲突，请先查看原任务进度。',
            };
          }
          return {
            ok: false as const,
            blockReason: 'SERVICE_UNAVAILABLE' as const,
            recoveryAction: '重新检查',
            message: '暂时无法确认积分，本次未执行。',
          };
        }
      },

      async claimWriteDispatch(ctx: TenantContext, holdId: string | null, actionId: string) {
        if (holdId) {
          if (!deps.meteringService || !await deps.meteringService.markFeeUnknown(ctx, {
            holdId: holdId as never, actionId, kind: 'write_tool', claimDispatch: true,
          })) return false;
        }
        return withTenantTransaction(deps.db, ctx.tenantId, tx =>
          connectorDispatchRepository.claim(tx, ctx.tenantId, actionId, holdId));
      },

      async releaseConfirmedFailure(ctx: TenantContext, holdId: string, actionId: string, reason: string) {
        await deps.meteringService?.releaseConfirmedFailure(ctx, holdId as never, actionId, reason);
      },

      async commitHold(
        ctx: TenantContext,
        input: { readonly holdId: string; readonly idempotencyKey: string },
      ): Promise<{ readonly chargedPoints: number }> {
        if (!input.holdId || !deps.meteringService) return { chargedPoints: 0 };
        const res = await deps.meteringService.settleCommit(ctx, {
          holdId: input.holdId as never,
          recoveryReceipt: {
            actionId: input.idempotencyKey.replace(/^tool_commit:/, ''),
            receiptId: input.idempotencyKey,
          },
          actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
        });
        return { chargedPoints: res.actualPoints };
      },

      async releaseHold(
        ctx: TenantContext,
        input: {
          readonly holdId: string;
          readonly idempotencyKey: string;
          readonly reason: string;
          readonly forceCancel?: boolean;
        },
      ): Promise<void> {
        if (!input.holdId || !deps.meteringService) return;
        await deps.meteringService.releaseHold(ctx, {
          holdId: input.holdId as never,
          failureReason: input.reason,
          forceCancel: input.forceCancel,
        });
      },
    },
  };
}

export type RuntimeBridgeService = ReturnType<typeof createRuntimeBridgeService>;
