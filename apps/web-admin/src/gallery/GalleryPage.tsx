import { LibrarySpecimen } from './sections/LibrarySpecimen';
import { AppToaster, Heading, Text, TooltipProvider, Surface, Divider, linkClassName } from '@lingshu/ui';
import { TokenSection } from './sections/TokenSection';
import { BrandSection } from './sections/BrandSection';
import { ControlSection } from './sections/ControlSection';
import { DataSection } from './sections/DataSection';
import { OverlaySection } from './sections/OverlaySection';
import { FeedbackSection } from './sections/FeedbackSection';
import { AiTeamSection } from './sections/AiTeamSection';
import { ScreensSection } from './sections/ScreensSection';
import { ViralSpecimen } from './sections/ViralSpecimen';

const NAV = [
  ['tokens', '设计 Token'], ['brand', '品牌与原语'], ['controls', 'L1 控件'], ['data', '数据与导航'],
  ['feedback', '提示与状态'], ['overlays', '浮层与反馈'], ['ai-team', '数字员工与对话'], ['viral', '追爆中心'], ['screens', '三屏样张'],
] as const;

/** 画廊入口：位于登录壳层之外，仅开发环境或 VITE_UI_GALLERY=on 时注册 */
export default function GalleryPage() {
  return (
    <TooltipProvider>
      <AppToaster />
      <Surface tone="subtle" className="min-h-screen">
        <div className="mx-auto max-w-[1080px] space-y-8 px-6 py-8">
          <header className="space-y-2">
            <Heading level={1} size="display-sm">畅营家 UI 画廊</Heading>
            <Text as="p" tone="muted">组件、Token 与样张的唯一对照面；新增 @lingshu/ui 导出必须先在此登记（门禁 U5）。</Text>
            <nav aria-label="画廊分区" className="flex flex-wrap gap-3 pt-1">
              {NAV.map(([id, label]) => <a key={id} href={`#${id}`} className={linkClassName({ size: 'label' })}>{label}</a>)}
            </nav>
          </header>
          <Divider />
          <TokenSection />
          <BrandSection />
          <ControlSection />
          <DataSection />
          <LibrarySpecimen />
          <FeedbackSection />
          <OverlaySection />
          <AiTeamSection />
          <ViralSpecimen />
          <ScreensSection />
        </div>
      </Surface>
    </TooltipProvider>
  );
}
