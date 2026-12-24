import { useMemo, useState } from 'react';
import { matchHandoffTerms } from '@lingshu/shared';
import { Button, FormField, Heading, Modal, Surface, Text, TextInput, toast } from '@lingshu/ui';
import { SYSTEM_HANDOFF_GROUPS } from './scrm-labels';

interface ScrmHandoffPanelProps {
  readonly keywords: readonly string[];
  readonly quota: number;
  readonly canManage: boolean;
  readonly saving: boolean;
  readonly onChange: (next: string[]) => void;
}

/** 什么时候转人工：系统词分组、自定义词配额、弹窗试测 */
export function ScrmHandoffPanel({ keywords, quota, canManage, saving, onChange }: ScrmHandoffPanelProps) {
  const [draft, setDraft] = useState('');
  const [testOpen, setTestOpen] = useState(false);
  const [phrase, setPhrase] = useState('我想找人工问问价格');
  const matched = useMemo(() => (phrase.trim() ? matchHandoffTerms(phrase, keywords) : []), [phrase, keywords]);

  const addKeyword = () => {
    const value = draft.trim();
    if (!value) return;
    if (keywords.length >= quota) {
      toast.error('自定义关键词已达套餐上限，请升级套餐');
      return;
    }
    if (keywords.some((item) => item === value)) {
      toast.error('请输入未添加的关键词');
      return;
    }
    onChange([...keywords, value]);
    setDraft('');
  };

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="md">
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <Heading level={2} size="section">什么时候转人工？</Heading>
          <Button variant="link" size="sm" onClick={() => setTestOpen(true)}>试一句客户消息</Button>
        </div>
        <Text size="label" tone="muted">客户说到以下任一关键词时，AI 会暂停回复，并通知接待人。</Text>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Heading level={3} size="section">系统已覆盖</Heading>
              <Text size="label" tone="muted">始终开启</Text>
            </div>
            {SYSTEM_HANDOFF_GROUPS.map((group) => (
              <div key={group.title} className="flex flex-wrap items-center gap-2">
                <Text size="label" tone="muted">{group.title}</Text>
                {group.terms.map((term) => (
                  <Surface key={term} tone="subtle" radius="sm" padding="sm">
                    <Text size="label">{term}</Text>
                  </Surface>
                ))}
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Heading level={3} size="section">企业自定义关键词</Heading>
              <Text size="label" mono>{keywords.length} / {quota}</Text>
            </div>
            {canManage ? (
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <FormField id="scrm-new-kw" label="新关键词">
                    {(field) => (
                      <TextInput
                        {...field}
                        name="keyword"
                        autoComplete="off"
                        placeholder="例如：改约时间…"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            addKeyword();
                          }
                        }}
                      />
                    )}
                  </FormField>
                </div>
                <Button variant="secondary" size="sm" disabled={saving} onClick={addKeyword}>添加关键词</Button>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {keywords.length === 0 ? (
                <Text size="label" tone="muted">没有补充词时，系统规则仍然生效。</Text>
              ) : (
                keywords.map((keyword) => (
                  <Button
                    key={keyword}
                    variant="secondary"
                    size="sm"
                    aria-label={`移除关键词 ${keyword}`}
                    disabled={!canManage || saving}
                    onClick={() => onChange(keywords.filter((item) => item !== keyword))}
                  >
                    {keyword} ×
                  </Button>
                ))
              )}
            </div>
          </div>
        </div>
        <Surface tone="subtle" radius="md" padding="sm">
          <Text size="label" tone="muted">
            每次人工回复后，AI 暂停 2 小时。恢复前 15 分钟提醒接待人，也可以提前交回 AI。
          </Text>
        </Surface>
      </div>

      <Modal open={testOpen} onOpenChange={setTestOpen} title="试一句客户消息" size="md">
        <div className="flex flex-col gap-3">
          <Text size="body" tone="muted">这里只检查关键词，不会发送消息或通知员工。</Text>
          <FormField id="scrm-handoff-phrase" label="客户消息">
            {(field) => (
              <TextInput
                {...field}
                name="phrase"
                autoComplete="off"
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
              />
            )}
          </FormField>
          <Surface tone="subtle" radius="md" padding="sm">
            <div role="status">
              <Text size="body">
                {matched.length > 0
                  ? `提到「${matched.map((item) => item.term).join('、')}」，AI 会暂停回复并通知接待人。`
                  : '未触发关键词规则，仍会检查对话内容和其他风险。'}
              </Text>
            </div>
          </Surface>
        </div>
      </Modal>
    </Surface>
  );
}
