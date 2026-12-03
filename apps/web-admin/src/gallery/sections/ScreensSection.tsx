import { AuthHero, BrandLogo, StatCard, Surface, Text } from '@lingshu/ui';
import { Building2, Users } from 'lucide-react';
import { Section, Specimen } from '../Section';

/** 三屏样张：登录、管理端概览（示意数据，展示完整形态） */
export function ScreensSection() {
  return (
    <Section id="screens" title="三屏样张" hint="示意数据；真实页面见各端路由。">
      <Specimen label="登录屏" className="grid overflow-hidden p-0 lg:grid-cols-2">
        <Surface padding="lg" className="flex min-h-72 items-center justify-center"><BrandLogo size="lg" /></Surface>
        <div className="h-72 min-w-0"><AuthHero /></div>
      </Specimen>
      <Specimen label="管理端概览" className="grid gap-3 sm:grid-cols-3">
        <StatCard label="租户总数" value="128" icon={<Building2 className="size-4" />} delta="+6" />
        <StatCard label="活跃成员" value="1,046" icon={<Users className="size-4" />} hue="turquoise" delta="+3%" />
        <Surface tone="subtle" radius="lg" border="outline" padding="md"><Text tone="muted">数据接入中</Text></Surface>
      </Specimen>
    </Section>
  );
}
