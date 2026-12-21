import { AppError, type GeoSyndicateChannel } from '@lingshu/shared';

/**
 * 933 全平台内容 ID 等价归一化与域名归属校验（零 I/O 纯函数）
 *
 * 解决：
 * - 小红书 explore/<id> 与 discovery/item/<id> 等价归并
 * - 头条 article/<id>、i<id> 与移动端 m.toutiao.com/is/<id> 等价归并
 * - 抖音 note/<id>、video/<id>、share/note/<id> 等价归并
 * - 搜狐 a/<id>、知乎 p/<id> & answer/<id>
 * - 百家号提取 query ?id=<digits>（杜绝剥离 query 导致的全域 url:baijiahao.baidu.com/s 碰撞）
 * - 微信公众号区分 /s/<slug> 短链与 ?__biz=&mid=&idx= 长链（杜绝碰撞）
 */

export function extractCanonicalContentKey(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname.replace(/\/+$/, '');

  // 1. 小红书：explore/<id> 与 discovery/item/<id> 等价归并
  if (host === 'xiaohongshu.com' || host.endsWith('.xiaohongshu.com')) {
    const m = path.match(/\/(?:explore|discovery\/item)\/([a-zA-Z0-9]{16,32})/);
    if (m?.[1]) return `xhs:${m[1].toLowerCase()}`;
    return null;
  }
  // 2. 今日头条：article/<id>、i<id> 与移动端 m.toutiao.com/is/<id>
  if (host === 'toutiao.com' || host.endsWith('.toutiao.com')) {
    const m = path.match(/\/(?:article\/|i|is\/)([a-zA-Z0-9]{6,24})/);
    if (m?.[1]) return `toutiao:${m[1]}`;
    return null;
  }
  // 3. 抖音图文：note/<id>、video/<id>、share/note/<id>
  if (
    host === 'douyin.com' ||
    host.endsWith('.douyin.com') ||
    host === 'iesdouyin.com' ||
    host.endsWith('.iesdouyin.com')
  ) {
    const m = path.match(/\/(?:note|video|share\/note)\/(\d{10,24})/);
    if (m?.[1]) return `douyin:${m[1]}`;
    return null;
  }
  // 4. 搜狐号：a/<id>
  if (host === 'sohu.com' || host.endsWith('.sohu.com')) {
    const m = path.match(/\/a\/(\d+_\d+)/);
    if (m?.[1]) return `sohu:${m[1]}`;
    return null;
  }
  // 5. 知乎专栏 / 回答
  if (host === 'zhihu.com' || host.endsWith('.zhihu.com')) {
    const p = path.match(/\/p\/(\d+)/);
    if (p?.[1]) return `zhihu:p:${p[1]}`;
    const a = path.match(/\/answer\/(\d+)/);
    if (a?.[1]) return `zhihu:a:${a[1]}`;
    return null;
  }
  // 6. 百家号（提取 query id，禁止退化为 url:baijiahao.baidu.com/s）
  if (host === 'baijiahao.baidu.com' || host === 'mbd.baidu.com') {
    const id = parsed.searchParams.get('id')?.trim();
    if (id && /^\d{10,24}$/.test(id)) return `baijiahao:${id}`;
    return null;
  }
  // 7. 微信公众号（区分 /s/<slug> 短链与 ?__biz=&mid=&idx= 长链）
  if (host === 'mp.weixin.qq.com') {
    const slug = path.match(/^\/s\/([a-zA-Z0-9_-]{12,64})$/);
    if (slug?.[1]) return `wxmp:s:${slug[1]}`;
    const biz = parsed.searchParams.get('__biz')?.trim();
    const mid = parsed.searchParams.get('mid')?.trim();
    const idx = parsed.searchParams.get('idx')?.trim() ?? '1';
    if (biz && mid) return `wxmp:${biz}:${mid}:${idx}`;
    return null;
  }
  // 8. 通用高权重静态文章页（要求具备非根路径，避免域名首页碰撞）
  if (!path || path === '/s') return null;
  return `url:${host}${path.toLowerCase()}`;
}

const CHANNEL_ALLOWED_HOSTS: Readonly<Partial<Record<GeoSyndicateChannel, readonly string[]>>> = {
  ZHIHU: ['zhihu.com'],
  BAIJIAHAO: ['baijiahao.baidu.com', 'mbd.baidu.com'],
  WECHAT_MP: ['mp.weixin.qq.com'],
  TOUTIAO: ['toutiao.com'],
  XIAOHONGSHU: ['xiaohongshu.com', 'xhslink.com'],
  SOHU: ['sohu.com'],
  DOUYIN_IMAGETEXT: ['douyin.com', 'iesdouyin.com'],
};

/** 人工补填回链时强校验 URL 域名归属目标渠道（MANUAL_PACK 放行任意合法详情页） */
export function assertUrlMatchesSyndicateChannel(
  channel: GeoSyndicateChannel,
  rawUrl: string,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw AppError.validation({}, '回填链接格式无效，请填写完整的 http/https 链接');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw AppError.validation({}, '回填链接仅支持 http/https 协议');
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const allowed = CHANNEL_ALLOWED_HOSTS[channel];
  if (allowed && !allowed.some((d) => host === d || host.endsWith(`.${d}`))) {
    throw AppError.validation({}, `回填链接域名与目标渠道 ${channel} 不匹配`);
  }
  const key = extractCanonicalContentKey(rawUrl);
  if (!key) {
    throw AppError.validation({}, '请填写具体文章/笔记详情页链接，不支持首页或无效路径');
  }
  return key;
}

/** 归一化托管名片页公开 URL（忽略 query 与尾部斜杠，用于探针命中名片页引用统计） */
export function normalizeAnchorPublicUrlKey(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    if (!path) return null;
    return `${host}${path}`;
  } catch {
    return null;
  }
}
