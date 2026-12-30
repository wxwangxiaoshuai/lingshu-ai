import {
  AppError,
  findOfficialConnectorTemplate,
  type ConnectorAuthScope,
  type ConnectorAuthType,
  type ConnectorHttpToolSpec,
  type ConnectorOwnerScope,
  type ConnectorTemplateCode,
  type ConnectorToolSnapshot,
  type HttpSigningStrategy,
} from '@lingshu/shared';
import type { StoredCredentialSecret } from '../services/credential-vault.service.js';
import { assertSafeRemoteUrl } from './ssrf-policy.js';

const SAFE_IDENT_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export interface CompileTemplateInput {
  readonly templateCode: ConnectorTemplateCode;
  readonly ownerScope: Extract<ConnectorOwnerScope, 'TENANT' | 'USER'>;
  readonly fields: Readonly<Record<string, string>>;
  readonly secret?: string;
  readonly allowLocalhostDev: boolean;
}

export interface CompiledTemplateProbe {
  readonly kind: 'WEBHOOK_POST' | 'MCP_DISCOVERY' | 'HTTP_READONLY' | 'HTTP_DRY_RUN';
  readonly httpSpec?: ConnectorHttpToolSpec;
  readonly args?: Record<string, unknown>;
}

export interface CompiledTemplateBlueprint {
  readonly transportType: 'HTTP_BRIDGE' | 'MCP_STREAMABLE_HTTP';
  readonly endpointConfig: Record<string, unknown>;
  readonly authScope: ConnectorAuthScope;
  readonly authType: ConnectorAuthType;
  readonly authConfig: Record<string, unknown>;
  readonly credentialSecret?: StoredCredentialSecret;
  readonly signingMeta?: Readonly<Record<string, string>>;
  readonly httpTools: readonly Partial<ConnectorToolSnapshot>[];
  readonly testProbe: CompiledTemplateProbe;
}

function readRequiredField(
  fields: Readonly<Record<string, string>>,
  key: string,
  label: string,
): string {
  const val = fields[key]?.trim() ?? '';
  if (!val) {
    throw AppError.validation({ [key]: [`请填写${label}`] }, `请填写${label}`);
  }
  return val;
}

function readSafeIdentifier(
  fields: Readonly<Record<string, string>>,
  key: string,
  label: string,
): string {
  const val = readRequiredField(fields, key, label);
  if (!SAFE_IDENT_RE.test(val)) {
    throw AppError.validation(
      { [key]: [`${label}仅支持字母、数字、下划线与连字符`] },
      `${label}格式不合法`,
    );
  }
  return val;
}

function resolveAuthScopeForSecret(
  ownerScope: 'TENANT' | 'USER',
  hasSecret: boolean,
): ConnectorAuthScope {
  if (!hasSecret) return 'NONE';
  return ownerScope === 'USER' ? 'USER_PERSONAL' : 'TENANT_SHARED';
}

/**
 * 纯函数官方模板蓝图编译器：
 * 1. 校验必填字段、防模板注入与 SSRF URL 合法性；
 * 2. 编译出标准 HTTP_BRIDGE 或 MCP_STREAMABLE_HTTP 连接器定义与安全测试探针；
 * 3. 无密钥群机器人显式降级为 signingStrategy='NONE' 与 authScope='NONE'，避免运行期误抛 401。
 */
export function compileTemplateBlueprint(input: CompileTemplateInput): CompiledTemplateBlueprint {
  const tpl = findOfficialConnectorTemplate(input.templateCode);
  if (!tpl) {
    throw AppError.of({
      code: 'CONNECTOR_NOT_FOUND',
      httpStatus: 404,
      message: `未知官方连接器模板：${input.templateCode}`,
    });
  }

  const secret = (input.secret ?? input.fields.secret ?? '').trim();
  const hasSecret = secret.length > 0;

  switch (input.templateCode) {
    case 'webhook_group_card': {
      const webhookUrl = readRequiredField(input.fields, 'webhookUrl', '群机器人 Webhook 地址');
      assertSafeRemoteUrl(webhookUrl, input.allowLocalhostDev);
      const signingStrategy: HttpSigningStrategy = hasSecret ? 'HMAC_SHA256_BODY_TIMESTAMP' : 'NONE';
      const httpSpec: ConnectorHttpToolSpec = {
        method: 'POST',
        urlTemplate: webhookUrl,
        signingStrategy,
        bodyTemplate: {
          msg_type: 'interactive',
          card: {
            header: { title: { tag: 'plain_text', content: '{{title}}' } },
            elements: [{ tag: 'markdown', content: '{{content}}' }],
          },
        },
        timeoutMs: 8_000,
      };
      return {
        transportType: 'HTTP_BRIDGE',
        endpointConfig: { url: webhookUrl },
        authScope: resolveAuthScopeForSecret(input.ownerScope, hasSecret),
        authType: hasSecret ? 'API_KEY' : 'NONE',
        authConfig: hasSecret ? { apiKeyIn: 'signing' } : {},
        credentialSecret: hasSecret ? { apiKey: secret } : undefined,
        httpTools: [
          {
            rawToolName: 'send_group_card',
            displayName: '发送群卡片通知',
            description: '向指定办公群发送标题与 Markdown 正文卡片消息',
            inputJsonSchema: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '通知标题' },
                content: { type: 'string', description: 'Markdown 通知正文' },
              },
              required: ['title', 'content'],
            },
            httpSpec,
          },
        ],
        testProbe: {
          kind: 'WEBHOOK_POST',
          httpSpec,
          args: {
            title: '【畅营家】连接测试成功',
            content: '已成功连通畅营家数字员工通知通道，后续将按需为你推送重要提醒。',
          },
        },
      };
    }

    case 'webhook_group_markdown': {
      const webhookUrl = readRequiredField(input.fields, 'webhookUrl', '群机器人 Webhook 地址');
      assertSafeRemoteUrl(webhookUrl, input.allowLocalhostDev);
      const signingStrategy: HttpSigningStrategy = hasSecret ? 'HMAC_SHA256_QUERY_TIMESTAMP' : 'NONE';
      const httpSpec: ConnectorHttpToolSpec = {
        method: 'POST',
        urlTemplate: webhookUrl,
        signingStrategy,
        bodyTemplate: {
          msgtype: 'markdown',
          markdown: { title: '{{title}}', text: '### {{title}}\n\n{{content}}' },
        },
        timeoutMs: 8_000,
      };
      return {
        transportType: 'HTTP_BRIDGE',
        endpointConfig: { url: webhookUrl },
        authScope: resolveAuthScopeForSecret(input.ownerScope, hasSecret),
        authType: hasSecret ? 'API_KEY' : 'NONE',
        authConfig: hasSecret ? { apiKeyIn: 'signing' } : {},
        credentialSecret: hasSecret ? { apiKey: secret } : undefined,
        httpTools: [
          {
            rawToolName: 'send_group_markdown',
            displayName: '发送群 Markdown 通知',
            description: '向指定办公群发送 Markdown 格式通知消息',
            inputJsonSchema: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '通知标题' },
                content: { type: 'string', description: 'Markdown 通知正文' },
              },
              required: ['title', 'content'],
            },
            httpSpec,
          },
        ],
        testProbe: {
          kind: 'WEBHOOK_POST',
          httpSpec,
          args: {
            title: '【畅营家】连接测试成功',
            content: '已成功连通畅营家数字员工通知通道，后续将按需为你推送重要提醒。',
          },
        },
      };
    }

    case 'webhook_group_internal': {
      const webhookUrl = readRequiredField(input.fields, 'webhookUrl', '内部群机器人 Webhook 地址');
      assertSafeRemoteUrl(webhookUrl, input.allowLocalhostDev);
      const httpSpec: ConnectorHttpToolSpec = {
        method: 'POST',
        urlTemplate: webhookUrl,
        signingStrategy: 'NONE',
        bodyTemplate: {
          msgtype: 'markdown',
          markdown: { content: '### {{title}}\n{{content}}' },
        },
        timeoutMs: 8_000,
      };
      return {
        transportType: 'HTTP_BRIDGE',
        endpointConfig: { url: webhookUrl },
        authScope: 'NONE',
        authType: 'NONE',
        authConfig: {},
        httpTools: [
          {
            rawToolName: 'send_internal_group_message',
            displayName: '发送内部群通知',
            description: '向企业内部工作群发送 Markdown 通知消息',
            inputJsonSchema: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '通知标题' },
                content: { type: 'string', description: '通知正文' },
              },
              required: ['title', 'content'],
            },
            httpSpec,
          },
        ],
        testProbe: {
          kind: 'WEBHOOK_POST',
          httpSpec,
          args: {
            title: '【畅营家】连接测试成功',
            content: '已成功连通畅营家数字员工内部群通知通道。',
          },
        },
      };
    }

    case 'cloud_table_multi_base':
    case 'cloud_table_smart_sheet': {
      const mcpUrl = readRequiredField(input.fields, 'mcpUrl', '表格 MCP 连接地址');
      assertSafeRemoteUrl(mcpUrl, input.allowLocalhostDev);
      return {
        transportType: 'MCP_STREAMABLE_HTTP',
        endpointConfig: { url: mcpUrl },
        authScope: resolveAuthScopeForSecret(input.ownerScope, hasSecret),
        authType: hasSecret ? 'BEARER' : 'NONE',
        authConfig: {},
        credentialSecret: hasSecret ? { bearerToken: secret } : undefined,
        httpTools: [],
        testProbe: { kind: 'MCP_DISCOVERY' },
      };
    }

    case 'form_workflow_table': {
      const baseUrl = (input.fields.baseUrl?.trim() || 'https://api.jiandaoyun.com').replace(/\/+$/, '');
      assertSafeRemoteUrl(baseUrl, input.allowLocalhostDev);
      const appId = readSafeIdentifier(input.fields, 'appId', '应用 ID');
      const entryId = readSafeIdentifier(input.fields, 'entryId', '表单 ID');
      if (!hasSecret) {
        throw AppError.validation({ secret: ['请填写 API Key'] }, '请填写 API Key');
      }
      const listSpec: ConnectorHttpToolSpec = {
        method: 'POST',
        urlTemplate: `${baseUrl}/api/v5/app/entry/data/list`,
        bodyTemplate: { app_id: appId, entry_id: entryId, limit: '{{limit}}' },
        timeoutMs: 8_000,
      };
      const createSpec: ConnectorHttpToolSpec = {
        method: 'POST',
        urlTemplate: `${baseUrl}/api/v5/app/entry/data/create`,
        bodyTemplate: { app_id: appId, entry_id: entryId, data: '{{fields}}' },
        timeoutMs: 8_000,
      };
      return {
        transportType: 'HTTP_BRIDGE',
        endpointConfig: { url: baseUrl, appId, entryId },
        authScope: resolveAuthScopeForSecret(input.ownerScope, true),
        authType: 'BEARER',
        authConfig: {},
        credentialSecret: { bearerToken: secret },
        httpTools: [
          {
            rawToolName: 'list_form_records',
            displayName: '查询业务表单记录',
            description: '读取指定业务表单的最新记录列表（只读）',
            hitlLevel: 'L1_AUTO',
            inputJsonSchema: {
              type: 'object',
              properties: { limit: { type: 'number', description: '返回条数上限（1-50）' } },
              required: ['limit'],
            },
            httpSpec: listSpec,
          },
          {
            rawToolName: 'create_form_record',
            displayName: '新增业务表单记录',
            description: '向指定业务表单写入一条新线索或派单工单记录',
            inputJsonSchema: {
              type: 'object',
              properties: { fields: { type: 'object', description: '表单字段键值对象' } },
              required: ['fields'],
            },
            httpSpec: createSpec,
          },
        ],
        testProbe: {
          kind: 'HTTP_READONLY',
          httpSpec: listSpec,
          args: { limit: 1 },
        },
      };
    }

    case 'express_logistics_query': {
      const customer = readSafeIdentifier(input.fields, 'customer', '商户编号（Customer）');
      if (!hasSecret) {
        throw AppError.validation({ secret: ['请填写授权密钥（Key）'] }, '请填写授权密钥（Key）');
      }
      const queryUrl = 'https://poll.kuaidi100.com/poll/query.do';
      const querySpec: ConnectorHttpToolSpec = {
        method: 'POST',
        urlTemplate: queryUrl,
        contentType: 'application/x-www-form-urlencoded',
        signingStrategy: 'MD5_FORM_PARAM_KEY_CUSTOMER',
        timeoutMs: 8_000,
      };
      return {
        transportType: 'HTTP_BRIDGE',
        endpointConfig: { url: queryUrl, customer },
        authScope: resolveAuthScopeForSecret(input.ownerScope, true),
        authType: 'API_KEY',
        authConfig: { apiKeyIn: 'signing', signingMeta: { customer } },
        credentialSecret: { apiKey: secret },
        signingMeta: { customer },
        httpTools: [
          {
            rawToolName: 'query_express_track',
            displayName: '查询快递实时物流',
            description: '按快递公司编码与单号查询包裹实时物流轨迹（只读）',
            hitlLevel: 'L1_AUTO',
            inputJsonSchema: {
              type: 'object',
              properties: {
                com: { type: 'string', description: '快递公司编码（如 shunfeng、yuantong、zhongtong）' },
                num: { type: 'string', description: '快递运单号' },
                phone: { type: 'string', description: '收寄件人手机号后四位（顺丰等必填）' },
              },
              required: ['com', 'num'],
            },
            httpSpec: querySpec,
          },
        ],
        testProbe: {
          kind: 'HTTP_READONLY',
          httpSpec: querySpec,
          args: { com: 'shunfeng', num: 'SF0000000000000' },
        },
      };
    }

    case 'bridge_store_sales': {
      const endpointUrl = readRequiredField(input.fields, 'endpointUrl', '业绩查询接口地址');
      assertSafeRemoteUrl(endpointUrl, input.allowLocalhostDev);
      const spec: ConnectorHttpToolSpec = {
        method: 'GET',
        urlTemplate: endpointUrl,
        timeoutMs: 8_000,
      };
      return {
        transportType: 'HTTP_BRIDGE',
        endpointConfig: { url: endpointUrl },
        authScope: resolveAuthScopeForSecret(input.ownerScope, hasSecret),
        authType: hasSecret ? 'BEARER' : 'NONE',
        authConfig: {},
        credentialSecret: hasSecret ? { bearerToken: secret } : undefined,
        httpTools: [
          {
            rawToolName: 'get_store_sales',
            displayName: '查询门店业绩与热销品',
            description: '按门店与日期区间查询企业自建系统的营收与热销品排行（只读）',
            inputJsonSchema: {
              type: 'object',
              properties: {
                storeCode: { type: 'string', description: '门店编码' },
                startDate: { type: 'string', description: '开始日期（YYYY-MM-DD）' },
                endDate: { type: 'string', description: '结束日期（YYYY-MM-DD）' },
              },
              required: ['startDate', 'endDate'],
            },
            httpSpec: spec,
          },
        ],
        testProbe: {
          kind: 'HTTP_READONLY',
          httpSpec: spec,
          args: { startDate: '2026-01-01', endDate: '2026-01-01' },
        },
      };
    }

    case 'bridge_member_booking': {
      const memberUrl = readRequiredField(input.fields, 'memberBalanceUrl', '会员余额查询地址');
      assertSafeRemoteUrl(memberUrl, input.allowLocalhostDev);
      let bookingUrl = input.fields.bookingSlotsUrl?.trim() || '';
      if (bookingUrl) {
        assertSafeRemoteUrl(bookingUrl, input.allowLocalhostDev);
      } else {
        const base = new URL(memberUrl);
        base.pathname = base.pathname.replace(/\/[^/]*$/, '/booking-slots');
        bookingUrl = base.toString();
      }
      const memberSpec: ConnectorHttpToolSpec = {
        method: 'GET',
        urlTemplate: memberUrl,
        timeoutMs: 8_000,
      };
      const bookingSpec: ConnectorHttpToolSpec = {
        method: 'GET',
        urlTemplate: bookingUrl,
        timeoutMs: 8_000,
      };
      return {
        transportType: 'HTTP_BRIDGE',
        endpointConfig: { url: memberUrl, bookingSlotsUrl: bookingUrl },
        authScope: resolveAuthScopeForSecret(input.ownerScope, hasSecret),
        authType: hasSecret ? 'BEARER' : 'NONE',
        authConfig: {},
        credentialSecret: hasSecret ? { bearerToken: secret } : undefined,
        httpTools: [
          {
            rawToolName: 'get_member_balance',
            displayName: '查询会员储值与卡次余额',
            description: '按手机号或会员号查询客户储值余额与次卡剩余次数（只读）',
            inputJsonSchema: {
              type: 'object',
              properties: {
                phone: { type: 'string', description: '客户手机号' },
                memberId: { type: 'string', description: '会员编号' },
              },
            },
            httpSpec: memberSpec,
          },
          {
            rawToolName: 'get_booking_slots',
            displayName: '查询可约档期',
            description: '按日期与门店查询可预约服务档期（只读）',
            inputJsonSchema: {
              type: 'object',
              properties: {
                date: { type: 'string', description: '目标日期（YYYY-MM-DD）' },
                storeCode: { type: 'string', description: '门店编码' },
              },
              required: ['date'],
            },
            httpSpec: bookingSpec,
          },
        ],
        testProbe: {
          kind: 'HTTP_READONLY',
          httpSpec: memberSpec,
          args: { memberId: 'CYJ_PROBE' },
        },
      };
    }

    case 'bridge_lead_ticket': {
      const endpointUrl = readRequiredField(input.fields, 'endpointUrl', '工单写入接口地址');
      assertSafeRemoteUrl(endpointUrl, input.allowLocalhostDev);
      const writeSpec: ConnectorHttpToolSpec = {
        method: 'POST',
        urlTemplate: endpointUrl,
        bodyTemplate: {
          customerName: '{{customerName}}',
          phone: '{{phone}}',
          summary: '{{summary}}',
          source: 'cyjhub',
        },
        timeoutMs: 8_000,
      };
      const dryRunSpec: ConnectorHttpToolSpec = {
        method: 'POST',
        urlTemplate: endpointUrl,
        headers: { 'X-CYJ-Dry-Run': 'true' },
        bodyTemplate: { isTest: true, dryRun: true, source: 'cyjhub_probe' },
        timeoutMs: 8_000,
      };
      return {
        transportType: 'HTTP_BRIDGE',
        endpointConfig: { url: endpointUrl },
        authScope: resolveAuthScopeForSecret(input.ownerScope, hasSecret),
        authType: hasSecret ? 'BEARER' : 'NONE',
        authConfig: {},
        credentialSecret: hasSecret ? { bearerToken: secret } : undefined,
        httpTools: [
          {
            rawToolName: 'create_lead_ticket',
            displayName: '写入商机或业务工单',
            description: '向企业自建 CRM 或工单系统推送高意向商机或售后派单',
            inputJsonSchema: {
              type: 'object',
              properties: {
                customerName: { type: 'string', description: '客户称呼' },
                phone: { type: 'string', description: '联系方式' },
                summary: { type: 'string', description: '需求或工单摘要' },
              },
              required: ['customerName', 'summary'],
            },
            httpSpec: writeSpec,
          },
        ],
        testProbe: {
          kind: 'HTTP_DRY_RUN',
          httpSpec: dryRunSpec,
          args: {},
        },
      };
    }
  }
}
