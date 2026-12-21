import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import type { FileId, TenantContext } from '@lingshu/shared';
import { buildInfoCardSvg } from '../domain/geo-infocard-layout.js';
import type {
  GeoInfoCardRendererPort,
  GeoInfoCardServicePort,
  GeoInfoCardSlide,
} from '../ports.js';

/**
 * 933 3:4 干货信息卡离线渲染适配器（Infra 层，隔离 @resvg/resvg-js）
 * - 加载随仓打包的官方未裁剪 HarmonyOS_Sans_SC_Regular.ttf & HarmonyOS_Sans_SC_Bold.ttf
 * - 强制 loadSystemFonts: false 隔离宿主机环境差异，缺失字体时初始化阶段直接抛 GEO_INFOCARD_FONT_MISSING
 */

const DEFAULT_FONT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../assets/fonts',
);

export function createResvgInfoCardRenderer(
  fontDir = process.env.GEO_INFOCARD_FONT_DIR || DEFAULT_FONT_DIR,
): GeoInfoCardRendererPort {
  const fontFiles = [
    path.join(fontDir, 'HarmonyOS_Sans_SC_Regular.ttf'),
    path.join(fontDir, 'HarmonyOS_Sans_SC_Bold.ttf'),
  ];
  for (const file of fontFiles) {
    if (!fs.existsSync(file)) {
      throw new Error(
        `GEO_INFOCARD_FONT_MISSING: 离线字体文件缺失 ${file}（仅支持 .ttf/.otf，不支持 .woff2）`,
      );
    }
  }

  return {
    async renderSlidePng(slide: GeoInfoCardSlide): Promise<Buffer> {
      const svg = buildInfoCardSvg(slide);
      const resvg = new Resvg(svg, {
        fitTo: { mode: 'width', value: 900 },
        font: {
          fontFiles,
          loadSystemFonts: false,
          defaultFontFamily: 'HarmonyOS Sans SC',
        },
      });
      return Buffer.from(resvg.render().asPng());
    },
  };
}

/** 服务端渲染并经 fileService.ingestServerStream 落盘至 geo/infocards 场景（SERVER_ONLY） */
export function createGeoInfoCardService(deps: {
  readonly renderer: GeoInfoCardRendererPort;
  readonly ingestServerStream: (
    ctx: TenantContext,
    input: {
      readonly bizDomain: string;
      readonly bizScene: string;
      readonly fileName: string;
      readonly mimeType: string;
      readonly stream: Readable;
      readonly sizeBytes: number;
    },
  ) => Promise<{ readonly fileId: FileId }>;
}): GeoInfoCardServicePort {
  return {
    async renderAndStoreCardSet(ctx, input) {
      const slides = input.slides.slice(0, 4);
      const fileIds: FileId[] = [];
      for (let i = 0; i < slides.length; i++) {
        const slide = slides[i]!;
        const png = await deps.renderer.renderSlidePng({
          heading: slide.heading,
          bullets: slide.bullets,
          footerLabel: slide.footerLabel || `${input.brandName} · 第 ${i + 1}/${slides.length} 页`,
        });
        const stored = await deps.ingestServerStream(ctx, {
          bizDomain: 'geo',
          bizScene: 'infocards',
          fileName: `infocard-${Date.now()}-${i + 1}.png`,
          mimeType: 'image/png',
          stream: Readable.from(png),
          sizeBytes: png.byteLength,
        });
        fileIds.push(stored.fileId);
      }
      return fileIds;
    },
  };
}
