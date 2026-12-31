/**
 * 统一 SSRF IP 归一化与保留地址判定原语（纯 TypeScript，零 Node/浏览器平台依赖）：
 * - 完整支持 IPv4 与 128-bit IPv6 解析（涵盖十六进制映射 ::ffff:a9fe:a9fe、SIIT ::ffff:0:0/96、
 *   NAT64 64:ff9b::/96 与 64:ff9b:1::/48、IPv4-compatible ::/96、非压缩形式 0:0:0:0:0:0:0:1）
 * - 默认 Fail-Close：任何无法识别为合法 IPv4/IPv6 的输入在私网检查中视为不安全
 */

function parseIpv4Octets(raw: string): readonly [number, number, number, number] | null {
  const parts = raw.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

/** 将合法 IPv6 字符串解析为 8 个 16-bit 无符号整数组（支持 :: 压缩与末尾点分 IPv4） */
export function parseIpv6Groups(raw: string): readonly number[] | null {
  const cleaned = raw.trim().replace(/^\[|\]$/g, '').split('%')[0]!.toLowerCase();
  if (!cleaned || !cleaned.includes(':')) return null;

  const doubleColonParts = cleaned.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (seg: string, allowTrailingIpv4: boolean): number[] | null => {
    if (!seg) return [];
    const tokens = seg.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        if (!allowTrailingIpv4 || i !== tokens.length - 1) return null;
        const octets = parseIpv4Octets(tok);
        if (!octets) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegment(doubleColonParts[0]!, true);
    return groups && groups.length === 8 ? groups : null;
  }

  const head = parseSegment(doubleColonParts[0]!, false);
  const tail = parseSegment(doubleColonParts[1]!, true);
  if (!head || !tail) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function isIpv4CloudMetadataOrZero(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets;
  return a === 0 || (a === 169 && b === 254);
}

function isIpv4PrivateOrReserved(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / 云元数据
  if (a === 172 && b >= 16 && b <= 31) return true; // 私网 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 私网 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 基准测试 198.18.0.0/15
  if (a >= 224) return true; // 组播与保留段
  return false;
}

/** 提取内嵌在 IPv6 特殊前缀中的 IPv4 四段（IPv4-mapped / SIIT / NAT64 / IPv4-compatible） */
function extractEmbeddedIpv4(g: readonly number[]): readonly [number, number, number, number] | null {
  const toOctets = (hi: number, lo: number): readonly [number, number, number, number] => [
    (hi >> 8) & 0xff,
    hi & 0xff,
    (lo >> 8) & 0xff,
    lo & 0xff,
  ];
  // ::ffff:a.b.c.d (IPv4-mapped)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return toOctets(g[6]!, g[7]!);
  }
  // ::ffff:0:a.b.c.d (SIIT IPv4-translated, RFC 2765)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return toOctets(g[6]!, g[7]!);
  }
  // 64:ff9b::/96 (NAT64 Well-Known Prefix, RFC 6052)
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return toOctets(g[6]!, g[7]!);
  }
  // ::a.b.c.d (IPv4-compatible, 排除 :: 与 ::1)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && (g[6]! !== 0 || g[7]! > 1)) {
    return toOctets(g[6]!, g[7]!);
  }
  return null;
}

/** 判定是否为云元数据、未指定地址或链路本地地址（即使放行私网也必须始终拦截） */
export function isCloudMetadataOrLinkLocalIp(rawIp: string): boolean {
  const normalized = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0]!;
  const ipv4 = parseIpv4Octets(normalized);
  if (ipv4) return isIpv4CloudMetadataOrZero(ipv4);

  const g = parseIpv6Groups(normalized);
  if (!g) return true; // Fail-Close：无法识别的非标准地址一律拦截

  const embedded = extractEmbeddedIpv4(g);
  if (embedded && isIpv4CloudMetadataOrZero(embedded)) return true;

  const isAllZero = g.every((x) => x === 0);
  if (isAllZero) return true; // ::
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true; // 64:ff9b:1::/48 本地 NAT64
  return false;
}

/** 判定是否为私网、环回、链路本地、云元数据或保留地址（Fail-Close） */
export function isPrivateOrReservedIpAddress(rawIp: string): boolean {
  const normalized = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0]!;
  const ipv4 = parseIpv4Octets(normalized);
  if (ipv4) return isIpv4PrivateOrReserved(ipv4);

  const g = parseIpv6Groups(normalized);
  if (!g) return true; // Fail-Close

  const embedded = extractEmbeddedIpv4(g);
  if (embedded) return isIpv4PrivateOrReserved(embedded);

  const isAllZero = g.every((x) => x === 0);
  const isLoopback = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1;
  if (isAllZero || isLoopback) return true;
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA 唯一本地地址
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  if ((g[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10 废弃站点本地
  if ((g[0]! & 0xff00) === 0xff00) return true; // ff00::/8 组播
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true; // 64:ff9b:1::/48 本地 NAT64
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 丢弃前缀
  return false;
}

/** 判定是否为本地回环地址（仅 allowLocalhostDev 模式放行） */
export function isLoopbackIpAddress(rawIp: string): boolean {
  const normalized = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0]!;
  const ipv4 = parseIpv4Octets(normalized);
  if (ipv4) return ipv4[0] === 127;

  const g = parseIpv6Groups(normalized);
  if (!g) return false;
  const embedded = extractEmbeddedIpv4(g);
  if (embedded) return embedded[0] === 127;
  return g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1;
}
