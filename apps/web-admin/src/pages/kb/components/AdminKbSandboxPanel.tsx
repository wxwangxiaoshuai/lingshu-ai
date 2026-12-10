import { useState } from 'react';
import type { KbId, KbSearchHitDto } from '@lingshu/shared';
import { Button, EmptyState, FormField, SelectInput, Surface, Switch, Tag, Text, Textarea, toast } from '@lingshu/ui';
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
  const [running, setRunning] = useState(false);
  const [hits, setHits] = useState<readonly KbSearchHitDto[] | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  const run = async () => {
    const text = query.trim();
    if (!text) {
      toast.error('请先写下要试跑的问题');
      return;
    }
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
      toast.error(err instanceof Error ? err.message : '试跑失败');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-4">
      <Text as="p" size="label" tone="muted">
        只在《{props.kbName}》里召回。精排通道未配置时保持关闭，仍可看到向量和全文结果。
      </Text>
      <FormField label="试跑问题">
        {(control) => (
          <Textarea
            {...control}
            value={query}
            rows={3}
            placeholder="例如：热玛吉做完多久可以化妆"
            onChange={(event) => setQuery(event.target.value)}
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
          开始试跑
        </Button>
      </div>
      {hits ? (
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
                  <Tag tone="blue">{hit.score.toFixed(3)}</Tag>
                </div>
                <Text as="p" size="body" tone="muted" className="line-clamp-4 whitespace-pre-wrap">
                  {hit.content}
                </Text>
              </Surface>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}
