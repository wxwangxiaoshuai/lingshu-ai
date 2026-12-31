// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_MERCHANT_PATHS,
  DEFAULT_MERCHANT_APP_ORIGIN,
  MERCHANT_ORIGIN_PLACEHOLDER,
  injectMerchantOrigin,
  resolveMerchantAppOrigin,
} from './merchant-links';
import { initHome } from './scripts/home.js';
import { initDecision } from './scripts/decision.js';
import { initChannels } from './scripts/channels.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexHtmlPath = path.resolve(__dirname, '../index.html');
const rawIndexHtml = fs.readFileSync(indexHtmlPath, 'utf8');

function setupBrowserMocks(): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });

  class MockIntersectionObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

  // jsdom 缺少 Canvas 2D context，提供最小绘图桩用于驱动 teamArt.paint
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const gradient = { addColorStop: vi.fn() };
    const noop = vi.fn();
    return {
      save: noop,
      restore: noop,
      scale: noop,
      translate: noop,
      rotate: noop,
      beginPath: noop,
      closePath: noop,
      arc: noop,
      ellipse: noop,
      roundRect: noop,
      rect: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      clearRect: noop,
      fillRect: noop,
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
    } as unknown as CanvasRenderingContext2D;
  });

  vi.stubGlobal('Path2D', class MockPath2D {});
}

describe('畅营家官网商家端原点解析与链接完整性', () => {
  it('默认回退至 https://merchant.cyjhub.com 并自动剔除尾斜杠', () => {
    expect(resolveMerchantAppOrigin()).toBe(DEFAULT_MERCHANT_APP_ORIGIN);
    expect(resolveMerchantAppOrigin('   ')).toBe(DEFAULT_MERCHANT_APP_ORIGIN);
    expect(resolveMerchantAppOrigin('https://beta-merchant.cyjhub.com/')).toBe(
      'https://beta-merchant.cyjhub.com',
    );
    expect(resolveMerchantAppOrigin('http://localhost:5173/extra/path')).toBe(
      'http://localhost:5173',
    );
  });

  it('非法 URL 或非 http/https 协议直接 Fail-Fast 抛错', () => {
    expect(() => resolveMerchantAppOrigin('javascript:alert(1)')).toThrow(/仅支持 http 或 https/);
    expect(() => resolveMerchantAppOrigin('not-a-valid-url')).toThrow(/不是合法的 URL/);
  });

  it('index.html 无硬编码旧域名，全部 13 处外链均精确指向商家端真实路由', () => {
    expect(rawIndexHtml).not.toContain('app.cyjhub.com');
    expect(rawIndexHtml).not.toContain('p.cyjhub.com');
    expect(rawIndexHtml).toContain('href="/favicon.svg"');

    const rendered = injectMerchantOrigin(rawIndexHtml);
    expect(rendered).not.toContain(MERCHANT_ORIGIN_PLACEHOLDER);

    const externalHrefs = [...rendered.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1] ?? '');
    expect(externalHrefs).toHaveLength(13);

    const allowedSet = new Set<string>(ALLOWED_MERCHANT_PATHS);
    for (const href of externalHrefs) {
      const url = new URL(href);
      expect(url.origin).toBe(DEFAULT_MERCHANT_APP_ORIGIN);
      expect(allowedSet.has(url.pathname)).toBe(true);
      expect(href).not.toContain('//login');
      expect(href).not.toContain('//register');
      expect(href).not.toContain('//geo');
    }
  });

  it('自定义带尾斜杠原点注入后产出无双斜杠的干净链接', () => {
    const rendered = injectMerchantOrigin(rawIndexHtml, 'https://beta-merchant.cyjhub.com/');
    expect(rendered).toContain('href="https://beta-merchant.cyjhub.com/login"');
    expect(rendered).toContain('href="https://beta-merchant.cyjhub.com/register"');
    expect(rendered).toContain('href="https://beta-merchant.cyjhub.com/geo"');
    expect(rendered).toContain('href="https://beta-merchant.cyjhub.com/settings/desktop"');
    expect(rendered).not.toContain('beta-merchant.cyjhub.com//');
  });
});

describe('畅营家官网核心交互与无障碍烟测', () => {
  beforeEach(() => {
    setupBrowserMocks();
    const rendered = injectMerchantOrigin(rawIndexHtml);
    const bodyMatch = rendered.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    document.body.innerHTML = bodyMatch?.[1] ?? '';
  });

  it('行业演示、AI 搜店对比、数字员工、渠道能力与发布确认 3 步交互均可正常流转', () => {
    initHome();
    initDecision();
    initChannels();

    // 1. 行业 Tab 切换
    const industryTabs = document.querySelectorAll('#industries [role="tab"]');
    expect(industryTabs.length).toBe(9);
    (industryTabs[1] as HTMLButtonElement).click();
    expect(document.getElementById('wbStore')?.textContent).toContain('湖畔小馆');

    // 2. AI 搜店补齐前/后切换
    const geoBefore = document.getElementById('geoBefore') as HTMLButtonElement;
    geoBefore.click();
    expect(document.getElementById('geoCard')?.dataset.state).toBe('before');
    expect(geoBefore.getAttribute('aria-pressed')).toBe('true');

    // 3. 数字员工 8 位完整渲染且可切换
    const peopleTabs = document.querySelectorAll('#people [role="tab"]');
    expect(peopleTabs.length).toBe(8);
    (peopleTabs[2] as HTMLButtonElement).click();
    expect(document.getElementById('name')?.textContent).toBe('GEO 专员');

    // 4. 渠道能力 16 个平台渲染
    expect(document.querySelectorAll('#destinations button').length).toBe(16);

    // 5. 发布确认 3 步模拟审核
    const approveBtn = document.getElementById('approve') as HTMLButtonElement;
    expect(approveBtn.textContent).toBe('查看 AI 改写');
    approveBtn.click();
    expect(document.getElementById('phase')?.textContent).toBe('核对文案');
    approveBtn.click();
    expect(document.getElementById('phase')?.textContent).toBe('已确认');
  });
});
