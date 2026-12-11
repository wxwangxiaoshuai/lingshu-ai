import { Button, FormField, SelectInput, Switch, Text, Textarea, TextInput } from '@lingshu/ui';
import { useEffect, useState } from 'react';

interface JsonSchemaProperty {
  readonly type?: string;
  readonly title?: string;
  readonly description?: string;
  readonly enum?: readonly string[];
  readonly default?: unknown;
  readonly items?: { readonly type?: string };
}

export interface SchemaArgsFormProps {
  readonly schema: Record<string, unknown>;
  readonly value: Record<string, unknown>;
  readonly onChange: (next: Record<string, unknown>) => void;
}

/** 根据 JSON Schema 生成轻量示例入参 */
export function buildSampleArgsFromSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchemaProperty>;
  const out: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(properties)) {
    if (prop.default !== undefined) {
      out[key] = prop.default;
    } else if (Array.isArray(prop.enum) && prop.enum.length > 0) {
      out[key] = prop.enum[0];
    } else if (prop.type === 'number' || prop.type === 'integer') {
      out[key] = 1;
    } else if (prop.type === 'boolean') {
      out[key] = true;
    } else if (prop.type === 'array') {
      out[key] = ['示例项'];
    } else if (prop.type === 'object') {
      out[key] = {};
    } else {
      out[key] = `示例_${key}`;
    }
  }
  return out;
}

/** 管理端沙箱轻量通用 Schema 表单生成器（支持扁平字段 + 复杂嵌套自动降级 + JSON 模式切换） */
export function SchemaArgsForm({ schema, value, onChange }: SchemaArgsFormProps) {
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonDraft, setJsonDraft] = useState(() => JSON.stringify(value, null, 2));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | null>>({});

  useEffect(() => {
    setJsonDraft(JSON.stringify(value, null, 2));
    setJsonError(null);
    setFieldDrafts({});
    setFieldErrors({});
  }, [schema]);

  const properties = (schema.properties ?? {}) as Record<string, JsonSchemaProperty>;
  const requiredSet = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const entries = Object.entries(properties);

  const handleFillSample = () => {
    const sample = buildSampleArgsFromSchema(schema);
    onChange(sample);
    setJsonDraft(JSON.stringify(sample, null, 2));
    setJsonError(null);
    setFieldDrafts({});
    setFieldErrors({});
  };

  const toggleJsonMode = () => {
    if (!jsonMode) {
      setJsonDraft(JSON.stringify(value, null, 2));
      setJsonError(null);
      setJsonMode(true);
    } else {
      try {
        const parsed = JSON.parse(jsonDraft || '{}') as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setJsonError('参数必须是合法的 JSON 对象');
          return;
        }
        onChange(parsed);
        setJsonError(null);
        setFieldDrafts({});
        setFieldErrors({});
        setJsonMode(false);
      } catch {
        setJsonError('JSON 格式无效，请检查语法');
      }
    }
  };

  const handleNestedFieldChange = (key: string, expectedType: 'array' | 'object', raw: string) => {
    setFieldDrafts((prev) => ({ ...prev, [key]: raw }));
    if (raw.trim() === '') {
      setFieldErrors((prev) => ({ ...prev, [key]: null }));
      onChange({ ...value, [key]: undefined });
      return;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const valid =
        expectedType === 'array'
          ? Array.isArray(parsed)
          : parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
      if (!valid) {
        setFieldErrors((prev) => ({
          ...prev,
          [key]: expectedType === 'array' ? '请输入合法的 JSON 数组' : '请输入合法的 JSON 对象',
        }));
        return;
      }
      setFieldErrors((prev) => ({ ...prev, [key]: null }));
      onChange({ ...value, [key]: parsed });
    } catch {
      setFieldErrors((prev) => ({ ...prev, [key]: 'JSON 格式无效，请检查语法' }));
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text as="span" size="label" weight="medium">
          工具入参
        </Text>
        <div className="flex items-center gap-2">
          <Button type="button" variant="text" size="sm" onClick={handleFillSample}>
            填入示例
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={toggleJsonMode}>
            {jsonMode ? '切换可视化表单' : 'JSON 模式'}
          </Button>
        </div>
      </div>

      {jsonMode || entries.length === 0 ? (
        <FormField label="参数 JSON 对象" error={jsonError ?? undefined}>
          {(control) => (
            <Textarea
              {...control}
              rows={8}
              value={jsonDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setJsonDraft(raw);
                try {
                  const parsed = JSON.parse(raw || '{}') as Record<string, unknown>;
                  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    onChange(parsed);
                    setJsonError(null);
                  } else {
                    setJsonError('参数必须是合法的 JSON 对象');
                  }
                } catch {
                  setJsonError('JSON 格式无效');
                }
              }}
              placeholder="{}"
            />
          )}
        </FormField>
      ) : (
        <div className="space-y-3">
          {entries.map(([key, prop]) => {
            const label = `${prop.title || key}${requiredSet.has(key) ? ' *' : ''}`;
            const curVal = value[key];

            if (Array.isArray(prop.enum) && prop.enum.length > 0) {
              return (
                <FormField key={key} label={label} description={prop.description}>
                  {() => (
                    <SelectInput
                      value={typeof curVal === 'string' ? curVal : ''}
                      onValueChange={(v) => onChange({ ...value, [key]: v })}
                      options={prop.enum!.map((opt) => ({ value: String(opt), label: String(opt) }))}
                    />
                  )}
                </FormField>
              );
            }

            if (prop.type === 'boolean') {
              return (
                <div key={key} className="flex items-center justify-between gap-2">
                  <Text as="span" size="label">
                    {label}
                  </Text>
                  <Switch
                    checked={Boolean(curVal)}
                    aria-label={label}
                    onCheckedChange={(checked) => onChange({ ...value, [key]: checked })}
                  />
                </div>
              );
            }

            if (prop.type === 'number' || prop.type === 'integer') {
              return (
                <FormField key={key} label={label} description={prop.description}>
                  {(control) => (
                    <TextInput
                      {...control}
                      type="number"
                      value={curVal === undefined ? '' : String(curVal)}
                      onChange={(e) => {
                        const raw = e.target.value;
                        onChange({
                          ...value,
                          [key]: raw === '' ? undefined : Number(raw),
                        });
                      }}
                    />
                  )}
                </FormField>
              );
            }

            if (prop.type === 'array' || prop.type === 'object') {
              const expectedType = prop.type;
              const draft = fieldDrafts[key] ?? (curVal === undefined ? '' : JSON.stringify(curVal));
              return (
                <FormField
                  key={key}
                  label={`${label}（JSON）`}
                  description={prop.description}
                  error={fieldErrors[key] ?? undefined}
                >
                  {(control) => (
                    <Textarea
                      {...control}
                      rows={3}
                      value={draft}
                      onChange={(e) => handleNestedFieldChange(key, expectedType, e.target.value)}
                    />
                  )}
                </FormField>
              );
            }

            return (
              <FormField key={key} label={label} description={prop.description}>
                {(control) => (
                  <TextInput
                    {...control}
                    value={curVal === undefined ? '' : String(curVal)}
                    onChange={(e) => onChange({ ...value, [key]: e.target.value })}
                    placeholder={prop.description || `请输入 ${key}`}
                  />
                )}
              </FormField>
            );
          })}
        </div>
      )}
    </div>
  );
}
