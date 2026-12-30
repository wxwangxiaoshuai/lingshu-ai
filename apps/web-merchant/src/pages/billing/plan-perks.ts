import type { PublicCatalogSkuDto } from '@lingshu/shared';

/**
 * 构建商家端套餐卡片展示的真实核心权益亮点（与 PLAN_CATALOG 代码真源对齐）：
 * - CONTACT_SALES（企业定制版）严格脱敏，不透出内部默认数值；
 * - LITE / PRO 同步展示算力配额与核心业务域能力差异，消除选购与升档弹窗口径漂移。
 */
export function buildPlanOfferPerks(sku: PublicCatalogSkuDto): readonly string[] {
  const isContactSales = sku.purchaseChannel === 'CONTACT_SALES' || sku.planCode === 'ENTERPRISE';
  if (isContactSales) {
    return [
      '全员 8 位专业数字员工 · 专属配额与阶梯折扣定制',
      '大规模连锁门店 GEO 收录与多店协同部署',
      '经营大盘跨门店对比排行 · 企微侧边栏跨店战报',
      '评论线索按 IP 属地自动分派对应门店',
      '对公签约与 1v1 专属顾问服务',
    ];
  }

  const p = sku.payload;
  const points = (p.monthlyGrantPoints ?? 0).toLocaleString();
  const storage = p.freeStorageGb ?? 0;
  const conc = p.cloudConcurrencyLimit ?? 1;
  const nodes = p.maxDesktopNodes ?? (sku.planCode === 'PRO' ? 15 : 3);
  const slots = p.maxSocialAccounts ?? (sku.planCode === 'PRO' ? 60 : 15);
  const bps = p.creditPackDiscountBps ?? 10_000;
  const discountLabel = bps < 10_000 ? `加油包 ${bps / 1000} 折` : '加油包标准价';

  if (sku.planCode === 'PRO') {
    return [
      `全员 8 位专业数字员工 · ${discountLabel}`,
      `每月 ${points} 积分（50% 结转）· ${storage} GB 空间 · ${conc} 路并发`,
      `${nodes} 台电脑助手 · ${slots} 社媒账号 · L3 系统桥接`,
      'GEO 10 店收录 · 多词矩阵、完整归因与周期巡检',
      '企微多店路由 · 无限侧边栏 AI · 自动唤醒/朋友圈/群发',
      '每日评论巡检 · 每月 150 次地图找客与商圈巡检',
    ];
  }

  return [
    `全员 8 位专业数字员工 · ${discountLabel}`,
    `每月 ${points} 积分（50% 结转）· ${storage} GB 空间 · ${conc} 路并发`,
    `${nodes} 台电脑助手 · ${slots} 社媒账号 · 追爆排期矩阵`,
    'GEO 1 家主力门店收录 · 每月 30 次地图找客',
    '接入真实企微（1 客服 · 5 活码 · 侧边栏 20 次/月）',
  ];
}
