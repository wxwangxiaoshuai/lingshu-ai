# 904 供评审的代码设计附录（for review check）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 需求真源：[PRD.md](../spec/PRD.md) | 状态：设计示意（尚未写入生产源码，未执行编译/测试）

本附录按模块展开 904 的核心 DDL、领域类型、签名算法、模板安全编译、运行期三态过滤与前端三态草稿关键逻辑，供技术评审直接校验正确性、权限边界与多租户隔离，不含外围样板代码。

---

## 1. 数据库迁移与三态绑定仓储

### 1.1 增量迁移 SQL（拟新增 `packages/db/migrations/0072_connector_templates_and_agent_binding.sql`）

> 审查要点：零物理外键 DDL；全字段中文 `COMMENT`；`bound_connector_ids` 必须可空且无默认 `'[]'` 以保留三态语义；索引均加部分条件控制写放大。

```sql
-- 0072_connector_templates_and_agent_binding.sql
-- Feature 904：官方连接器模板溯源列与数字员工外部工具三态绑定列（零物理外键，遵循 02-database-rls）

ALTER TABLE connectors
  ADD COLUMN IF NOT EXISTS template_code TEXT;

COMMENT ON COLUMN connectors.template_code IS
  '官方轻量连接器模板编码（基于官方模板实例化创建时非空，自定义与平台内置连接器为 NULL）';

CREATE INDEX IF NOT EXISTS idx_connectors_tenant_template
  ON connectors (tenant_id, template_code)
  WHERE deleted_at IS NULL AND template_code IS NOT NULL;

ALTER TABLE tenant_agent_bindings
  ADD COLUMN IF NOT EXISTS bound_connector_ids JSONB DEFAULT NULL;

COMMENT ON COLUMN tenant_agent_bindings.bound_connector_ids IS
  '商家为该专项数字员工装备的团队共享连接器 ID 三态数组：NULL=跟随岗位默认推荐，[]=明确禁止调用任何团队共享外部工具，非空数组=仅允许所选 TENANT 连接器（严禁写入 USER 私有连接器 ID）';

CREATE INDEX IF NOT EXISTS idx_tenant_agent_bindings_bound_connectors_gin
  ON tenant_agent_bindings USING GIN (bound_connector_ids jsonb_path_ops)
  WHERE bound_connector_ids IS NOT NULL;
```

### 1.2 三态绑定仓储方法（拟修改 `packages/db/src/repositories/tenant-agent-binding.repo.ts`）

> 审查要点：① 显式必填 `tenantId: TenantId` + `createTenantScope(tx, tenantId)`；② 写入 `boundConnectorIds` 不冲掉 `boundKbIds` / `assignedSkillCodes` / `pinnedSkillCodes`；③ 软删连接器清理时只动 `IS NOT NULL` 行，绝不把 `NULL` 变成 `[]`；④ 原位「去连接」追加逻辑在行锁下执行，防并发丢更新。

```ts
// 设计示意：packages/db/src/repositories/tenant-agent-binding.repo.ts（增量方法）

/** 写入或重置专项员工的团队共享连接器三态绑定（null=默认推荐, []=明确禁用, 非空=指定列表） */
async upsertBoundConnectorIds(
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    readonly agentCode: string;
    readonly boundConnectorIds: readonly string[] | null;
    readonly actorUserId: UserId;
  },
): Promise<TenantAgentBindingRow> {
  const scope = createTenantScope(tx, tenantId);
  const now = new Date();
  const normalized: string[] | null =
    input.boundConnectorIds === null ? null : Array.from(new Set(input.boundConnectorIds));

  const rows = await scope.tx
    .insert(tenantAgentBindings)
    .values({
      id: IdFactory.tenantAgentBinding(),
      tenantId,
      agentCode: input.agentCode,
      boundKbIds: [],
      boundConnectorIds: normalized,
      assignedSkillCodes: [],
      pinnedSkillCodes: [],
      updatedBy: input.actorUserId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [tenantAgentBindings.tenantId, tenantAgentBindings.agentCode],
      set: {
        boundConnectorIds: normalized,
        updatedBy: input.actorUserId,
        updatedAt: now,
      },
    })
    .returning();
  return rows[0]!;
},

/**
 * 员工档案原位新建 TENANT 连接器后的原子装备（行锁防并发覆盖）：
 * - 原态为 NULL 且新连接器已被岗位默认策略命中：保持 NULL（自动生效，不破坏后续默认推荐）；
 * - 原态为 NULL 但新连接器不在默认策略内：以 [默认命中集合 + 新连接器] 固化显式绑定；
 * - 原态为 [] 或显式列表：追加新连接器并去重。
 */
async equipConnectorOnAgent(
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    readonly agentCode: string;
    readonly connectorId: string;
    readonly policyIncludesNew: boolean;
    readonly currentDefaultMatchedIds: readonly string[];
    readonly actorUserId: UserId;
  },
): Promise<TenantAgentBindingRow | null> {
  const scope = createTenantScope(tx, tenantId);
  const now = new Date();

  // 先确保绑定行存在，再 FOR UPDATE 串行化并发写入
  await scope.tx
    .insert(tenantAgentBindings)
    .values({
      id: IdFactory.tenantAgentBinding(),
      tenantId,
      agentCode: input.agentCode,
      boundKbIds: [],
      boundConnectorIds: null,
      assignedSkillCodes: [],
      pinnedSkillCodes: [],
      updatedBy: input.actorUserId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({
      target: [tenantAgentBindings.tenantId, tenantAgentBindings.agentCode],
    });

  const rows = await scope.tx
    .select()
    .from(tenantAgentBindings)
    .where(
      and(
        eq(tenantAgentBindings.tenantId, tenantId),
        eq(tenantAgentBindings.agentCode, input.agentCode),
      ),
    )
    .for('update');
  const row = rows[0];
  if (!row) return null;

  if (row.boundConnectorIds === null && input.policyIncludesNew) {
    return row;
  }
  const base = row.boundConnectorIds === null ? input.currentDefaultMatchedIds : row.boundConnectorIds;
  const next = Array.from(new Set([...base, input.connectorId]));
  const updated = await scope
    .update(
      tenantAgentBindings,
      { boundConnectorIds: next, updatedBy: input.actorUserId, updatedAt: now },
      eq(tenantAgentBindings.id, row.id),
    )
    .returning();
  return updated[0] ?? row;
},

/** 连接器软删除时原子剔除引用（严格跳过 bound_connector_ids IS NULL 行，保住三态语义） */
async removeConnectorIdReferences(
  tx: TenantTx,
  tenantId: TenantId,
  connectorId: string,
  actorUserId: UserId,
): Promise<number> {
  const scope = createTenantScope(tx, tenantId);
  const updated = await scope
    .update(
      tenantAgentBindings,
      {
        boundConnectorIds: sql<string[]>`COALESCE(
          (SELECT jsonb_agg(elem) FROM jsonb_array_elements_text(${tenantAgentBindings.boundConnectorIds}) AS elem WHERE elem <> ${connectorId}),
          '[]'::jsonb
        )`,
        updatedBy: actorUserId,
        updatedAt: new Date(),
      },
      sql`${tenantAgentBindings.boundConnectorIds} IS NOT NULL
          AND ${tenantAgentBindings.boundConnectorIds} @> ${JSON.stringify([connectorId])}::jsonb`,
    )
    .returning({ id: tenantAgentBindings.id });
  return updated.length;
},
```

---

## 2. 受控签名器与嵌套模板编译

### 2.1 受控签名策略枚举与纯函数签名器（拟新增 `packages/capability-hub/src/domain/http-signer.ts`）

> 审查要点：① 标识符与注释零外部品牌名；② 仅使用 Node 内置 `node:crypto`（零新依赖）；③ 密钥仅由调用方在执行瞬间传入，绝不写入 `ConnectorHttpToolSpec` 或日志；④ 可注入 `nowMs` 便于 100% 确定性单测。

```ts
// 设计示意：packages/shared/src/capability.ts（增量枚举与 ConnectorHttpToolSpec 扩展）
export const HTTP_SIGNING_STRATEGIES = [
  'NONE',
  'HMAC_SHA256_BODY_TIMESTAMP',
  'HMAC_SHA256_QUERY_TIMESTAMP',
  'MD5_FORM_PARAM_KEY_CUSTOMER',
] as const;
export const HttpSigningStrategySchema = z.enum(HTTP_SIGNING_STRATEGIES);
export type HttpSigningStrategy = z.infer<typeof HttpSigningStrategySchema>;

export interface ConnectorHttpToolSpec {
  readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly urlTemplate: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly bodyTemplate?: unknown;
  readonly contentType?: 'application/json' | 'application/x-www-form-urlencoded';
  readonly signingStrategy?: HttpSigningStrategy;
  readonly jsonPathFilter?: string;
  readonly timeoutMs?: number;
}
```

```ts
// 设计示意：packages/capability-hub/src/domain/http-signer.ts（零 I/O 纯函数）
import { createHash, createHmac } from 'node:crypto';
import { AppError, type HttpSigningStrategy } from '@lingshu/shared';

export interface SignableHttpRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

export interface HttpSigningInput {
  readonly strategy: HttpSigningStrategy;
  readonly request: SignableHttpRequest;
  readonly args: Record<string, unknown>;
  readonly signingSecret?: string;
  readonly signingMeta?: Readonly<Record<string, string>>;
  readonly nowMs?: number;
}

/** 对编译后的 HTTP 请求执行受控内置签名（零外部脚本执行，密钥不落地） */
export function applyHttpSigning(input: HttpSigningInput): SignableHttpRequest {
  if (input.strategy === 'NONE') return input.request;
  const secret = input.signingSecret?.trim();
  if (!secret) {
    throw AppError.of({
      code: 'CONNECTOR_AUTH_REQUIRED',
      httpStatus: 401,
      message: '缺少接口签名密钥，请检查连接器凭证配置',
    });
  }
  const nowMs = input.nowMs ?? Date.now();

  if (input.strategy === 'HMAC_SHA256_BODY_TIMESTAMP') {
    const timestamp = String(Math.floor(nowMs / 1000));
    const sign = createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64');
    const parsedBody = input.request.body ? (JSON.parse(input.request.body) as Record<string, unknown>) : {};
    return {
      url: input.request.url,
      headers: { ...input.request.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...parsedBody, timestamp, sign }),
    };
  }

  if (input.strategy === 'HMAC_SHA256_QUERY_TIMESTAMP') {
    const timestamp = String(nowMs);
    const sign = createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
    const urlObj = new URL(input.request.url);
    urlObj.searchParams.set('timestamp', timestamp);
    urlObj.searchParams.set('sign', sign);
    return {
      url: urlObj.toString(),
      headers: { ...input.request.headers },
      body: input.request.body,
    };
  }

  if (input.strategy === 'MD5_FORM_PARAM_KEY_CUSTOMER') {
    const customer = input.signingMeta?.customer?.trim();
    if (!customer) {
      throw AppError.validation({ customer: ['缺少物流接口商户编号（customer）配置'] });
    }
    const paramJson = JSON.stringify(input.args);
    const sign = createHash('md5')
      .update(`${paramJson}${secret}${customer}`, 'utf8')
      .digest('hex')
      .toUpperCase();
    const formBody = new URLSearchParams({ customer, sign, param: paramJson }).toString();
    return {
      url: input.request.url,
      headers: {
        ...input.request.headers,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody,
    };
  }

  return input.request;
}
```

### 2.2 嵌套 `bodyTemplate` 递归插值（拟修改 `packages/capability-hub/src/domain/http-compiler.ts`）

> 审查要点：含占位符的官方模板只输出插值结果（不把原始 `args` 顶层键污染进 Webhook 卡片 JSON）；不含占位符的存量 cURL 模板保持原有浅合并语义 100% 兼容。

```ts
// 设计示意：packages/capability-hub/src/domain/http-compiler.ts（增量纯函数）
const EXACT_PLACEHOLDER_RE = /^\{\{([a-zA-Z0-9_.-]+)\}\}$/;

function interpolateBodyValue(
  node: unknown,
  args: Record<string, unknown>,
  consumedKeys: Set<string>,
): { readonly value: unknown; readonly hadPlaceholder: boolean } {
  if (typeof node === 'string') {
    const exact = EXACT_PLACEHOLDER_RE.exec(node);
    if (exact) {
      const key = exact[1]!;
      consumedKeys.add(key);
      return { value: args[key] ?? null, hadPlaceholder: true };
    }
    let replaced = false;
    const interpolated = node.replace(PLACEHOLDER_RE, (_m, key: string) => {
      consumedKeys.add(key);
      replaced = true;
      const val = args[key];
      return val === undefined || val === null ? '' : String(val);
    });
    return { value: interpolated, hadPlaceholder: replaced };
  }
  if (Array.isArray(node)) {
    let any = false;
    const mapped = node.map((item) => {
      const res = interpolateBodyValue(item, args, consumedKeys);
      if (res.hadPlaceholder) any = true;
      return res.value;
    });
    return { value: mapped, hadPlaceholder: any };
  }
  if (node && typeof node === 'object') {
    let any = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const res = interpolateBodyValue(v, args, consumedKeys);
      if (res.hadPlaceholder) any = true;
      out[k] = res.value;
    }
    return { value: out, hadPlaceholder: any };
  }
  return { value: node, hadPlaceholder: false };
}

// 在 compileHttpRequest() 非 GET/HEAD 分支中：
// 1. 先执行 interpolateBodyValue(spec.bodyTemplate, args, consumedKeys)
// 2. 若 hadPlaceholder === true：直接使用 JSON.stringify(interpolated.value)
// 3. 若 hadPlaceholder === false：保持原逻辑合并 remaining（100% 兼容存量 cURL 连接器）
```

### 2.3 HTTP 桥接签名透传与无密钥群机器人编译（拟修改 `http-bridge.adapter.ts` + `template-compiler.ts`）

> 审查要点（回应 P1-2）：① 非敏签名元数据（如 `customer`）统一持久化于 `connectors.authConfig.signingMeta`；② `executeHttpBridgeTool` 在合并 `authHeaders`/`authQuery` 后统一调用 `applyHttpSigning`，`runtime-bridge.service.ts` 与 `connector.service.ts`（`sandboxExecute`）同步透传 `signingSecret` / `signingMeta`；③ 群机器人未填可选 `secret` 时编译为 `signingStrategy: 'NONE'` + `authScope: 'NONE'` + `authType: 'NONE'`，避免运行期误抛 401。

```ts
// 设计示意：packages/capability-hub/src/adapters/http-bridge.adapter.ts（增量参数与签名接入）
export interface HttpBridgeCallParams {
  readonly httpSpec: ConnectorHttpToolSpec;
  readonly args: Record<string, unknown>;
  readonly authHeaders?: Readonly<Record<string, string>>;
  readonly authQuery?: Readonly<Record<string, string>>;
  readonly signingSecret?: string;
  readonly signingMeta?: Readonly<Record<string, string>>;
  readonly fetchImpl: typeof fetch;
  readonly signal?: AbortSignal;
}

// 在 executeHttpBridgeTool() 中：
// 1. compiled = compileHttpRequest(params.httpSpec, params.args)
// 2. 合并 authQuery 到 urlObj，合并 authHeaders 到 headers
// 3. 若 params.httpSpec.signingStrategy && params.httpSpec.signingStrategy !== 'NONE'：
//    const signed = applyHttpSigning({
//      strategy: params.httpSpec.signingStrategy,
//      request: { url: urlObj.toString(), headers, body: compiled.body },
//      args: params.args,
//      signingSecret: params.signingSecret,
//      signingMeta: params.signingMeta,
//    });
//    使用 signed.url / signed.headers / signed.body 发起 params.fetchImpl(...)
//
// 调用方透传（runtime-bridge.service.ts 与 connector.service.ts sandboxExecute）：
//   const signingMeta = isRecord(row.authConfig?.signingMeta)
//     ? (row.authConfig.signingMeta as Record<string, string>)
//     : undefined;
//   executeHttpBridgeTool({ ..., signingSecret: auth.signingSecret, signingMeta });
//
// 模板编译器无密钥分支（template-compiler.ts 群机器人模板）：
//   const hasSecret = Boolean(input.secret?.trim());
//   const signingStrategy: HttpSigningStrategy = hasSecret ? templateSigningStrategy : 'NONE';
//   const authScope = hasSecret ? (input.ownerScope === 'USER' ? 'USER_PERSONAL' : 'TENANT_SHARED') : 'NONE';
//   const authType = hasSecret ? 'API_KEY' : 'NONE';
//   const authConfig = hasSecret ? { apiKeyIn: 'signing' } : {};
```

---

## 3. 官方模板目录与安全测试/实例化服务

### 3.1 官方模板只读目录与排序推荐契约（拟新增 `packages/shared/src/connector-templates.ts`）

> 审查要点：10 套模板代码标识全中立；排序纯函数按商家当前行业精确命中置顶（不含通配 `'ALL'`）；推荐函数排除已安装模板并截断至最多 3 条。

```ts
// 设计示意：packages/shared/src/connector-templates.ts
export const CONNECTOR_TEMPLATE_CODES = [
  'webhook_group_card',
  'webhook_group_markdown',
  'webhook_group_internal',
  'cloud_table_multi_base',
  'cloud_table_smart_sheet',
  'form_workflow_table',
  'express_logistics_query',
  'bridge_store_sales',
  'bridge_member_booking',
  'bridge_lead_ticket',
] as const;
export const ConnectorTemplateCodeSchema = z.enum(CONNECTOR_TEMPLATE_CODES);
export type ConnectorTemplateCode = z.infer<typeof ConnectorTemplateCodeSchema>;

export type ConnectorTemplateTier = 'L1' | 'L2' | 'L3';
export type ConnectorTemplateTestMode =
  | 'SAFE_WEBHOOK_PING'
  | 'READONLY_DISCOVERY'
  | 'READONLY_QUERY'
  | 'DRY_RUN_PREFLIGHT';

export interface ConnectorTemplateFieldSchema {
  readonly key: string;
  readonly label: string;
  readonly placeholder: string;
  readonly kind: 'url' | 'text' | 'secret';
  readonly required: boolean;
  readonly defaultValue?: string;
  readonly helperText?: string;
}

export interface OfficialConnectorTemplateSpec {
  readonly templateCode: ConnectorTemplateCode;
  readonly slugPrefix: string; // ≤ 12 字符，用于生成多实例唯一 slug（如 wh_card_xxxxxx）
  readonly tier: ConnectorTemplateTier;
  readonly tierLabel: string;
  readonly name: string;       // 面向商家的业务展示名（如「飞书群机器人」）
  readonly description: string;
  readonly icon: string;
  readonly category: ConnectorCapabilityCategory;
  readonly transportType: 'HTTP_BRIDGE' | 'MCP_STREAMABLE_HTTP';
  readonly minPlanCode: PlanCode;
  readonly targetIndustries: readonly (TenantIndustry | 'ALL')[];
  readonly recommendedAgentCodes: readonly string[];
  readonly testMode: ConnectorTemplateTestMode;
  readonly testModeDescription: string;
  readonly fields: readonly ConnectorTemplateFieldSchema[];
}

export function isIndustryMatchedForTemplate(
  tpl: Pick<OfficialConnectorTemplateSpec, 'targetIndustries'>,
  industry: TenantIndustry | null | undefined,
): boolean {
  if (!industry) return false;
  return tpl.targetIndustries.includes(industry);
}

export function isTemplateAllowedByPlan(
  tpl: Pick<OfficialConnectorTemplateSpec, 'minPlanCode'>,
  planCode: PlanCode,
): boolean {
  return PLAN_CODE_RANKS[planCode] >= PLAN_CODE_RANKS[tpl.minPlanCode];
}

export function pickRecommendedTemplatesForAgent(input: {
  readonly agentCode: string;
  readonly industry: TenantIndustry | null;
  readonly planCode: PlanCode;
  readonly installedTemplateCodes: ReadonlySet<string>;
  readonly limit?: number;
}): OfficialConnectorTemplateSpec[] {
  const max = input.limit ?? 3;
  return OFFICIAL_CONNECTOR_TEMPLATES.filter(
    (tpl) =>
      tpl.recommendedAgentCodes.includes(input.agentCode) &&
      !input.installedTemplateCodes.has(tpl.templateCode),
  )
    .sort((a, b) => {
      const aMatch = isIndustryMatchedForTemplate(a, input.industry) ? 0 : 1;
      const bMatch = isIndustryMatchedForTemplate(b, input.industry) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      // 可直接使用的模板排在需升级套餐的 L3 之前
      const aUp = isTemplateAllowedByPlan(a, input.planCode) ? 0 : 1;
      const bUp = isTemplateAllowedByPlan(b, input.planCode) ? 0 : 1;
      return aUp - bUp;
    })
    .slice(0, max);
}
```

### 3.2 安全连通性测试与多实例创建（拟新增 `packages/capability-hub/src/services/connector-template.service.ts`）

> 审查要点：① 事务外完成所有外部网络 I/O（MCP 工具发现 / Webhook 探测）；② 严禁测试时写库或记明文日志；③ 群机器人测试检查 HTTP 2xx **且** JSON 业务成功码；④ `bindAgentCode` 仅在 `ownerScope === 'TENANT'` + 有 `agent.config.manage` + 非 `orchestrator` 时写租户绑定，运营建 `USER` 时绝不改租户绑定。

```ts
// 设计示意：packages/capability-hub/src/services/connector-template.service.ts（核心编排）
const TEMPLATE_TEST_TIMEOUT_MS = 8_000;

async function assertTemplatePlanAllowed(
  ctx: TenantContext,
  tpl: OfficialConnectorTemplateSpec,
  resolvePlanCode: (tenantId: TenantId) => Promise<PlanCode>,
): Promise<PlanCode> {
  const planCode = ctx.entitlements?.planCode ?? (await resolvePlanCode(ctx.tenantId));
  if (!isTemplateAllowedByPlan(tpl, planCode)) {
    throw AppError.of({
      code: 'CONNECTOR_PLAN_UPGRADE_REQUIRED',
      httpStatus: 403,
      message: `「${tpl.name}」属于系统桥接范本，升级至专业版或企业版后即可使用`,
      meta: { requiredPlanCode: tpl.minPlanCode, currentPlanCode: planCode },
    });
  }
  return planCode;
}

/** 校验群机器人响应体业务成功码（避免 HTTP 200 + errcode!=0 假阳性） */
function evaluateWebhookResponse(rawText: string): { readonly ok: boolean; readonly detail?: string } {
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

async function instantiateTemplate(
  ctx: TenantContext,
  templateCode: ConnectorTemplateCode,
  input: InstantiateTemplateInput,
): Promise<InstantiateTemplateResult> {
  const tpl = getOfficialConnectorTemplateOrThrow(templateCode);
  await assertTemplatePlanAllowed(ctx, tpl, deps.resolvePlanCode);

  if (input.ownerScope === 'TENANT') {
    assertPermission(ctx, 'connector.manage', '仅老板或店长可创建团队共享连接器');
  } else {
    assertPermission(ctx, 'workspace.chat');
  }

  // 1. 前置校验 bindAgentCode 合法性（防止传入非法员工编码却先建出实例）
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

  // 2. 纯函数编译蓝图（内部执行全部字段与 SSRF URL 校验）
  const compiled = compileTemplateBlueprint({
    templateCode,
    ownerScope: input.ownerScope,
    fields: input.fields,
    secret: input.secret,
    allowLocalhostDev: deps.allowLocalhostDev,
  });

  // 3. 事务外校验软上限 & 执行外部 MCP 发现（严禁在 DB 事务内发 HTTP）
  const currentCount = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    capabilityConnectorRepository.countByScope(
      tx,
      ctx.tenantId,
      input.ownerScope,
      input.ownerScope === 'USER' ? ctx.userId : null,
    ),
  );
  const maxAllowed = input.ownerScope === 'TENANT' ? limits.tenantMaxConnectors : limits.userMaxConnectors;
  if (currentCount >= maxAllowed) {
    throw AppError.of({
      code: 'CONNECTOR_LIMIT_EXCEEDED',
      httpStatus: 400,
      message: `连接器数量已达上限（${maxAllowed}）`,
    });
  }

  const connectorId = IdFactory.connector();
  const slug = generateUniqueTemplateSlug(tpl.slugPrefix);
  let toolsSnapshot: ConnectorToolSnapshot[];
  if (compiled.transportType === 'MCP_STREAMABLE_HTTP') {
    const authHeaders = compiled.credentialSecret?.bearerToken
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
    }).catch(() => []); // 允许用户跳过测试先建实例，后续在详情弹窗点同步工具
  } else {
    toolsSnapshot = normalizeHttpBridgeTools(connectorId, slug, input.ownerScope, compiled.httpTools);
  }

  // 4. 事务内创建连接器记录
  const created = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    capabilityConnectorRepository.create(tx, ctx.tenantId, {
      id: connectorId,
      ownerScope: input.ownerScope,
      visibility: 'MARKETPLACE',
      ownerUserId: input.ownerScope === 'USER' ? ctx.userId : null,
      templateCode: tpl.templateCode,
      slug,
      name: input.name.trim(),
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

  // 5. 静态密钥/加签密钥走加密保险箱（独立分布式锁保护）；若写凭证失败则补偿软删新建实例，避免脏数据残留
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

  // 6. 若来自员工档案「去连接」：仅 TENANT + 有配置权限 + 非总管家时自动写入租户绑定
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
  return { connector: await deps.connectorService.getConnectorDetail(ctx, connectorId), autoEquipped, equipNotice };
}
```

---

## 4. 运行期三态过滤与 L3 降级保护

### 4.1 统一纯函数过滤器与全路径接入（拟修改 `packages/capability-hub/src/services/runtime-bridge.service.ts`）

> 审查要点（含 P0-1 & P1-3 修复）：① `loadEnabledConnectors` 查询平台级连接器必须显式传 `visibility: 'MARKETPLACE'`，彻底阻断 `SYSTEM_INTERNAL` 底座（`weather_intel`/`pkulaw_mcp`/`qcc_mcp`）泄漏到商家运行期；② `filterScopedConnectors` 严格落实 PRD FR-06 与 BR-04 全部 5 条优先级规则；③ `resolveConnectorTools`（及 `resolveToolsForSkill`）复用同一判定并将越界/未装备/L3 降级连接器归入 `blockedByPolicyConnectors`；④ `resolveSingleTool`（HITL/授权恢复路径）同步校验 L3 套餐降级。

```ts
// 设计示意：packages/capability-hub/src/services/runtime-bridge.service.ts

// 1. P0-1 隔离修复：loadEnabledConnectors 中仅加载 MARKETPLACE 平台官方连接器
const officialRows = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
  capabilityConnectorRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
    ownerScope: 'PLATFORM',
    visibility: 'MARKETPLACE', // 严禁泄漏 SYSTEM_INTERNAL（weather_intel/pkulaw_mcp/qcc_mcp）
    status: 'ACTIVE',
  }),
);

export interface RuntimeAgentConnectorScope {
  readonly isOrchestrator: boolean;
  /** 三态：null=跟随岗位默认推荐；[]=明确禁止所有 TENANT 连接器；非空=显式允许列表 */
  readonly boundConnectorIds: readonly string[] | null;
}

export function isRowBlockedByTemplatePlan(row: ConnectorRow, planCode?: PlanCode): boolean {
  if (!row.templateCode || !planCode) return false;
  const tpl = findOfficialConnectorTemplate(row.templateCode);
  return Boolean(tpl && !isTemplateAllowedByPlan(tpl, planCode));
}

export function filterScopedConnectors<T extends { readonly row: ConnectorRow }>(
  enabled: readonly T[],
  opts: {
    readonly selectedConnectorIds?: readonly string[];
    readonly connectorPolicy?: AgentConnectorPolicy;
    readonly agentScope?: RuntimeAgentConnectorScope;
    readonly planCode?: PlanCode;
  },
): T[] {
  // 1. 平台管理端显式禁止外部系统
  if (opts.connectorPolicy?.mode === 'NONE') return [];
  // 2. 工作台 929 单轮「全部屏蔽」拥有最高覆写优先级
  if (opts.selectedConnectorIds !== undefined && opts.selectedConnectorIds.length === 0) return [];

  const planCode = opts.planCode;
  const selectedSet = opts.selectedConnectorIds ? new Set(opts.selectedConnectorIds) : null;
  const boundSet =
    opts.agentScope && !opts.agentScope.isOrchestrator && opts.agentScope.boundConnectorIds !== null
      ? new Set(opts.agentScope.boundConnectorIds)
      : null;

  return enabled.filter(({ row }) => {
    // 3. L3 模板降级保护（BR-02）：套餐低于模板要求档位时运行期不暴露，数据保留只读
    if (isRowBlockedByTemplatePlan(row, planCode)) return false;

    // 4. 工作台 929 单轮显式点选交集（最高优先级）
    if (selectedSet && !selectedSet.has(row.id)) return false;

    // 5. 个人私有连接器（USER）：不受租户 boundConnectorIds 影响，仅受岗位上界保护
    if (row.ownerScope === 'USER') {
      return !opts.connectorPolicy || isConnectorAllowedByPolicy(row, opts.connectorPolicy);
    }

    // 6. 团队共享连接器（TENANT / PLATFORM）：
    //    - 总管家或未手工覆盖（boundSet === null）→ 走岗位默认策略
    //    - 专项员工显式绑定（boundSet !== null，含空集合）→ 严格按显式列表（空集合恒为 false，绝不回退默认）
    if (boundSet !== null) {
      return boundSet.has(row.id);
    }
    return !opts.connectorPolicy || isConnectorAllowedByPolicy(row, opts.connectorPolicy);
  });
}

// 2. P1-3 闭环：resolveConnectorTools 复用 filterScopedConnectors，拦截未装备/降级连接器
async function resolveConnectorTools(
  ctx: TenantContext,
  connectorIdsOrSlugs: readonly string[],
  allowedIds?: readonly string[],
  connectorPolicy?: AgentConnectorPolicy,
  agentScope?: RuntimeAgentConnectorScope,
) {
  if (connectorPolicy?.mode === 'NONE' || (allowedIds !== undefined && allowedIds.length === 0)) {
    return { tools: [], missingConnectors: [], blockedByPolicyConnectors: [...connectorIdsOrSlugs] };
  }
  const enabled = await loadEnabledConnectors(ctx);
  const allowedSet = allowedIds ? new Set(allowedIds) : null;
  const tenantScoped = allowedSet ? enabled.filter(({ row }) => allowedSet.has(row.id)) : enabled;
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
}

// 3. P1-3 闭环：resolveSingleTool（HITL/授权恢复路径）同步校验 L3 降级
async function resolveSingleTool(ctx: TenantContext, connectorId: string, rawToolName: string) {
  const enabled = await loadEnabledConnectors(ctx);
  const hit = enabled.find((x) => x.row.id === connectorId);
  if (!hit || isRowBlockedByTemplatePlan(hit.row, ctx.entitlements?.planCode)) return null;
  const snap = hit.row.toolsSnapshot.find((t) => t.rawToolName === rawToolName);
  return snap ? buildToolSpec(ctx, hit.row, hit.install, snap) : null;
}
```

### 4.2 运营视角 Webhook URL 全量脱敏与 L3 降级写操作拦截（拟修改 `packages/capability-hub/src/services/connector.service.ts`）

> 审查要点（回应 P1-4 & P1-6）：① `toConnectorDto` 统一增加 `redactTenantUrls` 选项，同时脱敏 `endpointConfig` URL 字段与 `toolsSnapshot[].httpSpec.urlTemplate`，在 `listVisibleConnectors` 与 `getConnectorDetail` 中全量开启；② `assertTemplatePlanAllowedForMutation` 接入 `sandboxExecute`、`updateConnector`（含重新启用/改配置）与 `setInstallation(enabled: true)`，放行只读查看、停用与删除。

```ts
// 设计示意：packages/capability-hub/src/services/connector.service.ts
const SENSITIVE_QUERY_KEYS = new Set(['access_token', 'key', 'token', 'secret', 'sign']);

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
      ? { ...t, httpSpec: { ...t.httpSpec, urlTemplate: redactSensitiveUrlForViewer(t.httpSpec.urlTemplate) } }
      : t,
  );
}

// toConnectorDto(..., opts?: { readonly redactTenantUrls?: boolean })：
//   listVisibleConnectors / getConnectorDetail 均传入：
//   redactTenantUrls: row.ownerScope === 'TENANT' && !hasPermission(ctx.role, 'connector.manage')
//   当 redactTenantUrls 为 true 时，同时对 endpointConfig 与 toolsSnapshot 脱敏。

/** P1-6：L3 模板套餐降级后拦截沙箱试跑、编辑与重新启用，放行只读/停用/删除 */
async function assertTemplatePlanAllowedForMutation(
  ctx: TenantContext,
  row: ConnectorRow,
  opts?: { readonly isAdminApi?: boolean; readonly resolvePlanCode?: (tenantId: TenantId) => Promise<PlanCode> },
): Promise<void> {
  if (opts?.isAdminApi || !row.templateCode) return;
  const tpl = findOfficialConnectorTemplate(row.templateCode);
  if (!tpl) return;
  const planCode =
    ctx.entitlements?.planCode ?? (opts?.resolvePlanCode ? await opts.resolvePlanCode(ctx.tenantId) : undefined);
  if (planCode && !isTemplateAllowedByPlan(tpl, planCode)) {
    throw AppError.of({
      code: 'CONNECTOR_PLAN_UPGRADE_REQUIRED',
      httpStatus: 403,
      message: `当前套餐暂不支持编辑、启用或试跑「${tpl.name}」，升级至专业版或企业版后恢复可用`,
    });
  }
}
// 接入点：
// - sandboxExecute：执行前调用 assertTemplatePlanAllowedForMutation(ctx, row)
// - updateConnector：仅当未将 status 改为 DISABLED（即修改配置或重新启用 ACTIVE）时调用
// - setInstallation：仅当 input.enabled === true 时调用（停用 enabled === false 放行）
```

---

## 5. 平台内置天气底座服务

### 5.1 天气服务核心骨架（拟新增 `packages/core-domains/src/agent-ops/weather-intel.service.ts`）

> 审查要点（含 P1-1 & P2-1 修订）：① 通过 `PlatformConnectorInvokerPort`（复用 `../legal/ports.js` 结构等价窄端口）依赖平台调用能力，由 `apps/*` 装配层注入具体 `PlatformConnectorInvoker`，避免 `@lingshu/core-domains` 与 `@lingshu/capability-hub` 循环依赖；② 严格三级城市优先级 `explicitCity > currentStore.city > tenantDefaultStore.city`；③ 一期收敛为高德天气单供应商实现，90 分钟（`5_400s`）平台缓存 + 3 秒硬超时 + 0 额外工具积分；④ 全异常静默降级返回 `null`，绝不阻断早报或主对话。

```ts
// 设计示意：packages/core-domains/src/agent-ops/weather-intel.service.ts
import type { PlatformConnectorInvokerPort } from '../legal/ports.js';

const WEATHER_CACHE_TTL_SECONDS = 5_400; // 1.5 小时（严格落于 PRD 1~2h 区间）
const WEATHER_TIMEOUT_MS = 3_000;        // 严格 ≤ 3s（NFR-02）

export interface WeatherIntelService {
  resolveTargetCity(
    ctx: TenantContext,
    opts?: { readonly explicitCity?: string; readonly storeId?: string | null },
  ): Promise<string | null>;

  getWeatherForContext(
    ctx: TenantContext,
    opts?: { readonly explicitCity?: string; readonly storeId?: string | null },
  ): Promise<WeatherForecastSnapshot | null>;
}

export function createWeatherIntelService(deps: {
  readonly db: LingShuDb;
  readonly platformInvoker: PlatformConnectorInvokerPort;
  readonly logger: Logger;
}): WeatherIntelService {
  async function resolveTargetCity(
    ctx: TenantContext,
    opts?: { readonly explicitCity?: string; readonly storeId?: string | null },
  ): Promise<string | null> {
    // 1. 用户提问显式指定城市
    const explicit = opts?.explicitCity?.trim();
    if (explicit) return explicit;

    // 2. 当前选中门店所在城市 > 3. 租户默认 ACTIVE 门店所在城市
    const targetStoreId = opts?.storeId ?? ctx.storeId ?? null;
    return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      if (targetStoreId) {
        const selected = await storeRepository.findById(tx, ctx.tenantId, targetStoreId as StoreId);
        if (selected?.city?.trim()) return selected.city.trim();
      }
      const stores = await storeRepository.listByTenant(tx, ctx.tenantId);
      const primary = stores.find((s) => s.status === 'ACTIVE' && s.city?.trim()) ?? stores.find((s) => s.city?.trim());
      return primary?.city?.trim() ?? null;
    }).catch(() => null);
  }

  return {
    resolveTargetCity,

    async getWeatherForContext(ctx, opts) {
      const city = await resolveTargetCity(ctx, opts);
      if (!city) return null;

      try {
        // 先查内置 370+ 城市静态映射表，未命中再调 resolve_city_adcode（24h 平台缓存）
        let cityCode = lookupStaticCityAdcode(city);
        if (!cityCode) {
          const districtRes = await deps.platformInvoker.invoke<Record<string, unknown>>({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            traceId: ctx.traceId,
            connectorSlug: 'weather_intel',
            toolName: 'resolve_city_adcode',
            args: { city },
            cacheTtlSeconds: 86_400,
            timeoutMs: WEATHER_TIMEOUT_MS,
          });
          if (!districtRes.ok) return null;
          cityCode = extractAdcodeFromDistrictResponse(districtRes.data) ?? city;
        }

        const res = await deps.platformInvoker.invoke<Record<string, unknown>>({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          traceId: ctx.traceId,
          connectorSlug: 'weather_intel',
          toolName: 'get_city_weather',
          args: { cityCode },
          cacheTtlSeconds: WEATHER_CACHE_TTL_SECONDS,
          timeoutMs: WEATHER_TIMEOUT_MS,
        });
        if (!res.ok) return null;
        return normalizeWeatherPayload(city, res.data, res.cacheHit);
      } catch (err) {
        deps.logger.warn(
          { err, traceId: ctx.traceId, tenantId: ctx.tenantId, city },
          '天气底座查询异常，已静默降级跳过',
        );
        return null;
      }
    },
  };
}
```

---

## 6. 员工档案 DTO 与 UI 三态交互骨架

### 6.1 「开箱即用本领」映射与 `AgentDossierDto`（拟修改 `packages/shared/src/agent-team.ts` + 新增 `native-ability-catalog.ts`）

> 审查要点：① 4 个平台基建包默认隐藏；② `acquisition` 仅因天气工具挂载的 `sys_overview(TOOL_ALLOWLIST: ['sys_weather_forecast'])` 不误展为「经营数据与异常体检」；③ 彻底移除 `connectorPolicySummary` 与 `allowedCategoryLabels`。

```ts
// 设计示意：packages/shared/src/native-ability-catalog.ts
const HIDDEN_INFRA_PACKS = new Set<SystemCapabilityPackCode>([
  'sys_nav',
  'sys_approval',
  'sys_store_team',
  'sys_agent_ops',
]);

export function projectNativeAbilitiesForAgent(input: {
  readonly isOrchestrator: boolean;
  readonly systemPackBindings?: readonly AgentSystemPackBinding[];
  readonly allowedTools?: readonly string[];
}): readonly DossierNativeAbilityDto[] {
  if (input.isOrchestrator) return ORCHESTRATOR_NATIVE_ABILITIES; // 6 项核心经营统筹摘要

  const out: DossierNativeAbilityDto[] = [];
  const seen = new Set<string>();
  for (const b of input.systemPackBindings ?? []) {
    if (HIDDEN_INFRA_PACKS.has(b.packCode)) continue;
    // 获客官仅通过 sys_overview 挂载天气工具时，不误展「经营数据与异常体检」
    if (
      b.packCode === 'sys_overview' &&
      b.access === 'TOOL_ALLOWLIST' &&
      b.allowedToolNames?.every((t) => t === 'sys_weather_forecast')
    ) {
      continue;
    }
    const meta = NATIVE_ABILITY_BY_PACK[b.packCode];
    if (meta && !seen.has(meta.code)) {
      seen.add(meta.code);
      out.push(meta);
    }
  }
  // 兜底：无 packBindings 的自定义员工按内置工具补齐基本本领
  if (out.length === 0) {
    if (input.allowedTools?.includes('kb_search')) out.push(NATIVE_ABILITY_BY_PACK.sys_kb);
    if (input.allowedTools?.includes('compliance_check')) out.push(NATIVE_ABILITY_BY_PACK.sys_compliance);
  }
  return out;
}
```

### 6.2 `AgentDossierModal` 三态草稿对比与切换逻辑（拟修改 `packages/ui/src/ai/agent-dossier-modal.tsx`）

> 审查要点：严格区分 `null`（默认推荐）与 `[]`（明确禁用）；从 `null` 首次取消某项勾选时先展开当前默认命中集合再剔除，确保“全部取消保存”持久化为 `[]` 而非误回退 `null`。

```ts
// 设计示意：packages/ui/src/ai/agent-dossier-modal.tsx（三态草稿工具函数）
function areTriStateBindingsEqual(
  a: readonly string[] | null,
  b: readonly string[] | null,
): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((id) => setA.has(id));
}

function toggleConnectorTriState(input: {
  readonly draft: readonly string[] | null;
  readonly defaultRecommendedIds: readonly string[];
  readonly connectorId: string;
  readonly checked: boolean;
}): string[] {
  const base = input.draft === null ? [...input.defaultRecommendedIds] : [...input.draft];
  if (input.checked) {
    return base.includes(input.connectorId) ? base : [...base, input.connectorId];
  }
  return base.filter((id) => id !== input.connectorId);
}
```
