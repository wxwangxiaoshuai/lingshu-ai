import { useState } from 'react';
import { Button } from './button.js';
import { FormField, TextInput } from './form-field.js';
import { Surface, Text } from './primitives.js';
import { ScrollArea } from './scroll-area.js';
import { Textarea } from './textarea.js';

export interface QaImportPreviewItem {
  readonly question: string;
  readonly similarQuestions?: readonly string[];
  readonly answer: string;
  readonly effectiveFrom?: string | null;
  readonly expiresAt?: string | null;
}

export interface QaImportPreviewProps {
  readonly items: readonly QaImportPreviewItem[];
  /** 传入后每条都可以单独改，改完把整表交回调用方 */
  readonly onItemsChange?: (items: readonly QaImportPreviewItem[]) => void;
}

function formatWindow(from?: string | null, to?: string | null): string | null {
  if (!from && !to) return null;
  const start = from?.slice(0, 10) ?? '立即生效';
  const end = to?.slice(0, 10) ?? '长期有效';
  return `${start} 至 ${end}`;
}

function splitSimilar(raw: string): string[] {
  return raw
    .split(/\n|\|/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function QaPreviewRow(props: {
  readonly item: QaImportPreviewItem;
  readonly index: number;
  readonly canEdit: boolean;
  readonly onSave: (next: QaImportPreviewItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState(props.item.question);
  const [similar, setSimilar] = useState((props.item.similarQuestions ?? []).join('\n'));
  const [answer, setAnswer] = useState(props.item.answer);
  const windowLabel = formatWindow(props.item.effectiveFrom, props.item.expiresAt);

  const beginEdit = () => {
    setQuestion(props.item.question);
    setSimilar((props.item.similarQuestions ?? []).join('\n'));
    setAnswer(props.item.answer);
    setEditing(true);
    setOpen(true);
  };

  const save = () => {
    props.onSave({
      ...props.item,
      question: question.trim(),
      similarQuestions: splitSimilar(similar),
      answer: answer.trim(),
    });
    setEditing(false);
  };

  return (
    <Surface tone="subtle" border="hairline" radius="md" padding="sm" className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <Text as="p" size="label" tone="muted">
            第 {props.index + 1} 条
          </Text>
          {editing ? null : (
            <Text as="p" size="body" weight="medium">
              {props.item.question}
            </Text>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {editing ? null : (
            <Button type="button" variant="text" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? '收起原文' : '查看原文'}
            </Button>
          )}
          {props.canEdit && !editing ? (
            <Button type="button" variant="text" size="sm" onClick={beginEdit}>
              修改
            </Button>
          ) : null}
        </div>
      </div>

      {editing ? (
        <div className="space-y-3">
          <FormField label="标准问">
            {(control) => <TextInput {...control} value={question} onChange={(e) => setQuestion(e.target.value)} />}
          </FormField>
          <FormField label="相似问法" description="一行一个，也可以用 | 分开">
            {(control) => (
              <Textarea {...control} value={similar} rows={2} onChange={(e) => setSimilar(e.target.value)} />
            )}
          </FormField>
          <FormField label="标准答">
            {(control) => <Textarea {...control} value={answer} rows={4} onChange={(e) => setAnswer(e.target.value)} />}
          </FormField>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="text" size="sm" onClick={() => setEditing(false)}>
              取消
            </Button>
            <Button type="button" variant="text" size="sm" onClick={save}>
              完成修改
            </Button>
          </div>
        </div>
      ) : open ? (
        <div className="space-y-1">
          {props.item.similarQuestions && props.item.similarQuestions.length > 0 ? (
            <Text as="p" size="label" tone="muted">
              相似问：{props.item.similarQuestions.join('、')}
            </Text>
          ) : null}
          <Text as="p" size="body">
            {props.item.answer}
          </Text>
          {windowLabel ? (
            <Text as="p" size="label" tone="muted" mono>
              {windowLabel}
            </Text>
          ) : null}
        </div>
      ) : null}
    </Surface>
  );
}

/** 问答导入预览：默认只显示问题，原文按条展开，提交前可以逐条修改 */
export function QaImportPreview({ items, onItemsChange }: QaImportPreviewProps) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-2">
      <Text as="p" size="label" tone="muted">
        已识别 {items.length} 条问答，原文默认收起
      </Text>
      <ScrollArea ariaLabel="导入问答预览" maxHeight={320}>
        <div className="space-y-2 pr-1">
          {items.map((item, index) => (
            <QaPreviewRow
              key={`${item.question}-${index}`}
              item={item}
              index={index}
              canEdit={Boolean(onItemsChange)}
              onSave={(next) => {
                if (!onItemsChange) return;
                onItemsChange(items.map((current, currentIndex) => (currentIndex === index ? next : current)));
              }}
            />
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}
