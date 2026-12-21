import type { GeoComplianceState, GeoIndexState, PlanCode, SubscriptionStatus } from '@lingshu/shared';

export const GEO_DISCLOSURE='内容由 AI 辅助生成，仅供参考，具体体验因人而异。';
export function publicCheckFields(snapshot:Record<string,unknown>){
 const fields:Record<string,string>={};
 for(const [key,value] of Object.entries(snapshot)){
 if(typeof value==='string' && value.trim()&&!(['coverUrl','wecomQrUrl'].includes(key)&&value.startsWith('data:image/')))fields[key]=value;
 }
 if(Array.isArray(snapshot.faq))snapshot.faq.forEach((item,i)=>{fields['faq'+i]=JSON.stringify(item)});
 return {...fields,disclosure:GEO_DISCLOSURE};
}

export interface AnchorGateInput {
  readonly planCode: PlanCode;
  /** 复用 @lingshu/shared 7 态订阅枚举，严格实行白名单放行 */
  readonly subscriptionStatus: SubscriptionStatus;
  /** 直接由 subscriptions.gracePeriodEnd < now 计算，不冗余落库 */
  readonly expiryGraceExpired: boolean;
  readonly isWithinStoreIndexQuota: boolean;
  readonly complianceState: GeoComplianceState;
  readonly factsComplete: boolean;
  readonly approvedForPublish: boolean;
  readonly adminForceOffline: boolean;
}

export interface AnchorGateDecision {
  readonly indexState: GeoIndexState;
  readonly robotsMeta: 'index,follow' | 'noindex,nofollow';
  readonly includeInSitemapAndDirectory: boolean;
  /** false 时 SSR 与 llms.txt 均直接返回 410 Gone 安全占位，阻断违规正文 */
  readonly servePublicBody: boolean;
  readonly blockReason?: string;
}

function noindex(
  indexState: GeoIndexState,
  blockReason: string,
  servePublicBody: boolean,
): AnchorGateDecision {
  return {
    indexState,
    robotsMeta: 'noindex,nofollow',
    includeInSitemapAndDirectory: false,
    servePublicBody,
    blockReason,
  };
}

/**
 * 托管名片页防连坐三重门禁纯函数（严格白名单放行）：
 * 仅 ACTIVE / PENDING_DOWNGRADE / 未过期 GRACE_PERIOD 且非 TRIAL、合规 PASS、四要素齐全、
 * 已 L2 审批上线且未超门店收录上限时开放 index,follow；管理员紧急下线直接阻断正文（410 Gone）。
 */
export function evaluateAnchorIndexability(input: AnchorGateInput): AnchorGateDecision {
  if (input.adminForceOffline) {
    return noindex('BLOCKED_NOINDEX', 'ADMIN_FORCE_OFFLINE', false);
  }
  if (input.complianceState !== 'PASS') {
    return noindex('BLOCKED_NOINDEX', 'COMPLIANCE_NOT_PASSED', true);
  }
  if (input.planCode === 'TRIAL' || input.subscriptionStatus === 'TRIAL') {
    return noindex('PREVIEW_NOINDEX', 'TRIAL_PREVIEW_ONLY', true);
  }

  const subscriptionEligible =
    input.subscriptionStatus === 'ACTIVE' ||
    input.subscriptionStatus === 'PENDING_DOWNGRADE' ||
    (input.subscriptionStatus === 'GRACE_PERIOD' && !input.expiryGraceExpired);

  if (!subscriptionEligible || !input.isWithinStoreIndexQuota) {
    return noindex('DOWNGRADED_NOINDEX', 'PLAN_OR_STORE_QUOTA_EXCEEDED', true);
  }
  if (!input.factsComplete || !input.approvedForPublish) {
    return noindex('PREVIEW_NOINDEX', 'FACTS_OR_APPROVAL_PENDING', true);
  }
  return {
    indexState: 'INDEXABLE',
    robotsMeta: 'index,follow',
    includeInSitemapAndDirectory: true,
    servePublicBody: true,
  };
}

/** 公开名片页留资是否允许受理（停服、归档、未激活状态一律拦截） */
export function isPublicLeadAllowedSubscription(status: SubscriptionStatus | null | undefined): boolean {
  if (!status) return false;
  return (
    status === 'TRIAL' ||
    status === 'ACTIVE' ||
    status === 'PENDING_DOWNGRADE' ||
    status === 'GRACE_PERIOD'
  );
}

/** 校验名片页基础事实四要素是否齐全（商家/门店名、主营业务、城市/服务区、有效联系方式） */
export function checkAnchorFactsComplete(snapshot: Record<string, unknown> | null | undefined): boolean {
  if (!snapshot) return false;
  const str = (key: string) => (typeof snapshot[key] === 'string' ? snapshot[key].trim() : '');
  const hasName = str('brandName').length >= 2 || str('storeName').length >= 2;
  const hasBusiness = str('mainBusiness').length >= 2 || str('summary').length >= 4;
  const hasRegion = str('city').length >= 2 || str('serviceArea').length >= 2 || str('address').length >= 4;
  const hasContact =
    /^\+?[\d ()-]+$/.test(str('contactPhone'))&&str('contactPhone').replace(/\D/g,'').length>=6 ||
    /^https:\/\/[^\s]+$/i.test(str('wecomQrUrl')) ||
    (str('wecomQrUrl').length<=180000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(str('wecomQrUrl'))) ||
    snapshot.leadFormEnabled === true;
  return hasName && hasBusiness && hasRegion && hasContact;
}

/** HTML 实体转义（防公开 SSR 页面 XSS） */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** JSON-LD 防 XSS 序列化：转义 < > & 及行分隔符，阻断 </script> 逃逸 */
export function serializeSafeJsonLd(payload: Record<string, unknown>): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
