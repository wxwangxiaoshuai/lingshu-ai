import { useState } from 'react';
import type { KbId, KbSearchHitDto } from '@lingshu/shared';
import { Accordion, InlineCallout, Button, EmptyState, FormField, SelectInput, Surface, Switch, Tag, Text, Textarea, toast } from '@lingshu/ui';
import { adminKbApi } from '../../../api/kb-api';

interface AdminKbSandboxPanelProps {
  readonly kbId: KbId;
  readonly kbName: string;
}

/** 管理端针对当前官方库的召回试跑，默认关闭精排以免空策略阻断向量结果 */
export function AdminKbSandboxPanel(props: AdminKbSandboxPanelProps) {
  const [query, setQuery] = useState('');
  const [topK, setTopK] = useState('5');
  const [enableRerank, setEnableRerank] = useState(false);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [hits, setHits] = useState<readonly KbSearchHitDto[] | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  const run = async () => {
    const text = query.trim();
    if (!text) {
      toast.error('请先写下要试跑的问题');
      return;
    }
    if (running) return;
    setHits(null);
    setError('');
    setRunning(true);
    try {
      const output = await adminKbApi.searchPlatformSandbox(props.kbId, {
        query: text,
        topK: Number(topK) || 5,
        enableRerank,
      });
      setHits(output.hits);
      setLatencyMs(output.latencyMs);
    } catch (err) {
      setHits(null);
      setError(err instanceof Error ? err.message : '召回测试失败，请重试');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="min-w-0 space-y-4">
      <Text as="p" size="label" tone="muted">
        只在《{props.kbName}》里召回。精排通道未配置时保持关闭，仍可看到向量和全文结果。
      </Text>
      <FormField label="模拟客户提问">
        {(control) => (
          <Textarea
            {...control}
            value={query}
            rows={3}
            placeholder="例如：热玛吉做完多久可以化妆"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (!event.nativeEvent.isComposing && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                void run();
              }
            }}
          />
        )}
      </FormField>
      <div className="flex flex-wrap items-end gap-4">
        <div className="w-36">
          <FormField label="返回条数">
            {(control) => (
              <SelectInput
                id={control.id}
                value={topK}
                options={[
                  { value: '3', label: '3 条' },
                  { value: '5', label: '5 条' },
                  { value: '8', label: '8 条' },
                ]}
                onValueChange={setTopK}
              />
            )}
          </FormField>
        </div>
        <div className="flex items-center gap-2 pb-2">
          <Switch checked={enableRerank} onCheckedChange={setEnableRerank} aria-label="启用精排" />
          <Text size="body">启用精排</Text>
        </div>
        <Button type="button" variant="primary" loading={running} onClick={() => void run()}>
          开始测试
        </Button>
      </div>
      </div>
      <div className="min-w-0" aria-live="polite">
      {error ? <InlineCallout tone="error">{error}</InlineCallout> : hits ? (
        hits.length === 0 ? (
          <EmptyState title="没有召回到内容" description="可以换一种问法，或确认文档已经生效。" />
        ) : (
          <div className="space-y-2">
            <Text size="label" tone="muted" mono>
              {hits.length} 条结果{latencyMs != null ? ` · ${latencyMs} ms` : ''}
            </Text>
            {hits.map((hit, index) => (
              <Surface key={hit.parentChunkId} tone="plain" radius="md" border="hairline" padding="md" className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Text size="label" weight="semibold" mono>
                    #{index + 1}
                  </Text>
                  <Text size="body" weight="medium">
                    {hit.documentTitle}
                  </Text>
                  {hit.pageNo ? <Tag tone="gray">第 {hit.pageNo} 页</Tag> : null}
                  <Tag tone="blue">相关度 {hit.score.toFixed(3)}</Tag>
                </div>
                <Text as="p" size="body" tone="muted" className="whitespace-pre-wrap break-words">
                  {hit.content.slice(0, 180)}
                </Text>
                {hit.content.length > 180 && (
                  <Accordion showActionLabel items={[{
                    value: 'more', title: '剩余内容',
                    content: <Text className="whitespace-pre-wrap break-words">{hit.content.slice(180)}</Text>,
                  }]} />
                )}
              </Surface>
            ))}
          </div>
        )
      ) : (
        <Surface tone="plain" border="hairline" radius="md" padding="md">
          <Text tone="muted">{running ? '正在检索…' : '输入问题后，这里会显示命中文档、相关度和引用片段。'}</Text>
        </Surface>
      )}
      </div>
    </div>
  );
}
