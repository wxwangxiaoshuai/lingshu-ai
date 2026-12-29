import {
  IdFactory,
  PLATFORM_TENANT_ID,
  SYSTEM_CREDIT_ACTOR_ID,
  type ConnectorToolSnapshot,
} from '@lingshu/shared';
import type { LingShuDb } from '../client.js';
import { withPlatformAdminTransaction } from '../client.js';
import { capabilityConnectorRepository } from '../repositories/capability-connector.repo.js';

/** 905 预置的平台内置付费连接器（SYSTEM_INTERNAL，默认 DISABLED，管理端配齐 API Key 后启用） */
export const DEFAULT_SYSTEM_INTERNAL_CONNECTORS: readonly {
  readonly slug: 'pkulaw_mcp' | 'qcc_mcp';
  readonly name: string;
  readonly description: string;
  readonly endpointUrl: string;
  readonly toolsSnapshot: readonly ConnectorToolSnapshot[];
}[] = [
  {
    slug: 'pkulaw_mcp',
    name: '北大法宝 MCP（平台内部底座）',
    description: '权威法律法规现行有效核验、裁判文书类案与市监行政处罚案例检索底座，仅限平台法务业务域内部调度。',
    endpointUrl: 'https://mcp.pkulaw.com/streamable',
    toolsSnapshot: [
      {
        rawToolName: 'search_laws',
        namespacedToolName: 'pkulaw_mcp__search_laws',
        displayName: '法规检索',
        description: '按关键词与效力状态检索中国现行有效法律法规',
        inputJsonSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } },
        isWriteExternal: false,
        hitlLevel: 'L1_AUTO',
        inferenceSource: 'PROTOCOL_ANNOTATION',
        meterKey: null,
      },
      {
        rawToolName: 'search_cases',
        namespacedToolName: 'pkulaw_mcp__search_cases',
        displayName: '类案检索',
        description: '按案由与省市检索代表性裁判文书',
        inputJsonSchema: { type: 'object', properties: { query: { type: 'string' }, city: { type: 'string' } } },
        isWriteExternal: false,
        hitlLevel: 'L1_AUTO',
        inferenceSource: 'PROTOCOL_ANNOTATION',
        meterKey: null,
      },
      {
        rawToolName: 'search_admin_penalties',
        namespacedToolName: 'pkulaw_mcp__search_admin_penalties',
        displayName: '行政处罚检索',
        description: '检索市场监管与广告法真实行政处罚案例',
        inputJsonSchema: { type: 'object', properties: { query: { type: 'string' } } },
        isWriteExternal: false,
        hitlLevel: 'L1_AUTO',
        inferenceSource: 'PROTOCOL_ANNOTATION',
        meterKey: null,
      },
    ],
  },
  {
    slug: 'qcc_mcp',
    name: '企查查 MCP（平台内部底座）',
    description: '签约合作方工商信息、失信老赖、限高被执行及加盟品牌商标 3 维核验底座，仅限平台法务业务域内部调度。',
    endpointUrl: 'https://mcp.qcc.com/streamable',
    toolsSnapshot: [
      {
        rawToolName: 'search_company',
        namespacedToolName: 'qcc_mcp__search_company',
        displayName: '企业精准与模糊检索',
        description: '按企业全称或简称检索工商主体与候选列表',
        inputJsonSchema: { type: 'object', properties: { keyword: { type: 'string' } } },
        isWriteExternal: false,
        hitlLevel: 'L1_AUTO',
        inferenceSource: 'PROTOCOL_ANNOTATION',
        meterKey: null,
      },
      {
        rawToolName: 'get_company_risk',
        namespacedToolName: 'qcc_mcp__get_company_risk',
        displayName: '企业工商司法风险画像',
        description: '获取工商存续、参保、失信、限高、经营异常与股权冻结摘要',
        inputJsonSchema: { type: 'object', properties: { companyName: { type: 'string' }, creditCode: { type: 'string' } } },
        isWriteExternal: false,
        hitlLevel: 'L1_AUTO',
        inferenceSource: 'PROTOCOL_ANNOTATION',
        meterKey: null,
      },
      {
        rawToolName: 'qcc-ipr',
        namespacedToolName: 'qcc_mcp__qcc_ipr',
        displayName: '商标 3 维核验（加盟按需）',
        description: '核验品牌商标法律状态、核定类别与权利人一致性',
        inputJsonSchema: { type: 'object', properties: { companyName: { type: 'string' }, brandName: { type: 'string' } } },
        isWriteExternal: false,
        hitlLevel: 'L1_AUTO',
        inferenceSource: 'PROTOCOL_ANNOTATION',
        meterKey: null,
      },
    ],
  },
];

/** 幂等初始化 905 平台内置付费连接器（不覆盖管理员已配置状态与密钥） */
export async function seedSystemInternalConnectors(db: LingShuDb): Promise<void> {
  await withPlatformAdminTransaction(db, async (tx) => {
    for (const item of DEFAULT_SYSTEM_INTERNAL_CONNECTORS) {
      const existing = await capabilityConnectorRepository.findSystemInternalBySlugPlatform(tx, item.slug);
      if (existing) continue;
      await capabilityConnectorRepository.create(tx, PLATFORM_TENANT_ID, {
        id: IdFactory.connector(),
        ownerScope: 'PLATFORM',
        visibility: 'SYSTEM_INTERNAL',
        slug: item.slug,
        name: item.name,
        description: item.description,
        category: 'data_bi',
        transportType: 'MCP_STREAMABLE_HTTP',
        endpointConfig: { url: item.endpointUrl },
        authScope: 'PLATFORM_SHARED',
        authType: 'API_KEY',
        authConfig: { headerName: 'Authorization', prefix: 'Bearer ' },
        status: 'DISABLED',
        toolsSnapshot: item.toolsSnapshot,
        toolsSyncedAt: new Date(),
        actorUserId: SYSTEM_CREDIT_ACTOR_ID,
      });
    }
  });
}
