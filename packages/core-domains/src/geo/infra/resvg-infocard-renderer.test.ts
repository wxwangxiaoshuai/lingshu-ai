import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Resvg } from '@resvg/resvg-js';
import {
  buildInfoCardSvg,
  createResvgInfoCardRenderer,
  wrapTextByWidth,
} from '../index.js';
import {
  createFileScenePolicyRegistry,
  registerGeoFileScenePolicies,
} from '../../file/file-scene-policy.registry.js';

/** 读取 PNG IHDR 宽高并校验 PNG 魔数 */
function parsePngHeader(buf: Buffer): { readonly width: number; readonly height: number } {
  expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('933 T4 / TC-01: 3:4 干货信息卡离线 TTF 渲染、非空像素断言与场景策略', () => {
  it('使用离线未裁剪 HarmonyOS Sans SC TTF（loadSystemFonts=false）渲染 900x1200 PNG，非空文字像素显著、体积≤800KB、4张耗时<3s', async () => {
    const renderer = createResvgInfoCardRenderer();

    const slides = [
      {
        heading: '成都种植牙医院怎么选不踩坑？3 步看懂核心指标',
        bullets: [
          '查验主治医师执业资质与 3D 数字化导板设备配置，避免信息不透明',
          '核对植体品牌原厂质保编码、基台材质及术后复诊包含项，拒绝隐形加价，这一条故意写超过四十个汉字用来测试自动降字号与多行折行效果',
          '营业时间 09:00-20:00，支持提前预约面诊拍片',
        ],
        footerLabel: '春熙口腔诊所 · 第 1/4 页',
      },
      {
        heading: '数字化诊疗流程一览',
        bullets: ['CBCT 三维影像扫描', '方案透明书面确认', '标准化无菌诊室操作'],
        footerLabel: '春熙口腔诊所 · 第 2/4 页',
      },
      {
        heading: '常见疑问客观解答',
        bullets: ['单颗与半口方案差异说明', '术后饮食与维护周期指南'],
        footerLabel: '春熙口腔诊所 · 第 3/4 页',
      },
      {
        heading: '门店真实核验信息',
        bullets: ['成都市锦江区春熙路商圈', '周末与节假日正常接诊'],
        footerLabel: '春熙口腔诊所 · 第 4/4 页',
      },
    ];

    const startMs = Date.now();
    const pngs = await Promise.all(slides.map((s) => renderer.renderSlidePng(s)));
    const elapsedMs = Date.now() - startMs;

    expect(elapsedMs).toBeLessThan(3000);
    for (const png of pngs) {
      const { width, height } = parsePngHeader(png);
      expect(width).toBe(900);
      expect(height).toBe(1200);
      expect(png.byteLength).toBeLessThanOrEqual(800 * 1024);
    }

    // 像素差值断言：用 Resvg RGBA 缓冲区对比含中文文案图与空白基线图，确认中文真实渲染（非空白/非丢字）
    const fontDir = path.resolve(process.cwd(), 'assets/fonts');
    const fontFiles = [
      path.join(fontDir, 'HarmonyOS_Sans_SC_Regular.ttf'),
      path.join(fontDir, 'HarmonyOS_Sans_SC_Bold.ttf'),
    ];
    const renderPixels = (svg: string) =>
      new Resvg(svg, {
        fitTo: { mode: 'width', value: 900 },
        font: { fontFiles, loadSystemFonts: false, defaultFontFamily: 'HarmonyOS Sans SC' },
      })
        .render()
        .pixels;

    const withTextPx = renderPixels(buildInfoCardSvg(slides[0]!));
    const blankPx = renderPixels(buildInfoCardSvg({ heading: '', bullets: [' ', ' ', ' '], footerLabel: '' }));

    let diffDarkPixels = 0;
    for (let i = 0; i < withTextPx.length; i += 4) {
      const r = withTextPx[i]!;
      const g = withTextPx[i + 1]!;
      const b = withTextPx[i + 2]!;
      const br = blankPx[i]!;
      const bg = blankPx[i + 1]!;
      const bb = blankPx[i + 2]!;
      if (Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb) > 60 && r < 120 && g < 120) {
        diffDarkPixels += 1;
      }
    }
    // 标题 + 3 条中英文要点至少产生数千个深色文字像素
    expect(diffDarkPixels).toBeGreaterThan(3000);
  });

  it('XML 注入防 SSRF 与长句折行纯函数断言', () => {
    const wrapped = wrapTextByWidth(
      '这是一段超长中文混合English1234567890测试折行宽度的句子用于验证不溢出右边界',
      692,
      26,
      3,
    );
    expect(wrapped.length).toBeGreaterThanOrEqual(2);
    expect(wrapped.length).toBeLessThanOrEqual(3);

    const maliciousSvg = buildInfoCardSvg({
      heading: '<script>alert(1)</script>测试标题',
      bullets: ['<image href="http://169.254.169.254/latest/meta-data/"/> & "quote"'],
      footerLabel: '品牌<&>',
    });
    expect(maliciousSvg).not.toContain('<script>');
    expect(maliciousSvg).not.toContain('<image ');
    expect(maliciousSvg).toContain('&lt;script&gt;');
    expect(maliciousSvg).toContain('&lt;image href=');
  });

  it('字体目录缺失 .ttf 时初始化直接抛 GEO_INFOCARD_FONT_MISSING 阻断', () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-empty-font-'));
    try {
      expect(() => createResvgInfoCardRenderer(emptyDir)).toThrow(/GEO_INFOCARD_FONT_MISSING/);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it('registerGeoFileScenePolicies 正确注册 geo/infocards (SERVER_ONLY) 与 geo/syndicate_media (CLIENT_PRESIGN)', () => {
    const registry = createFileScenePolicyRegistry();
    registerGeoFileScenePolicies(registry);

    const infocards = registry.getOrThrow('geo', 'infocards');
    expect(infocards.uploadMode).toBe('SERVER_ONLY');
    expect(infocards.allowedMimeTypes).toEqual(['image/png']);
    expect(infocards.maxSizeBytes).toBe(2 * 1024 * 1024);

    const media = registry.getOrThrow('geo', 'syndicate_media');
    expect(media.uploadMode).toBe('CLIENT_PRESIGN');
    expect(media.requiredPermissions).toEqual(['content.generate', 'content.publish']);
    expect(media.maxSizeBytes).toBe(10 * 1024 * 1024);
  });
});
