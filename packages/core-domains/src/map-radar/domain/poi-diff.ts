import {
  MAP_OWN_POI_PLATFORM_LABELS,
  computeGeoDistanceMeters,
  type MapOwnPoiItem,
  type MapOwnPoiPlatform,
} from '@lingshu/shared';
import { normalizeLeadPhone } from '../../lead/domain/lead-identity.domain.js';
import type { NormalizedPoiRecord } from '../ports.js';

/**
 * 923 C 端自家门店 4 平台 POI 一致性比对与官方认领 3 步指引纯函数
 */

const PLATFORM_CLAIM_GUIDES: Readonly<
  Record<MapOwnPoiPlatform, { readonly steps: readonly string[]; readonly url: string }>
> = {
  AMAP: {
    steps: [
      '打开高德地图 App → 我的 → 我是商家 → 免费入驻/认领门店',
      '上传营业执照与门头照，核对定位坐标与营业时间',
      '提交审核（通常 1-3 个工作日生效，一键同步导航与电话）',
    ],
    url: 'https://lbs.amap.com/',
  },
  BAIDU_MAP: {
    steps: [
      '打开百度地图商户中心（或 App 内「我是商家」）搜索本店名称',
      '提交营业执照认领，修正地址、联系电话与营业时间',
      '审核通过后点亮官方认证标识，提升本地搜索曝光',
    ],
    url: 'https://bgc.baidu.com/',
  },
  DIANPING: {
    steps: [
      '下载并登录「美团开店宝」App → 认领或新增门店',
      '补齐门店头图、准确电话、营业时间与特色团购项目',
      '定期回复差评并维护门店星级，提升 3km 商圈转化率',
    ],
    url: 'https://e.dianping.com/',
  },
  DOUYIN_POI: {
    steps: [
      '登录「抖音来客」App 或网页端 → 门店认领并绑定企业认证',
      '核对门店定位地址与联系电话，确保短视频挂载 POI 准确',
      '上线到店团购套餐或预约组件，承接同城流量',
    ],
    url: 'https://life.douyin.com/',
  },
};

export interface OwnStoreFact {
  readonly storeName: string;
  readonly address: string;
  readonly phone?: string | null;
  readonly lat: number | null;
  readonly lng: number | null;
}

export interface OwnPoiDiffResult {
  readonly item: MapOwnPoiItem;
  readonly diffItems: Array<{ field: string; expected: string; observed: string }>;
}

/** 比对单个平台的官方/桌面端实测 POI 与商家档案事实 */
export function evaluateOwnPoiOnPlatform(input: {
  readonly platform: MapOwnPoiPlatform;
  readonly expected: OwnStoreFact;
  readonly observed: NormalizedPoiRecord | null;
}): OwnPoiDiffResult {
  const guide = PLATFORM_CLAIM_GUIDES[input.platform];
  const platformLabel = MAP_OWN_POI_PLATFORM_LABELS[input.platform];

  if (!input.observed) {
    const fixCopyPack = `门店名称：${input.expected.storeName}\n经营地址：${input.expected.address}${input.expected.phone ? `\n服务电话：${input.expected.phone}` : ''}`;
    return {
      item: {
        platform: input.platform,
        platformLabel,
        auditStatus: 'NOT_FOUND',
        diffSummary: `${platformLabel}未检索到本店官方收录，存在客流流失风险`,
        fixCopyPack,
        claimSteps: [...guide.steps],
        claimUrl: guide.url,
      },
      diffItems: [{ field: '门店收录', expected: input.expected.storeName, observed: '未收录' }],
    };
  }

  const diffItems: Array<{ field: string; expected: string; observed: string }> = [];
  if (input.expected.lat !== null && input.expected.lng !== null) {
    const offsetMeters = computeGeoDistanceMeters(
      { lat: input.expected.lat, lng: input.expected.lng },
      { lat: input.observed.lat, lng: input.observed.lng },
    );
    if (offsetMeters > 200) {
      diffItems.push({
        field: '定位坐标',
        expected: input.expected.address,
        observed: `${input.observed.address}（偏移约 ${offsetMeters}m）`,
      });
    }
  }

  const expectedPhone = normalizeLeadPhone(input.expected.phone);
  const observedPhone = normalizeLeadPhone(input.observed.publicPhone);
  if (expectedPhone && observedPhone && expectedPhone !== observedPhone) {
    diffItems.push({
      field: '服务电话',
      expected: expectedPhone,
      observed: observedPhone,
    });
  } else if (expectedPhone && !observedPhone) {
    diffItems.push({
      field: '服务电话',
      expected: expectedPhone,
      observed: '未填写公开电话',
    });
  }

  if (diffItems.length === 0) {
    return {
      item: {
        platform: input.platform,
        platformLabel,
        auditStatus: 'CONSISTENT',
      },
      diffItems: [],
    };
  }

  const diffSummary = diffItems.map((d) => `${d.field}不一致（${d.observed}）`).join('；');
  const fixCopyPack = `门店名称：${input.expected.storeName}\n标准地址：${input.expected.address}${expectedPhone ? `\n标准电话：${expectedPhone}` : ''}`;
  return {
    item: {
      platform: input.platform,
      platformLabel,
      auditStatus: 'MISMATCH',
      diffSummary,
      fixCopyPack,
      claimSteps: [...guide.steps],
      claimUrl: guide.url,
    },
    diffItems,
  };
}

/** 计算 4 平台 POI 一致性健康分（0-100） */
export function computePoiHealthScore(items: readonly MapOwnPoiItem[]): number {
  if (items.length === 0) return 0;
  let score = 0;
  const perPlatform = 100 / items.length;
  for (const item of items) {
    if (item.auditStatus === 'CONSISTENT') score += perPlatform;
    else if (item.auditStatus === 'MISMATCH') score += perPlatform * 0.5;
  }
  return Math.round(score);
}
