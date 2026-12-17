import { preparationLabels, type SkillPreparation } from '@lingshu/shared';
import { Textarea } from '../textarea.js';
import { Heading, Text } from '../primitives.js';
import { AiMarkdown } from './ai-markdown.js';

type Props = {
  value: SkillPreparation;
  onChange: (next: SkillPreparation) => void;
  sample: string;
  title: string;
};

export function SkillSample({ content }: { content: string }) {
  return <AiMarkdown content={content} allowLinks={false} />;
}

const examples = {
  userProvides: '例如，待审核的合同和重点关注的条款',
  dataScopeSummary: '例如，历史合同模板、公司签约规范',
  boundarySummary: '例如，仅提供初审意见，不代为签署',
};

export function SkillPreparationEditor({ value, onChange, sample, title }: Props) {
  return (
    <div className="space-y-4">
      {sample.trim() && <div className="max-h-64 space-y-2 overflow-auto rounded-lg bg-brand-subtle p-4">
        <Text as="p" tone="muted" size="label">交付样例预览 · 只读</Text>
        <Heading level={4} size="section">{title || '交付样例'}</Heading>
        <SkillSample content={sample} />
      </div>}
      <div className="space-y-1">
        <Heading level={4} size="section">开始前需要什么</Heading>
        <Text as="p" size="label" tone="muted">填写的内容将直接展示在商家档案中。留空不展示，不改变执行权限或审批规则。</Text>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {(Object.keys(examples) as (keyof SkillPreparation)[]).map(key => (
          <label key={key} className="min-w-0 space-y-2">
            <Text size="label" weight="medium">{preparationLabels[key]}</Text>
            <Textarea aria-label={preparationLabels[key]} rows={4} maxLength={1200}
              placeholder={examples[key]} value={value[key] ?? ''}
              onChange={e => onChange({ ...value, [key]: e.target.value })} />
          </label>
        ))}
      </div>
    </div>
  );
}
