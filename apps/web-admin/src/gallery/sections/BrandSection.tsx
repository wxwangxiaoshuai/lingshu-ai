import { AuthHero, BrandLogo, BrandMark, Divider, Heading, Icon, Surface, Text } from '@lingshu/ui';
import { Sparkles } from 'lucide-react';
import { Section, Specimen } from '../Section';

/** 品牌标志三变体、16px 小尺寸、登录主视觉与语义原语 */
export function BrandSection() {
  return (
    <Section id="brand" title="品牌与原语" hint="BrandMark / BrandLogo 三变体与 16px 小尺寸；Text / Heading / Surface / Divider / Icon 为业务层唯一的视觉入口。">
      <Specimen label="BrandMark 16 / 24 / 40 / 64">
        <BrandMark size={16} />
        <BrandMark size={24} />
        <BrandMark size={40} />
        <BrandMark size={64} />
      </Specimen>
      <Specimen label="BrandLogo">
        <BrandLogo />
        <BrandLogo size="lg" />
        <BrandLogo variant="mono" />
        <Surface tone="none" radius="md" className="p-3" style={{ background: 'var(--color-brand-strong)' }}><BrandMark size={32} variant="dark" /></Surface>
      </Specimen>
      <Specimen label="AuthHero（登录主视觉）" className="overflow-hidden">
        <div className="h-72 w-full"><AuthHero /></div>
      </Specimen>
      <Specimen label="Text / Heading / Divider / Icon / Surface" className="grid gap-3">
        <Heading level={3} size="heading">Heading heading</Heading>
        <Text size="body" tone="muted">Text body muted</Text>
        <Divider />
        <div className="flex items-center gap-2">
          <Icon tone="brand"><Sparkles className="size-4" strokeWidth={1.75} /></Icon>
          <Text size="label" tone="brand">Icon tone=brand</Text>
        </div>
        <Surface tone="selected" radius="lg" padding="md"><Text size="label">Surface selected / lg / md</Text></Surface>
      </Specimen>
    </Section>
  );
}
