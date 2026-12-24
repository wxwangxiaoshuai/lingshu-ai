import type { GeoAnchorPageItemDto as Page } from '@lingshu/shared';

export const GEO_ANCHOR_GROUPS: Record<string, Record<string, string>> = {
  basic: {
    storeName: '门店或品牌名称',
    mainBusiness: '主营业务',
    city: '服务城市',
    address: '详细地址',
    businessHours: '营业时间',
    headline: '封面标题',
    registration: '备案与资质',
  },
  proof: {
    serviceTitle: '项目名称',
    servicePrice: '价格',
    serviceDetail: '项目详情',
    team: '团队与资质',
    review: '口碑 / 服务案例',
    experience: '服务经验',
    served: '累计服务',
    delivery: '交付周期',
    satisfaction: '回访满意度',
  },
  contact: { contactPhone: '公开电话', benefit: '到店权益', giftCode: '咨询暗号' },
};

export const GEO_ANCHOR_LABELS: Record<string, string> = {
  ...GEO_ANCHOR_GROUPS.basic,
  ...GEO_ANCHOR_GROUPS.proof,
  ...GEO_ANCHOR_GROUPS.contact,
  coverUrl: '封面图片',
  wecomQrUrl: '企业微信二维码',
  wecomKfUrl: '微信客服获客链接',
  faq: '常见问题',
  leadFormEnabled: '在线预约',
  noteEnabled: '咨询需求',
};

export type GeoAnchorDraft = Record<string, unknown>;

export function initialAnchorDraft(p: Page): GeoAnchorDraft {
  const c = p.conversionConfigJson ?? {};
  return {
    leadFormEnabled: c.leadFormEnabled !== false,
    noteEnabled: true,
    wecomQrUrl: c.wecomQrUrl ?? c.wechatQrUrl ?? '',
    wecomKfUrl: (c as { wecomKfUrl?: string }).wecomKfUrl ?? '',
    wecomChannelEntryId: (c as { wecomChannelEntryId?: string }).wecomChannelEntryId ?? '',
    contactPhone: c.phone ?? '',
    ...(p.draftSnapshotJson ?? p.publishedSnapshotJson),
  };
}

export function anchorPayload(p: Page, d: GeoAnchorDraft, templateCode = p.templateCode) {
  return {
    storeId: p.storeId,
    tenantSlug: p.tenantSlug,
    storeSlug: p.storeSlug,
    templateCode,
    city: String(d.city ?? ''),
    draftSnapshot: d,
    expectedSnapshotVersion: p.snapshotVersion,
  };
}
