import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  AppError,
  assertPermission,
  findOfficialConnectorTemplate,
  hasPermission,
  IdFactory,
  isIndustryMatchedForTemplate,
  isTemplateAllowedByPlan,
  PLATFORM_TENANT_ID,
  RedisKeys,
  sortTemplatesForIndustry,
  TENANT_INDUSTRY_LABELS,
  type ConnectorId,
  type ConnectorOwnerScope,
  type ConnectorTemplateCatalogResponseDto,
  type ConnectorTemplateCode,
  type ConnectorTemplateInstantiateResultDto,
  type ConnectorTemplateTestResultDto,
  type ConnectorToolSnapshot,
  type Logger,
  type OfficialConnectorTemplateSpec,
  type PlanCode,
  type TenantContext,
  type TenantId,
  type TenantIndustry,
} from '@lingshu/shared';
import {
  agentPresetRepository,
  capabilityConnectorRepository,
  tenantAgentBindingRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type ConnectorRow,
  type LingShuDb,
} from '@lingshu/db';
import { executeHttpBridgeTool } from '../adapters/http-bridge.adapter.js';
import { discoverMcpTools } from '../adapters/mcp-client.adapter.js';
import { inferToolGovernance } from '../domain/inference.js';
import { normalizeToolJsonSchema } from '../domain/json-schema-normalizer.js';
import { buildNamespacedToolName } from '../domain/namespace.js';
import { assertSafeRemoteUrl } from '../domain/ssrf-policy.js';
import { compileTemplateBlueprint } from '../domain/template-compiler.js';
import type { ConnectorService, ConnectorServiceLimits } from './connector.service.js';
import type { CredentialVaultService } from './credential-vault.service.js';
import { isConnectorAllowedByPolicy } from './runtime-bridge.service.js';

const TEMPLATE_TEST_TIMEOUT_MS = 8_000;

export interface ConnectorTemplateServiceDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly credentialVault: CredentialVaultService;
  readonly connectorService: ConnectorService;
  readonly fetchImpl: typeof fetch;
  readonly allowLocalhostDev: boolean;
  readonly resolveTenantMeta: (
    tenantId: TenantId,
  ) => Promise<{ readonly industry: TenantIndustry | null; readonly planCode: PlanCode }>;
  readonly limits?: Partial<ConnectorServiceLimits>;
  readonly logger: Logger;
}

export interface TestTemplateConnectionInput {
  readonly fields: Readonly<Record<string, string>>;
  readonly secret?: string;
}

export interface InstantiateTemplateInput {
  readonly name: string;
  readonly ownerScope: Extract<ConnectorOwnerScope, 'TENANT' | 'USER'>;
  readonly fields: Readonly<Record<string, string>>;
  readonly secret?: string;
  readonly bindAgentCode?: string;
}

function getOfficialTemplateOrThrow(templateCode: string): OfficialConnectorTemplateSpec {
  const tpl = findOfficialConnectorTemplate(templateCode);
  if (!tpl) {
    throw AppError.of({
      code: 'CONNECTOR_NOT_FOUND',
      httpStatus: 404,
      message: `未找到官方连接器模板：${templateCode}`,
    });
  }
  return tpl;
}

function generateUniqueTemplateSlug(slugPrefix: string): string {
  const suffix = randomBytes(3).toString('hex');
  return `${slugPrefix}_${suffix}`.slice(0, 24);
}

/** 识别 PostgreSQL 唯一约束冲突错误（含 Drizzle 包装的 cause） */
function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { readonly code?: unknown; readonly cause?: { readonly code?: unknown } };
  return record.code === '23505' || record.cause?.code === '23505';
}

/** 校验群机器人响应体业务成功码（防止 HTTP 200 + 非 0 errcode 假阳性） */
export function evaluateWebhookResponse(rawText: string): {
  readonly ok: boolean;
  readonly detail?: string;
} {
  try {
    const json = JSON.parse(rawText) as Record<string, unknown>;
    if (typeof json.errcode === 'number' && json.errcode !== 0) {
      return { ok: false, detail: String(json.errmsg ?? `业务错误码 ${json.errcode}`) };
    }
    if (typeof json.code === 'number' && json.code !== 0) {
      return { ok: false, detail: String(json.msg ?? `业务错误码 ${json.code}`) };
    }
    if (typeof json.StatusCode === 'number' && json.StatusCode !== 0) {
      return { ok: false, detail: String(json.StatusMessage ?? `业务错误码 ${json.StatusCode}`) };
    }
    return { ok: true };
  } catch {
    return { ok: true };
  }
}

/** 校验物流查询只读探测响应（仅拦截鉴权/签名失败，哨兵单号无轨迹属于连通正常） */
function evaluateLogisticsProbeResponse(rawText: string): {
  readonly ok: boolean;
  readonly detail?: string;
} {
  try {
    const json = JSON.parse(rawText) as Record<string, unknown>;
    const returnCode = String(json.returnCode ?? '');
    if (returnCode === '400' || returnCode === '401' || returnCode === '403' || returnCode === '500') {
      return { ok: false, detail: String(json.message ?? `签名或商户编号校验失败（${returnCode}）`) };
    }
    if (json.result === false && /签名|验证|key|customer|授权/i.test(String(json.message ?? ''))) {
      return { ok: false, detail: String(json.message) };
    }
    return { ok: true };
  } catch {
    return { ok: true };
  }
}

function formatTemplateTestFailure(reason: string): string {
  const clean = reason.replace(/\s+/g, ' ').trim().slice(0, 160) || '目标服务无响应';
  return `连接测试未通过：${clean}。请检查地址或密钥后重试。`;
}

function normalizeHttpToolsFromBlueprint(
  connectorId: ConnectorId,
  slug: string,
  rawList: readonly Partial<ConnectorToolSnapshot>[],
  allowLocalhostDev: boolean,
): ConnectorToolSnapshot[] {
  return rawList.map((item, idx) => {
    const rawToolName = item.rawToolName?.trim() || `http_tool_${idx + 1}`;
    const urlTemplate = item.httpSpec?.urlTemplate?.trim() ?? '';
    assertSafeRemoteUrl(urlTemplate.replace(/\{\{[^}]+\}\}/g, 'placeholder'), allowLocalhostDev);
    const gov = inferToolGovernance({
      rawToolName,
      httpMethod: item.httpSpec?.method,
      httpPath: urlTemplate,
      baseHitlLevel: item.hitlLevel,
      overrideLevel:
        item.hitlLevel === 'L1_AUTO' || item.hitlLevel === 'L2_INLINE_CONFIRM'
          ? item.hitlLevel
          : undefined,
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
      meterKey: null,
      httpSpec: item.httpSpec,
    };
  });
}

/** 官方轻量连接器模板目录、安全连通性测试与多实例实例化服务 */
export function createConnectorTemplateService(deps: ConnectorTemplateServiceDeps) {
  const limits: ConnectorServiceLimits = {
    tenantMaxConnectors: deps.limits?.tenantMaxConnectors ?? 100,
    userMaxConnectors: deps.limits?.userMaxConnectors ?? 30,
    maxToolsPerConnector: deps.limits?.maxToolsPerConnector ?? 100,
  };

  async function invalidateCache(tenantId: TenantId): Promise<void> {
    await deps.redis.incr(RedisKeys.capabilityConnectorCache(tenantId)).catch(() => undefined);
  }

  async function resolvePlanAndIndustry(ctx: TenantContext) {
    const meta = await deps.resolveTenantMeta(ctx.tenantId);
    const planCode = ctx.entitlements?.planCode ?? meta.planCode;
    return { industry: meta.industry, planCode };
  }

  async function assertPlanAllowed(ctx: TenantContext, tpl: OfficialConnectorTemplateSpec): Promise<PlanCode> {
    const { planCode } = await resolvePlanAndIndustry(ctx);
    if (!isTemplateAllowedByPlan(tpl, planCode)) {
      throw AppError.of({
        code: 'CONNECTOR_PLAN_UPGRADE_REQUIRED',
        httpStatus: 403,
        message: `「${tpl.name}」属于系统桥接范本，升级至全能增长小队或企业定制版后即可使用`,
        meta: { requiredPlanCode: tpl.minPlanCode, currentPlanCode: planCode },
      });
    }
    return planCode;
  }

  async function equipCreatedTenantConnectorToAgent(
    ctx: TenantContext,
    agentCode: string,
    created: ConnectorRow,
  ): Promise<void> {
    const [presetVersion, existingTenantRows] = await Promise.all([
      withPlatformAdminTransaction(deps.db, async (ptx) => {
        const preset = await agentPresetRepository.findByCodePlatform(ptx, agentCode);
        if (!preset || !preset.publishedVersion) return null;
        return agentPresetRepository.findVersionPlatform(ptx, agentCode, preset.publishedVersion);
      }),
      withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        capabilityConnectorRepository.listByTenant(tx, ctx.tenantId, {
          ownerScope: 'TENANT',
          visibility: 'MARKETPLACE',
        }),
      ),
    ]);
    const policy = presetVersion?.connectorPolicy;
    const policyIncludesNew = !policy || isConnectorAllowedByPolicy(created, policy);
    const currentDefaultMatchedIds = existingTenantRows
      .filter((r) => r.id !== created.id && r.status === 'ACTIVE' && (!policy || isConnectorAllowedByPolicy(r, policy)))
      .map((r) => r.id);

    await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      tenantAgentBindingRepository.equipConnectorOnAgent(tx, ctx.tenantId, {
        agentCode,
        connectorId: created.id,
        policyIncludesNew,
        currentDefaultMatchedIds,
        actorUserId: ctx.userId,
      }),
    );
  }

  return {
    /** 列出按商家行业智能置顶排序的 10 套官方连接器模板 */
    async listTemplates(ctx: TenantContext): Promise<ConnectorTemplateCatalogResponseDto> {
      const [{ industry, planCode }, tenantRows] = await Promise.all([
        resolvePlanAndIndustry(ctx),
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          capabilityConnectorRepository.listVisibleInTenant(tx, ctx.tenantId, ctx.userId, {
            includeDisabled: true,
          }),
        ),
      ]);

      const countByTemplate = new Map<string, number>();
      for (const row of tenantRows) {
        if (row.templateCode) {
          countByTemplate.set(row.templateCode, (countByTemplate.get(row.templateCode) ?? 0) + 1);
        }
      }

      const sorted = sortTemplatesForIndustry(industry);
      return {
        tenantIndustry: industry,
        tenantIndustryLabel: industry ? TENANT_INDUSTRY_LABELS[industry] : null,
        planCode,
        items: sorted.map((tpl) => ({
          ...tpl,
          isIndustryRecommended: isIndustryMatchedForTemplate(tpl, industry),
          requiresUpgrade: !isTemplateAllowedByPlan(tpl, planCode),
          installedCount: countByTemplate.get(tpl.templateCode) ?? 0,
        })),
      };
    },

    /** 安全连通性测试（8s 硬超时、零 DB 写入、零生产脏数据） */
    async testTemplateConnection(
      ctx: TenantContext,
      templateCode: string,
      input: TestTemplateConnectionInput,
    ): Promise<ConnectorTemplateTestResultDto> {
      const startedAt = Date.now();
      const tpl = getOfficialTemplateOrThrow(templateCode);
      await assertPlanAllowed(ctx, tpl);

      const compiled = compileTemplateBlueprint({
        templateCode: tpl.templateCode,
        ownerScope: 'USER',
        fields: input.fields,
        secret: input.secret,
        allowLocalhostDev: deps.allowLocalhostDev,
      });

      const signal = AbortSignal.timeout(TEMPLATE_TEST_TIMEOUT_MS);
      try {
        if (compiled.testProbe.kind === 'MCP_DISCOVERY') {
          const authHeaders: Record<string, string> = compiled.credentialSecret?.bearerToken
            ? { Authorization: `Bearer ${compiled.credentialSecret.bearerToken}` }
            : {};
          const tools = await discoverMcpTools({
            transportType: 'MCP_STREAMABLE_HTTP',
            endpointUrl: String(compiled.endpointConfig.url),
            headers: authHeaders,
            fetchImpl: deps.fetchImpl,
            connectorId: 'conn_probe' as ConnectorId,
            connectorSlug: tpl.slugPrefix,
            maxTools: limits.maxToolsPerConnector,
            signal,
          });
          if (tools.length === 0) {
            return {
              ok: false,
              mode: tpl.testMode,
              durationMs: Date.now() - startedAt,
              message: formatTemplateTestFailure('MCP 服务连通但未发现任何可用工具'),
            };
          }
          return {
            ok: true,
            mode: tpl.testMode,
            durationMs: Date.now() - startedAt,
            message: `连接测试成功，已发现 ${tools.length} 个可用表格工具`,
            discoveredToolCount: tools.length,
          };
        }

        const httpSpec = compiled.testProbe.httpSpec;
        if (!httpSpec) {
          return {
            ok: false,
            mode: tpl.testMode,
            durationMs: Date.now() - startedAt,
            message: formatTemplateTestFailure('模板未配置测试探针'),
          };
        }
        const authHeaders: Record<string, string> = {};
        if (compiled.authType === 'BEARER' && compiled.credentialSecret?.bearerToken) {
          authHeaders.Authorization = `Bearer ${compiled.credentialSecret.bearerToken}`;
        }
        const res = await executeHttpBridgeTool({
          httpSpec,
          args: compiled.testProbe.args ?? {},
          authHeaders,
          signingSecret: compiled.credentialSecret?.apiKey,
          signingMeta: compiled.signingMeta,
          fetchImpl: deps.fetchImpl,
          signal,
        });

        if (compiled.testProbe.kind === 'WEBHOOK_POST') {
          const check = evaluateWebhookResponse(res.text);
          if (!check.ok) {
            return {
              ok: false,
              mode: tpl.testMode,
              durationMs: Date.now() - startedAt,
              message: formatTemplateTestFailure(check.detail ?? '群机器人返回业务失败'),
            };
          }
          return {
            ok: true,
            mode: tpl.testMode,
            durationMs: Date.now() - startedAt,
            message: '连接测试成功，测试消息已发送至目标群聊',
          };
        }

        if (tpl.templateCode === 'express_logistics_query') {
          const check = evaluateLogisticsProbeResponse(res.text);
          if (!check.ok) {
            return {
              ok: false,
              mode: tpl.testMode,
              durationMs: Date.now() - startedAt,
              message: formatTemplateTestFailure(check.detail ?? '签名校验失败'),
            };
          }
        }

        return {
          ok: true,
          mode: tpl.testMode,
          durationMs: Date.now() - startedAt,
          message:
            compiled.testProbe.kind === 'HTTP_DRY_RUN'
              ? '预检测试成功（已携带 X-CYJ-Dry-Run: true，未写入生产工单）'
              : '连接测试成功，接口可达且鉴权正常',
        };
      } catch (err) {
        if (err instanceof AppError && err.code === 'CONNECTOR_SSRF_BLOCKED') {
          throw err;
        }
        const rawMsg =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
            ? '请求超时（超过 8 秒），请确认地址公网可达'
            : err instanceof Error
              ? err.message
              : '外部服务请求失败';
        return {
          ok: false,
          mode: tpl.testMode,
          durationMs: Date.now() - startedAt,
          message: formatTemplateTestFailure(rawMsg),
        };
      }
    },

    /** 基于官方模板创建独立命名的租户/个人实例（支持多实例复用与员工档案原位装备） */
    async instantiateTemplate(
      ctx: TenantContext,
      templateCode: string,
      input: InstantiateTemplateInput,
    ): Promise<ConnectorTemplateInstantiateResultDto> {
      const tpl = getOfficialTemplateOrThrow(templateCode);
      await assertPlanAllowed(ctx, tpl);

      const trimmedName = input.name.trim();
      if (!trimmedName || trimmedName.length > 60) {
        throw AppError.validation({ name: ['请输入 1-60 字的实例名称'] }, '请输入有效的实例名称');
      }

      if (input.ownerScope === 'TENANT') {
        assertPermission(ctx, 'connector.manage', '仅老板或店长可创建团队共享连接器');
      } else {
        assertPermission(ctx, 'workspace.chat');
      }

      // 1. 前置校验 bindAgentCode 合法性，避免传入非法员工编码却先建出实例
      const shouldAutoEquipTenantAgent = Boolean(
        input.bindAgentCode &&
          input.ownerScope === 'TENANT' &&
          hasPermission(ctx.role, 'agent.config.manage') &&
          input.bindAgentCode !== 'orchestrator',
      );
      if (shouldAutoEquipTenantAgent && input.bindAgentCode) {
        const preset = await withPlatformAdminTransaction(deps.db, (ptx) =>
          agentPresetRepository.findByCodePlatform(ptx, input.bindAgentCode!),
        );
        if (!preset || preset.status !== 'ACTIVE' || preset.deletedAt) {
          throw AppError.of({
            code: 'AGENT_PRESET_NOT_FOUND',
            httpStatus: 404,
            message: `未找到目标数字员工「${input.bindAgentCode}」`,
          });
        }
      }

      // 2. 编译模板蓝图（全字段与 SSRF 校验）
      const compiled = compileTemplateBlueprint({
        templateCode: tpl.templateCode,
        ownerScope: input.ownerScope,
        fields: input.fields,
        secret: input.secret,
        allowLocalhostDev: deps.allowLocalhostDev,
      });

      // 3. 校验租户/个人连接器数量上限
      const currentCount = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        capabilityConnectorRepository.countByScope(
          tx,
          ctx.tenantId,
          input.ownerScope,
          input.ownerScope === 'USER' ? ctx.userId : null,
        ),
      );
      const maxAllowed =
        input.ownerScope === 'TENANT' ? limits.tenantMaxConnectors : limits.userMaxConnectors;
      if (currentCount >= maxAllowed) {
        throw AppError.of({
          code: 'CONNECTOR_LIMIT_EXCEEDED',
          httpStatus: 400,
          message: `连接器数量已达上限（${maxAllowed}）`,
        });
      }

      // 4. 事务外执行 MCP 发现（严禁持 DB 事务发外网请求）
      const connectorId = IdFactory.connector();
      let slug = generateUniqueTemplateSlug(tpl.slugPrefix);
      let toolsSnapshot: ConnectorToolSnapshot[];
      if (compiled.transportType === 'MCP_STREAMABLE_HTTP') {
        const authHeaders: Record<string, string> = compiled.credentialSecret?.bearerToken
          ? { Authorization: `Bearer ${compiled.credentialSecret.bearerToken}` }
          : {};
        toolsSnapshot = await discoverMcpTools({
          transportType: 'MCP_STREAMABLE_HTTP',
          endpointUrl: String(compiled.endpointConfig.url),
          headers: authHeaders,
          fetchImpl: deps.fetchImpl,
          connectorId,
          connectorSlug: slug,
          maxTools: limits.maxToolsPerConnector,
          signal: AbortSignal.timeout(TEMPLATE_TEST_TIMEOUT_MS),
        }).catch(() => []);
      } else {
        toolsSnapshot = normalizeHttpToolsFromBlueprint(
          connectorId,
          slug,
          compiled.httpTools,
          deps.allowLocalhostDev,
        );
      }

      // 5. 事务内写入 connectors（slug 冲突自动重试最多 3 次）
      let created: ConnectorRow | null = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          created = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            capabilityConnectorRepository.create(tx, ctx.tenantId, {
              id: connectorId,
              ownerScope: input.ownerScope,
              visibility: 'MARKETPLACE',
              ownerUserId: input.ownerScope === 'USER' ? ctx.userId : null,
              templateCode: tpl.templateCode,
              slug,
              name: trimmedName,
              description: tpl.description,
              icon: tpl.icon,
              category: tpl.category,
              transportType: compiled.transportType,
              endpointConfig: compiled.endpointConfig,
              authScope: compiled.authScope,
              authType: compiled.authType,
              authConfig: compiled.authConfig,
              status: 'ACTIVE',
              toolsSnapshot,
              toolsSyncedAt: toolsSnapshot.length > 0 ? new Date() : null,
              actorUserId: ctx.userId,
            }),
          );
          break;
        } catch (err) {
          if (attempt === 2 || !isPgUniqueViolation(err)) throw err;
          slug = generateUniqueTemplateSlug(tpl.slugPrefix);
          if (compiled.transportType === 'HTTP_BRIDGE') {
            toolsSnapshot = normalizeHttpToolsFromBlueprint(
              connectorId,
              slug,
              compiled.httpTools,
              deps.allowLocalhostDev,
            );
          } else {
            // MCP 模板 slug 冲突重试时同步刷新工具命名空间前缀
            toolsSnapshot = toolsSnapshot.map((tool) => ({
              ...tool,
              namespacedToolName: buildNamespacedToolName(connectorId, slug, tool.rawToolName),
            }));
          }
        }
      }
      if (!created) {
        throw AppError.internal('创建连接器实例失败');
      }

      // 6. 写入加密凭证；若失败则补偿软删新建实例，确保零孤儿残留
      if (compiled.credentialSecret && compiled.authScope !== 'NONE' && compiled.authType !== 'NONE') {
        try {
          await deps.credentialVault.upsertStaticCredential(ctx, {
            connectorId,
            authScope: compiled.authScope,
            authType: compiled.authType as 'API_KEY' | 'BEARER' | 'BASIC',
            secret: compiled.credentialSecret,
          });
        } catch (err) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            capabilityConnectorRepository.softDelete(tx, ctx.tenantId, connectorId, ctx.userId),
          ).catch(() => undefined);
          throw err;
        }
      }

      // 7. 来自员工档案「去连接」：仅 TENANT + 有配置权限 + 非总管家时自动写入租户绑定
      let autoEquipped = false;
      let equipNotice: string | undefined;
      if (input.bindAgentCode) {
        if (input.ownerScope === 'USER') {
          equipNotice = '已创建为个人私有工具，仅你在工作台与该员工对话时生效';
        } else if (shouldAutoEquipTenantAgent) {
          await equipCreatedTenantConnectorToAgent(ctx, input.bindAgentCode, created);
          autoEquipped = true;
        }
      }

      await invalidateCache(ctx.tenantId);
      const connector = await deps.connectorService.getConnectorDetail(ctx, connectorId);
      return {
        connector,
        autoEquipped,
        ...(autoEquipped && input.bindAgentCode ? { boundAgentCode: input.bindAgentCode } : {}),
        ...(equipNotice ? { equipNotice } : {}),
      };
    },
  };
}

export type ConnectorTemplateService = ReturnType<typeof createConnectorTemplateService>;
