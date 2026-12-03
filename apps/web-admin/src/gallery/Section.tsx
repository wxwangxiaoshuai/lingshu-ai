import type { ReactNode } from 'react';
import { Heading, Surface, Text } from '@lingshu/ui';

/** 画廊分区容器：标题 + 说明 + 内容 */
export function Section(props: { id: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section id={props.id} aria-labelledby={`${props.id}-title`} className="scroll-mt-6 space-y-4">
      <div className="space-y-1">
        <Heading level={2} size="section" id={`${props.id}-title`}>{props.title}</Heading>
        {props.hint ? <Text as="p" size="label" tone="muted">{props.hint}</Text> : null}
      </div>
      {props.children}
    </section>
  );
}

/** 单个样张：标签 + 白底承载区 */
export function Specimen(props: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className="space-y-2">
      <Text as="div" size="label" tone="subtle" weight="medium">{props.label}</Text>
      <Surface radius="lg" border="outline" padding="md" className={props.className ?? 'flex flex-wrap items-center gap-3'}>
        {props.children}
      </Surface>
    </div>
  );
}
