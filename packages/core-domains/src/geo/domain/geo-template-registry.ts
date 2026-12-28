import { directoryEmpty, directoryStyles } from './geo-directory-view.js';
import { publicImage, publicBody, publicTheme } from './geo-public-view.js';
import {
  TENANT_INDUSTRIES,
  TENANT_INDUSTRY_LABELS,
  TENANT_SUB_INDUSTRIES_BY_PARENT,
  TENANT_SUB_INDUSTRY_LABELS,
  isValidSubIndustry,
  normalizeLegacyGeoIndustryCode,
  type GeoTemplateCode,
  type TenantIndustry,
  type TenantSubIndustry,
} from '@lingshu/shared';
import { escapeHtml, serializeSafeJsonLd } from './geo-anchor-gate.js';
import { getGeoIndustryPlaybook } from './geo-industry-playbook.js';
import { buildPublicAnchorUrl } from './geo-slug.js';

export interface GeoIndustryTemplateSpec {
  readonly code: GeoTemplateCode;
  readonly schemaOrgType: 'LocalBusiness' | 'Organization';
  readonly displayName: string;
    readonly coverUrl?: unknown;
  readonly optionalSections: readonly string[];
}

/** 声明式行业模板注册表（首期内置 LOCAL_STORE / B2B_SERVICE / GENERAL 兜底） */
export const GeoIndustryTemplateRegistry: Readonly<Record<GeoTemplateCode, GeoIndustryTemplateSpec>> = {
  LOCAL_STORE: {
    code: 'LOCAL_STORE',
    schemaOrgType: 'LocalBusiness',
    displayName: '本地生活门店',
    optionalSections: ['address', 'businessHours', 'serviceCatalog', 'faq'],
  },
  B2B_SERVICE: {
    code: 'B2B_SERVICE',
    schemaOrgType: 'Organization',
    displayName: 'B2B 企业服务',
    optionalSections: ['serviceArea', 'caseStudies', 'qualifications', 'faq'],
  },
  GENERAL: {
    code: 'GENERAL',
    schemaOrgType: 'Organization',
    displayName: '通用标准名片',
    optionalSections: ['summary', 'serviceCatalog', 'faq'],
  },
};

function readStr(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === 'string' ? v.trim() : '';
}

function readFaqList(obj: Record<string, unknown>): Array<{ q: string; a: string }> {
  const raw = obj.faq;
  if (!Array.isArray(raw)) return [];
  const out: Array<{ q: string; a: string }> = [];
  for (const item of raw) {
    if (item && typeof item === 'object') {
      const q = readStr(item as Record<string, unknown>, 'q');
      const a = readStr(item as Record<string, unknown>, 'a');
      if (q && a) out.push({ q, a });
    }
  }
  return out.slice(0, 12);
}

const BASE_PUBLIC_STYLES = `<style>
  .skip-link{position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden}
  .skip-link:focus{position:static;width:auto;height:auto;display:inline-block;padding:8px 12px;margin-bottom:12px;background:#0f172a;color:#fff;border-radius:6px}
  a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid #0f172a;outline-offset:2px}
</style>`;

/** 渲染公开 SSR 名片页 HTML（零编造弹性区块 + LocalBusiness/FAQPage JSON-LD + JSON 留资脚本 + 转化组件） */
export function renderPublicAnchorHtml(input: {
  readonly anchorPageId: string;
  readonly publicBaseUrl: string;
  readonly tenantSlug: string;
  readonly storeSlug: string | null;
  readonly templateCode: GeoTemplateCode;
  readonly industryCode?: string | null;
  readonly subIndustryCode?: string | null;
  readonly robotsMeta: 'index,follow' | 'noindex,nofollow';
  readonly isTrialPreview?: boolean;
  readonly snapshot: Record<string, unknown>;
  readonly conversionConfig?: Record<string, unknown>;
  readonly leadApiUrl: string;
}): string {
  const template = GeoIndustryTemplateRegistry[input.templateCode] ?? GeoIndustryTemplateRegistry.GENERAL;
  const playbook = input.industryCode
    ? getGeoIndustryPlaybook(input.industryCode, input.subIndustryCode)
    : null;
  const schemaOrgType = playbook?.schemaOrgType ?? template.schemaOrgType;
  const snap = input.snapshot;
  const conv = input.conversionConfig ?? {};
  const title = readStr(snap, 'storeName') || readStr(snap, 'brandName') || '官方品牌事实名片';
  const mainBusiness = readStr(snap, 'mainBusiness') || readStr(snap, 'summary');
  const city = readStr(snap, 'city');
  const address = readStr(snap, 'address');
  const businessHours = readStr(snap, 'businessHours');
  const contactPhone = readStr(snap, 'contactPhone') || readStr(conv, 'phone');
  const qrUrl = readStr(snap, 'wecomQrUrl') || readStr(conv,'wecomQrUrl') || readStr(conv,'wechatQrUrl');
  const canonicalUrl = buildPublicAnchorUrl(input.publicBaseUrl, input.tenantSlug, input.storeSlug);
  const faq = readFaqList(snap);

  const entityJsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': schemaOrgType,
    name: title,
    url: canonicalUrl,
    ...(mainBusiness ? { description: mainBusiness } : {}),
    ...(contactPhone ? { telephone: contactPhone } : {}),
    ...(address || city ? { address: { '@type': 'PostalAddress', addressLocality: city, streetAddress: address } } : {}),
    ...(businessHours ? { openingHours: businessHours } : {}),
  };

  const faqJsonLdScript =
    faq.length > 0
      ? `\n  <script type="application/ld+json">${serializeSafeJsonLd({
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: faq.map((item) => ({
            '@type': 'Question',
            name: item.q,
            acceptedAnswer: { '@type': 'Answer', text: item.a },
          })),
        })}</script>`
      : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="${input.robotsMeta}" />
  <title>${escapeHtml(title)}${city ? ` - ${escapeHtml(city)}` : ''}</title>
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <script type="application/ld+json">${serializeSafeJsonLd(entityJsonLd)}</script>${faqJsonLdScript}
  ${BASE_PUBLIC_STYLES}${publicTheme}
</head>
${publicBody({
    ...input, title, city, address, businessHours, mainBusiness, contactPhone, qrUrl, faq,
    enterprise: input.templateCode === 'B2B_SERVICE', preview: input.robotsMeta !== 'index,follow',
  })}
</html>`;
}

/** 渲染纯文本结构化 llms.txt（零内部 ID、零私有切片） */
export function renderPublicLlmsTxt(input: {
  readonly publicBaseUrl: string;
  readonly tenantSlug: string;
  readonly storeSlug: string | null;
  readonly snapshot: Record<string, unknown>;
}): string {
  const snap = input.snapshot;
  const title = readStr(snap, 'storeName') || readStr(snap, 'brandName') || '官方品牌事实名片';
  const mainBusiness = readStr(snap, 'mainBusiness') || readStr(snap, 'summary');
  const city = readStr(snap, 'city');
  const address = readStr(snap, 'address');
  const businessHours = readStr(snap, 'businessHours');
  const contactPhone = readStr(snap, 'contactPhone');
  const url = buildPublicAnchorUrl(input.publicBaseUrl, input.tenantSlug, input.storeSlug);
  const faq = readFaqList(snap);

  const lines: string[] = [`# ${title}`, '', `> Canonical: ${url}`];
  if (mainBusiness) lines.push('', `## 主营业务与服务`, mainBusiness);
  const facts: string[] = [];
  if (city) facts.push(`- 所在城市: ${city}`);
  if (address) facts.push(`- 详细地址: ${address}`);
  if (businessHours) facts.push(`- 营业时间: ${businessHours}`);
  if (contactPhone) facts.push(`- 联系电话: ${contactPhone}`);
  if (facts.length > 0) lines.push('', '## 官方核验事实', ...facts);
  if (faq.length > 0) {
    lines.push('', '## 常见问题');
    for (const item of faq) {
      lines.push(`- Q: ${item.q}`, `  A: ${item.a}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** 渲染公开 /sitemap.xml（仅列 INDEXABLE 名片页） */
export function renderPublicSitemapXml(
  publicBaseUrl: string,
  pages: ReadonlyArray<{ readonly tenantSlug: string; readonly storeSlug: string | null; readonly updatedAt: Date }>,
): string {
  const items = pages
    .map((p) => {
      const loc = escapeHtml(buildPublicAnchorUrl(publicBaseUrl, p.tenantSlug, p.storeSlug));
      const lastmod = p.updatedAt.toISOString();
      return `  <url><loc>${loc}</loc><lastmod>${lastmod}</lastmod></url>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items}\n</urlset>\n`;
}

/** 渲染公开 /directory 城市/行业合规名录聚合页（零内部 ID、两级中文行业标签、完整语义地标） */
export function renderPublicDirectoryHtml(
  publicBaseUrl: string,
  pages: ReadonlyArray<{
    readonly tenantSlug: string;
    readonly storeSlug: string | null;
    readonly city: string | null;
    readonly industryCode: string | null;
    readonly subIndustryCode?: string | null;
    readonly displayName: string;
    readonly coverUrl?: unknown;
  }>,
  filter: { page?: number; city?: string; industryCode?: string; subIndustryCode?: string; more?: boolean } = {},
): string {
  const page = filter.page ?? 1;
  const city = escapeHtml(filter.city ?? '');
  const selectedIndustry = filter.industryCode && (TENANT_INDUSTRIES as readonly string[]).includes(filter.industryCode)
    ? (filter.industryCode as TenantIndustry)
    : undefined;
  const subOptions = selectedIndustry
    ? (TENANT_SUB_INDUSTRIES_BY_PARENT[selectedIndustry] as readonly TenantSubIndustry[])
    : [];
  const url = (n: number) =>
    escapeHtml(
      '/directory?' +
        new URLSearchParams({
          city: filter.city ?? '',
          industry: filter.industryCode ?? '',
          ...(filter.subIndustryCode ? { subIndustry: filter.subIndustryCode } : {}),
          page: String(n),
        }),
    );
  const listHtml =
    pages.length === 0
      ? directoryEmpty(Boolean(city || filter.industryCode || filter.subIndustryCode || page > 1))
      : `<ul class="catalog">${pages
          .map((p) => {
            const href = escapeHtml(buildPublicAnchorUrl(publicBaseUrl, p.tenantSlug, p.storeSlug));
            let industryLabel: string | null = null;
            if (p.industryCode) {
              const norm = normalizeLegacyGeoIndustryCode(p.industryCode);
              const mainLabel = TENANT_INDUSTRY_LABELS[norm.industry];
              const effectiveSub =
                p.subIndustryCode && isValidSubIndustry(norm.industry, p.subIndustryCode)
                  ? p.subIndustryCode
                  : norm.subIndustry;
              const subLabel = effectiveSub ? TENANT_SUB_INDUSTRY_LABELS[effectiveSub] : null;
              industryLabel = subLabel ? `${mainLabel} · ${subLabel}` : mainLabel;
            }
            const meta = [p.city, industryLabel].filter(Boolean).join(' · ');
            const cover = publicImage(p.coverUrl);
            return `<li><a href="${href}">${cover ? `<img alt="" loading="lazy" referrerpolicy="no-referrer" src="${cover}">` : ''}${escapeHtml(p.displayName)}</a>${meta ? ` <span>(${escapeHtml(meta)})</span>` : ''}</li>`;
          })
          .join('')}</ul>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="index,follow" />
  <title>商家名录 · 畅营家</title>
  ${directoryStyles}
</head>
<body>
  <a href="#main-content" class="skip-link">跳到正文</a>
  <main id="main-content"><header><div class="tag">畅营家 · 商家名录</div><h1>发现身边的好店</h1></header><form action="/directory">
    <label><span>城市</span><input placeholder="输入城市名称" name="city" value="${city}" maxlength="32" autocomplete="address-level2"></label>
    <select name="industry" aria-label="行业"><option value="">全部行业</option>
    ${TENANT_INDUSTRIES.map((k) => `<option value="${escapeHtml(k)}" ${filter.industryCode === k ? 'selected' : ''}>${escapeHtml(TENANT_INDUSTRY_LABELS[k])}</option>`).join('')}</select>
    ${
      subOptions.length > 0
        ? `<select name="subIndustry" aria-label="细分赛道"><option value="">全部细分赛道</option>${subOptions
            .map(
              (sub) =>
                `<option value="${escapeHtml(sub)}" ${filter.subIndustryCode === sub ? 'selected' : ''}>${escapeHtml(TENANT_SUB_INDUSTRY_LABELS[sub])}</option>`,
            )
            .join('')}</select>`
        : ''
    }
    <button class="main">筛选</button> <a href="/directory">重置</a></form>
    ${listHtml}
    ${page > 1 || filter.more ? `<nav aria-label="名录分页">${page > 1 ? `<a href="${url(page - 1)}">上一页</a>` : ''} 第 ${page} 页 ${filter.more && page < 100 ? `<a href="${url(page + 1)}">下一页</a>` : ''}</nav>` : ''}
  </main>
</body>
</html>`;
}
