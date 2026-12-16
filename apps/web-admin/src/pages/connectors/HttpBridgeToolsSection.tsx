import type { ConnectorToolSnapshot } from '@lingshu/shared';
import {
  Button,
  FormField,
  InlineCallout,
  SegmentedControl,
  Text,
  Textarea,
  toast,
} from '@lingshu/ui';
import { useState } from 'react';
import { adminCapabilityApi } from '../../api/capability-api';

type HttpImportMode = 'curl' | 'openapi';

interface HttpBridgeToolsSectionProps {
  readonly onToolsParsed: (tools: readonly ConnectorToolSnapshot[]) => void;
}

/** 管理端 HTTP 接口桥接导入区（粘贴 cURL 或 OpenAPI 3.x JSON 解析为工具快照） */
export function HttpBridgeToolsSection({ onToolsParsed }: HttpBridgeToolsSectionProps) {
  const [importMode, setImportMode] = useState<HttpImportMode>('curl');
  const [rawSource, setRawSource] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  const handleParse = async () => {
    setParseError(null);
    if (!rawSource.trim()) {
      setParseError(importMode === 'curl' ? '请先粘贴 cURL 命令。' : '请先粘贴 OpenAPI 3.x JSON 内容。');
      return;
    }
    setParsing(true);
    try {
      let payload: { readonly mode: 'curl'; readonly curl: string } | { readonly mode: 'openapi'; readonly openApiSpec: unknown };
      if (importMode === 'curl') {
        payload = { mode: 'curl', curl: rawSource.trim() };
      } else {
        try {
          payload = { mode: 'openapi', openApiSpec: JSON.parse(rawSource.trim()) as unknown };
        } catch {
          setParseError('OpenAPI JSON 格式有误，请检查引号、逗号与括号后重试。');
          return;
        }
      }
      const res = await adminCapabilityApi.parseHttp(payload);
      if (res.tools.length === 0) {
        setParseError('未解析出可用接口，请检查输入格式。');
        return;
      }
      const snapshots: ConnectorToolSnapshot[] = res.tools.map((item) => ({
        rawToolName: item.rawToolName,
        namespacedToolName: '',
        displayName: item.displayName || item.rawToolName,
        description: item.description || item.rawToolName,
        inputJsonSchema: item.inputJsonSchema,
        isWriteExternal: item.isWriteExternal,
        hitlLevel: item.hitlLevel,
        inferenceSource: item.inferenceSource,
        meterKey: null,
        httpSpec: item.httpSpec,
      }));
      onToolsParsed(snapshots);
      setRawSource('');
      toast.success(`已解析导入 ${snapshots.length} 个 HTTP 接口`);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : '解析失败，请检查 cURL 或 OpenAPI 格式');
    } finally {
      setParsing(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text as="h3" size="label" weight="semibold">
          导入 HTTP 接口定义
        </Text>
        <SegmentedControl
          aria-label="HTTP 接口导入方式"
          size="sm"
          value={importMode}
          onValueChange={(v) => {
            setImportMode(v as HttpImportMode);
            setParseError(null);
          }}
          options={[
            { value: 'curl', label: '粘贴 cURL' },
            { value: 'openapi', label: 'OpenAPI JSON' },
          ]}
        />
      </div>

      {parseError ? <InlineCallout tone="error">{parseError}</InlineCallout> : null}

      <FormField
        id="admin-conn-http-source"
        label={importMode === 'curl' ? 'cURL 命令' : 'OpenAPI 3.x JSON 文档'}
        description={
          importMode === 'curl'
            ? '支持 {{param}} 路径/查询/请求体占位符，鉴权头会在解析时自动剥离并改由凭证库注入。'
            : '粘贴 OpenAPI 3.x JSON，系统将自动提取所有路径接口并生成入参 Schema。'
        }
      >
        {(control) => (
          <Textarea
            {...control}
            rows={4}
            spellCheck={false}
            value={rawSource}
            onChange={(e) => setRawSource(e.target.value)}
            placeholder={
              importMode === 'curl'
                ? 'curl -X GET "https://api.example.com/v1/company?name={{companyName}}"'
                : '{"openapi":"3.0.3","servers":[{"url":"https://api.example.com"}],"paths":{...}}'
            }
          />
        )}
      </FormField>

      <div className="flex justify-end">
        <Button type="button" variant="secondary" size="sm" loading={parsing} onClick={() => void handleParse()}>
          {parsing ? '解析中…' : '解析并加入接口列表'}
        </Button>
      </div>
    </div>
  );
}
