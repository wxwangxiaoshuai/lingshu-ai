// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_MERCHANT_PATHS,
  DEFAULT_MERCHANT_APP_ORIGIN,
  MERCHANT_ORIGIN_PLACEHOLDER,
  injectMerchantOrigin,
  resolveMerchantAppOrigin,
} from './merchant-links';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { App } from './App';

afterEach(cleanup);
const mount = () => render(createElement(App, { origin: DEFAULT_MERCHANT_APP_ORIGIN }));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexHtmlPath = path.resolve(__dirname, '../index.html');
const rawIndexHtml = fs.readFileSync(indexHtmlPath, 'utf8').replace('<!--website-->', () =>
  renderToString(createElement(App, { origin: MERCHANT_ORIGIN_PLACEHOLDER })));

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
  vi.stubGlobal('ResizeObserver', MockIntersectionObserver);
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
  });

  it('首屏可见才运行动画，离屏再返回时保留手动暂停状态', () => {
    let visible: (value: boolean) => void = () => { };
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { isIntersecting: boolean; }[]) => void) {
        visible = isIntersecting => act(() => callback([{ isIntersecting }]));
      }
      observe = vi.fn();
      disconnect = vi.fn();
    });
    mount();
    const art = document.querySelector<HTMLElement>('.art')!;
    const image = art.querySelector<HTMLImageElement>('.storefront')!;
    const toggle = art.querySelector<HTMLButtonElement>('#motion')!;
    Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 1402 } });
    fireEvent.load(image);
    expect(art.classList.contains('running')).toBe(false);
    visible(true);
    expect(art.classList.contains('running')).toBe(true);
    fireEvent.click(toggle);
    visible(false);
    visible(true);
    expect(art.classList.contains('running')).toBe(false);
    expect(toggle.getAttribute('aria-label')).toBe('播放门店动画');
    fireEvent.click(toggle);
    expect(art.classList.contains('running')).toBe(true);
    visible(false);
    expect(art.classList.contains('running')).toBe(false);
  });

  it('切换行业和数字员工时展示对应图片，官网引用的本地图片均存在', () => {
    mount();
    for (const [group, target, folder, count] of [
      ['industries', 'scenePhoto', 'scenes', 9],
      ['people', 'face', 'crew', 8],
    ] as const) {
      const tabs = document.querySelectorAll<HTMLButtonElement>(`#${group} [role="tab"]`);
      expect(tabs).toHaveLength(count);
      tabs.forEach((tab, index) => {
        fireEvent.click(tab);
        const file = `/${folder}/${index}.webp`;
        expect(document.getElementById(target)?.getAttribute('src')).toBe(file);
        expect(fs.existsSync(path.join(__dirname, '../public', file))).toBe(true);
      });
    }
    for (const image of Array.from(document.images)) {
      const file = image.getAttribute('src');
      expect(file).toBeTruthy();
      expect(fs.existsSync(path.join(__dirname, '../public', file ?? ''))).toBe(true);
    }
  });

  it('展开行业列表后选择行业，折叠时保留演示进度', () => {
    mount();
    const toggle = document.querySelector<HTMLButtonElement>('.industry-more')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(document.getElementById('industries-8')!);
    fireEvent.click(document.getElementById('next')!);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('industries-8')?.getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('steps-1')?.getAttribute('aria-selected')).toBe('true');
  });

  it('按经营需求切换推荐时保留三档价格、展开状态和注册入口', () => {
    const media = window.matchMedia('(max-width:960px)');
    vi.mocked(window.matchMedia).mockReturnValue({ ...media, matches: true });
    mount();
    const cards = [0, 1, 2].map(i => document.querySelector<HTMLElement>('[data-plan="' + i + '"]')!);
    const choices = [...document.querySelectorAll<HTMLButtonElement>('.plan-picker button')];
    expect(cards).toHaveLength(3);
    expect(choices).toHaveLength(3);
    expect(choices[1]?.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(cards[0]!.querySelector('button')!);
    for (const i of [0, 2, 1]) {
      fireEvent.click(choices[i]!);
      expect(choices[i]?.getAttribute('aria-pressed')).toBe('true');
      expect(document.querySelectorAll('.plan-card.featured')).toHaveLength(1);
      expect(cards[i]!.classList.contains('featured')).toBe(true);
      expect(document.querySelector('.plan-cards')?.firstElementChild).toBe(cards[i]);
      expect(cards[i]!.querySelector('a.primary')?.getAttribute('href')).toBe(DEFAULT_MERCHANT_APP_ORIGIN + '/register');
      expect(document.getElementById('plan0')?.hidden).toBe(false);
      expect(cards.map(card => card.querySelector('.price')?.textContent?.split(' ')[0])).toEqual(['¥9.9', '¥199', '¥599']);
    }
  });

  it('窄屏独立展开套餐权益，保留全部注册入口和选购说明', () => {
    const media = window.matchMedia('(max-width:960px)');
    vi.mocked(window.matchMedia).mockReturnValue({ ...media, matches: true });
    mount();
    const toggles = document.querySelectorAll<HTMLButtonElement>('.perks button');
    const plans = document.querySelectorAll<HTMLUListElement>('.plan-features');
    expect(toggles).toHaveLength(3);
    expect([...plans].every(plan => plan.hidden)).toBe(true);
    fireEvent.click(toggles[0]!);
    fireEvent.click(toggles[1]!);
    expect([...plans].map(plan => plan.hidden)).toEqual([false, false, true]);
    fireEvent.click(toggles[0]!);
    expect(toggles[0]?.getAttribute('aria-expanded')).toBe('false');
    expect([...plans].map(plan => plan.hidden)).toEqual([true, false, true]);
    expect(document.querySelectorAll('.perks a[href$="/register"]:not([hidden])')).toHaveLength(3);
    fireEvent.click(document.querySelector<HTMLAnchorElement>('.pricing-note a')!);
    expect(document.querySelector<HTMLDetailsElement>('#planGuide')?.open).toBe(true);
  });

  it('行业、门店诊断与员工示例保持联动，跨区切换保留改写版本', () => {
    mount();
    const click = (id: string) => fireEvent.click(document.getElementById(id)!);
    click('industries-1');
    click('revise');
    const draft = document.getElementById('result')!.textContent;
    fireEvent.click(document.querySelectorAll('.day-task')[2]!);
    expect(document.getElementById('graph')?.hidden).toBe(false);
    click('start');
    expect(document.getElementById('result')!.textContent).toBe(draft);
    expect(document.getElementById('revise')!.textContent).toBe('对照原稿');
    click('geoCrew');
    expect(document.getElementById('name')!.textContent).toBe('GEO 专员');
    expect(document.getElementById('request')!.textContent).toBe(document.getElementById('geoQuery')!.textContent);
    click('industries-2');
    expect(document.getElementById('revise')!.textContent).toBe('换个写法');
    expect(document.getElementById('request')!.textContent).toBe(document.getElementById('geoQuery')!.textContent);
  });

  it('渠道过滤、键盘切换以及原稿对照的禁用状态', () => {
    mount();
    const tasks = document.querySelectorAll('#purposes button');
    fireEvent.click(tasks[3]!);
    expect(document.querySelectorAll('#destinations .supported')).toHaveLength(3);
    fireEvent.click(document.querySelector('#destinations .quiet')!);
    expect(tasks[0]?.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(document.getElementById('people-0')!, { key: 'End' });
    expect(document.activeElement?.id).toBe('people-7');
    expect(document.getElementById('roleIntro')?.getAttribute('aria-labelledby')).toBe('people-7');
    const approve = document.querySelector<HTMLButtonElement>('#approve')!;
    const original = document.getElementById('original')!;
    fireEvent.click(approve);
    fireEvent.click(original);
    expect(approve.disabled).toBe(true);
    fireEvent.click(original);
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(document.getElementById('phase')?.textContent).toBe('检查用词');
  });

  it('行业演示、AI 搜店对比、数字员工、渠道能力与发布确认 3 步交互均可正常流转', () => {
    mount();

    // 1. 行业 Tab 切换
    const industryTabs = document.querySelectorAll('#industries [role="tab"]');
    expect(industryTabs.length).toBe(9);
    fireEvent.click((industryTabs[1] as HTMLButtonElement));
    expect(document.getElementById('wbStore')?.textContent).toContain('湖畔小馆');

    // 2. AI 搜店补齐前/后切换
    const geoBefore = document.getElementById('geoBefore') as HTMLButtonElement;
    fireEvent.click(geoBefore);
    expect(document.getElementById('geoCard')?.dataset.state).toBe('before');
    expect(geoBefore.getAttribute('aria-pressed')).toBe('true');

    // 3. 数字员工 8 位完整渲染且可切换
    const peopleTabs = document.querySelectorAll('#people [role="tab"]');
    expect(peopleTabs.length).toBe(8);
    fireEvent.click((peopleTabs[2] as HTMLButtonElement));
    expect(document.getElementById('name')?.textContent).toBe('GEO 专员');

    // 4. 渠道能力 16 个平台渲染
    expect(document.querySelectorAll('#destinations button').length).toBe(16);

    // 5. 发布确认 3 步模拟审核
    const approveBtn = document.getElementById('approve') as HTMLButtonElement;
    expect(approveBtn.textContent).toBe('查看 AI 改写');
    fireEvent.click(approveBtn);
    expect(document.getElementById('phase')?.textContent).toBe('核对文案');
    fireEvent.click(approveBtn);
    expect(document.getElementById('phase')?.textContent).toBe('已确认');
  });
});
