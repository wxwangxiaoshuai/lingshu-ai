import { Heading, Surface, Text } from '@lingshu/ui';
import { Section } from '../Section';

const COLOR_GROUPS: readonly { title: string; tokens: readonly string[] }[] = [
  { title: '品牌与强调', tokens: ['brand', 'brand-hover', 'brand-action', 'brand-strong', 'brand-subtle', 'accent'] },
  { title: '表面', tokens: ['canvas', 'workspace', 'surface', 'surface-subtle', 'surface-hover', 'surface-selected'] },
  { title: '文字', tokens: ['content', 'content-muted', 'content-subtle', 'content-disabled'] },
  { title: '描边', tokens: ['hairline', 'outline', 'control-outline', 'focus'] },
  { title: '语义', tokens: ['success', 'warning', 'danger', 'danger-solid', 'success-subtle', 'warning-subtle', 'danger-subtle'] },
  { title: '多彩（标签 / 图标）', tokens: ['hue-blue', 'hue-wathet', 'hue-turquoise', 'hue-green', 'hue-yellow', 'hue-orange', 'hue-red'] },
];

const HEADING_SCALE = ['display-lg', 'display-md', 'display-sm', 'metric', 'heading', 'section'] as const;
const TEXT_SCALE = ['body', 'label'] as const;

const RADII = ['xs', 'sm', 'md', 'lg', 'xl'] as const;
const SHADOWS = ['xs', 'card', 'overlay'] as const;

/** Token 色板、字阶、圆角与阴影；色块以内联 style 引用 CSS 变量，随 tokens.css 自动同步 */
export function TokenSection() {
  return (
    <Section id="tokens" title="设计 Token" hint="色值来源于 packages/ui 的 tokens.css；此处只引用变量，不复制色值。">
      {COLOR_GROUPS.map((group) => (
        <div key={group.title} className="space-y-2">
          <Text as="div" size="label" tone="subtle" weight="medium">{group.title}</Text>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {group.tokens.map((token) => (
              <li key={token} className="space-y-1.5">
                <Surface radius="md" border="hairline" className="h-12" style={{ background: `var(--color-${token})` }} />
                <Text as="div" size="label" mono>{token}</Text>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <Surface radius="lg" border="outline" padding="md" className="space-y-2">
        {HEADING_SCALE.map((size) => (
          <div key={size} className="flex items-baseline gap-4">
            <Text size="label" tone="subtle" mono className="w-24 shrink-0">{size}</Text>
            <Heading level={3} size={size}>畅营家 AI 经营总管家 1,234.56</Heading>
          </div>
        ))}
        {TEXT_SCALE.map((size) => (
          <div key={size} className="flex items-baseline gap-4">
            <Text size="label" tone="subtle" mono className="w-24 shrink-0">{size}</Text>
            <Text size={size}>畅营家 AI 经营总管家 1,234.56</Text>
          </div>
        ))}
      </Surface>
      <div className="flex flex-wrap gap-4">
        {RADII.map((r) => (
          <Surface key={r} tone="subtle" border="outline" className="flex size-16 items-center justify-center" style={{ borderRadius: `var(--radius-${r})` }}>
            <Text size="label" mono>{r}</Text>
          </Surface>
        ))}
        {SHADOWS.map((s) => (
          <Surface key={s} radius="md" className="flex size-16 items-center justify-center" style={{ boxShadow: `var(--shadow-${s})` }}>
            <Text size="label" mono>{s}</Text>
          </Surface>
        ))}
      </div>
    </Section>
  );
}
