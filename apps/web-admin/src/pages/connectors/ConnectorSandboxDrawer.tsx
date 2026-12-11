import type { ConnectorDto, ConnectorSandboxResultDto } from '@lingshu/shared';
import {
  Accordion,
  Button,
  Divider,
  Drawer,
  FormField,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Text,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { adminCapabilityApi } from '../../api/capability-api';
import { SchemaArgsForm } from './SchemaArgsForm';

interface ConnectorSandboxDrawerProps {
  readonly connector: ConnectorDto | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** 管理端 720px 左右双栏沙箱试跑抽屉（FR-09：可视化填参、等宽耗时、985 预估点数与折叠脱敏响应） */
export function ConnectorSandboxDrawer({
  connector,
  open,
  onOpenChange,
}: ConnectorSandboxDrawerProps) {
  const [selectedToolName, setSelectedToolName] = useState('');
  const [args, setArgs] = useState<Record<string, unknown>>({});
  const [dryRun, setDryRun] = useState(true);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ConnectorSandboxResultDto | null>(null);

  useEffect(() => {
    if (!open || !connector) return;
    const first = connector.toolsSnapshot[0]?.rawToolName ?? '';
    setSelectedToolName(first);
    setArgs({});
    setDryRun(true);
    setErrorMsg(null);
    setResult(null);
  }, [open, connector]);

  if (!connector) return null;

  const currentTool =
    connector.toolsSnapshot.find((t) => t.rawToolName === selectedToolName) ??
    connector.toolsSnapshot[0] ??
    null;

  const handleRun = async () => {
    if (!currentTool) return;
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await adminCapabilityApi.sandboxRun(connector.id, {
        rawToolName: currentTool.rawToolName,
        args,
        dryRun,
      });
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '沙箱试跑失败');
    } finally {
      setRunning(false);
    }
  };

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={`沙箱试跑 · ${connector.name}`}
      description="在上线对外开放前零代码验证工具连通性、返回结果与计费口径。"
    >
      {connector.toolsSnapshot.length === 0 ? (
        <InlineCallout tone="info">
          该官方连接器尚未同步工具目录，请先在列表中点击「同步」拉取工具后再试跑。
        </InlineCallout>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="space-y-4">
            <FormField label="选择试跑工具">
              {() => (
                <SelectInput
                  value={currentTool?.rawToolName ?? ''}
                  onValueChange={(v) => {
                    setSelectedToolName(v);
                    setArgs({});
                    setResult(null);
                  }}
                  options={connector.toolsSnapshot.map((t) => ({
                    value: t.rawToolName,
                    label: t.displayName || t.rawToolName,
                  }))}
                />
              )}
            </FormField>

            {currentTool ? (
              <SchemaArgsForm
                key={currentTool.rawToolName}
                schema={currentTool.inputJsonSchema}
                value={args}
                onChange={setArgs}
              />
            ) : null}

            <div className="flex items-center justify-between gap-2">
              <Text as="span" size="label">
                模拟运行（Dry Run，不扣费）
              </Text>
              <Switch checked={dryRun} aria-label="模拟运行开关" onCheckedChange={setDryRun} />
            </div>

            <Button
              type="button"
              variant="primary"
              loading={running}
              disabled={!currentTool}
              onClick={() => void handleRun()}
              className="w-full"
            >
              运行试跑
            </Button>
          </div>

          <div className="space-y-4">
            <Text as="h3" size="label" weight="semibold">
              试跑结果与计费观测
            </Text>

            {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

            {!result ? (
              <Surface tone="subtle" radius="md" border="hairline" padding="md">
                <Text as="p" size="label" tone="muted">
                  点击左侧「运行试跑」查看实时耗时、预估扣费点数与结构化结果摘要。
                </Text>
              </Surface>
            ) : (
              <div className="space-y-4">
                <Surface tone="subtle" radius="md" border="hairline" padding="md" className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <StatusBadge tone={result.ok ? 'green' : 'red'}>
                      {result.ok ? '执行成功' : '执行异常'}
                    </StatusBadge>
                    <Text as="span" size="label" mono>
                      耗时 {result.durationMs}ms
                    </Text>
                  </div>
                  <Divider />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Text as="span" size="label" tone="muted">
                      计费口径
                    </Text>
                    {result.meterKey ? (
                      <Text as="span" size="label" mono>
                        预估 {result.estimatedPoints} 积分（{result.meterKey}）
                      </Text>
                    ) : (
                      <StatusBadge tone="gray">免费调用</StatusBadge>
                    )}
                  </div>
                </Surface>

                <Surface tone="plain" radius="md" border="hairline" padding="md" className="space-y-1.5">
                  <Text as="p" size="label" weight="medium">
                    结构化结果摘要
                  </Text>
                  <Text as="p" size="body" tone="muted">
                    {result.ok
                      ? `已生成${result.dryRun ? '模拟预览' : '上游响应摘要'}（${result.responseBytes} 字节${result.responseTruncated ? '，已截断脱敏' : ''}）。`
                      : '上游返回异常，请展开下方原始脱敏响应排障。'}
                  </Text>
                </Surface>

                <Accordion
                  type="single"
                  collapsible
                  items={[
                    {
                      value: 'raw-response',
                      title: '查看脱敏原始响应',
                      content: (
                        <Surface tone="subtle" radius="sm" padding="sm" className="overflow-x-auto">
                          <Text as="span" size="label" mono className="whitespace-pre-wrap break-all">
                            {result.responsePreview || '（空响应）'}
                          </Text>
                        </Surface>
                      ),
                    },
                  ]}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}
