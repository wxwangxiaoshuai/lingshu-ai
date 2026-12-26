import type { MapProviderPort } from '../ports.js';
import { createAmapProviderAdapter } from './amap.adapter.js';
import { createBaiduMapProviderAdapter } from './baidu-map.adapter.js';
import { createMapProviderRouter } from './map-provider-router.js';
import { createMockMapProviderAdapter } from './mock-map.adapter.js';
import { createPaygLbsProviderAdapter } from './payg-lbs.adapter.js';

type ProviderSwitchValue = 'AMAP' | 'BAIDU_MAP' | 'PAYG_LBS' | 'MOCK';

function buildSingleProvider(kind: ProviderSwitchValue, env: NodeJS.ProcessEnv): MapProviderPort {
  if (kind === 'MOCK') {
    if (env.NODE_ENV === 'production') {
      throw new Error('生产环境严禁启用 MAP_PROVIDER=MOCK，请配置真实图商（AMAP / BAIDU_MAP / PAYG_LBS）');
    }
    return createMockMapProviderAdapter();
  }
  if (kind === 'AMAP') {
    const apiKey = env.AMAP_WEB_API_KEY?.trim();
    if (!apiKey) throw new Error('启用 AMAP 图商时必须配置环境变量 AMAP_WEB_API_KEY');
    return createAmapProviderAdapter({ apiKey, baseUrl: env.AMAP_WEB_API_BASE_URL });
  }
  if (kind === 'BAIDU_MAP') {
    const ak = env.BAIDU_MAP_AK?.trim();
    if (!ak) throw new Error('启用 BAIDU_MAP 图商时必须配置环境变量 BAIDU_MAP_AK');
    return createBaiduMapProviderAdapter({ ak, baseUrl: env.BAIDU_MAP_BASE_URL });
  }
  const endpoint = env.PAYG_LBS_ENDPOINT?.trim();
  const appCode = env.PAYG_LBS_APPCODE?.trim();
  if (!endpoint || !appCode) {
    throw new Error('启用 PAYG_LBS 图商时必须配置环境变量 PAYG_LBS_ENDPOINT 与 PAYG_LBS_APPCODE');
  }
  return createPaygLbsProviderAdapter({ endpoint, appCode });
}

function parseProviderSwitch(raw: string | undefined, fallback: ProviderSwitchValue): ProviderSwitchValue {
  const upper = raw?.trim().toUpperCase();
  if (upper === 'AMAP' || upper === 'BAIDU_MAP' || upper === 'PAYG_LBS' || upper === 'MOCK') {
    return upper;
  }
  return fallback;
}

/** 根据环境变量构建三段式图商路由（生产缺密钥或配置 MOCK 立即 Fail-Fast） */
export function createMapProviderFromEnv(env: NodeJS.ProcessEnv = process.env): MapProviderPort {
  const defaultPrimary: ProviderSwitchValue = env.NODE_ENV === 'production' ? 'AMAP' : 'MOCK';
  const primaryKind = parseProviderSwitch(env.MAP_PROVIDER_PRIMARY, defaultPrimary);
  const primary = buildSingleProvider(primaryKind, env);

  const fallbackRaw = env.MAP_PROVIDER_FALLBACK?.trim();
  const fallback = fallbackRaw
    ? buildSingleProvider(parseProviderSwitch(fallbackRaw, primaryKind), env)
    : undefined;

  return createMapProviderRouter({ primary, fallback });
}
