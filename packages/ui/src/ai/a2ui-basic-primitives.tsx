import type { A2UIComponentNode, A2UISemanticTone } from '@lingshu/shared';
import { useState, type ReactNode } from 'react';
import { InlineCallout } from '../banner.js';
import { Checkbox } from '../checkbox.js';
import { TextInput } from '../form-field.js';
import { SelectInput } from '../select.js';
import { Tabs } from '../tabs.js';
import { StatusBadge } from '../tag.js';
import { cn } from '../utils/cn.js';
import { LiquidActionButton } from './liquid-action-button.js';

const FORBIDDEN_POINTER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** RFC 6901 JSON Pointer 解析器（防御原型链属性读取） */
export function resolveJsonPointer(dataModel: Record<string, unknown>, pointer: string): unknown {
  if (!pointer || pointer === '/') return dataModel;
  const segments = pointer
    .replace(/^\//, '')
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur: unknown = dataModel;
  for (const seg of segments) {
    if (FORBIDDEN_POINTER_KEYS.has(seg)) return undefined;
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

export function resolveBindableString(val: unknown, dataModel: Record<string, unknown>): string {
  if (typeof val === 'string') return val;
  if (val && typeof val === 'object' && typeof (val as { path?: unknown }).path === 'string') {
    const resolved = resolveJsonPointer(dataModel, (val as { path: string }).path);
    return resolved === undefined || resolved === null ? '' : String(resolved);
  }
  return '';
}

export function resolveBindableBoolean(val: unknown, dataModel: Record<string, unknown>): boolean {
  if (typeof val === 'boolean') return val;
  if (val && typeof val === 'object' && typeof (val as { path?: unknown }).path === 'string') {
    return Boolean(resolveJsonPointer(dataModel, (val as { path: string }).path));
  }
  return false;
}

const GAP_MAP: Record<string, string> = {
  xs: 'gap-1.5',
  sm: 'gap-2.5',
  md: 'gap-3.5',
  lg: 'gap-5',
};

const TONE_TEXT_MAP: Record<A2UISemanticTone, string> = {
  brand: 'text-brand',
  neutral: 'text-content',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

function mapToneToTagTone(tone?: string): 'gray' | 'blue' | 'green' | 'orange' | 'red' {
  if (tone === 'brand') return 'blue';
  if (tone === 'success') return 'green';
  if (tone === 'warning') return 'orange';
  if (tone === 'danger') return 'red';
  return 'gray';
}

function mapToneToCalloutTone(tone?: string): 'info' | 'success' | 'warn' | 'error' {
  if (tone === 'success') return 'success';
  if (tone === 'warning') return 'warn';
  if (tone === 'danger') return 'error';
  return 'info';
}

export interface BasicTreeRenderProps {
  readonly rootId: string;
  readonly components: ReadonlyMap<string, A2UIComponentNode>;
  readonly dataModel: Record<string, unknown>;
}

/** 渲染 lingshu.basic 全部 16 个受控液态原语（带受控表单采集与 JSON Pointer 数据绑定） */
export function A2UIBasicTreeRenderer({ rootId, components, dataModel }: BasicTreeRenderProps) {
  const [formValues, setFormValues] = useState<Record<string, string | boolean>>({});
  const [tabValues, setTabValues] = useState<Record<string, string>>({});

  function renderNode(nodeId: string, depth: number): ReactNode {
    if (depth > 8) return null;
    const node = components.get(nodeId);
    if (!node) return null;
    const props = node.props;
    const childNodes = (node.children ?? []).map((cid) => (
      <div key={cid} className="min-w-0">
        {renderNode(cid, depth + 1)}
      </div>
    ));

    switch (node.component) {
      case 'Column':
        return <div className={cn('flex flex-col', GAP_MAP[String(props.gap ?? 'sm')] ?? 'gap-2.5')}>{childNodes}</div>;
      case 'Row':
        return (
          <div
            className={cn(
              'flex items-center',
              props.wrap !== false && 'flex-wrap',
              GAP_MAP[String(props.gap ?? 'sm')] ?? 'gap-2.5',
            )}
          >
            {childNodes}
          </div>
        );
      case 'Card': {
        const title = resolveBindableString(props.title, dataModel);
        return (
          <div className="space-y-2.5 border-t border-hairline pt-3 first:border-t-0 first:pt-0">
            {title ? <div className="text-body font-semibold text-content">{title}</div> : null}
            {childNodes}
          </div>
        );
      }
      case 'Divider': {
        const label = typeof props.label === 'string' ? props.label : '';
        return label ? (
          <div className="flex items-center gap-2 py-1 text-label text-content-subtle">
            <span className="h-px flex-1 bg-hairline" />
            <span>{label}</span>
            <span className="h-px flex-1 bg-hairline" />
          </div>
        ) : (
          <hr className="border-t border-hairline" />
        );
      }
      case 'Tabs': {
        const items = Array.isArray(props.items)
          ? (props.items as Array<{ label: string; value: string }>)
          : [];
        const active =
          tabValues[node.id] ?? resolveBindableString(props.activeTab, dataModel) ?? items[0]?.value ?? '';
        return (
          <Tabs
            ariaLabel="选项切换"
            value={active}
            onChange={(v) => setTabValues((prev) => ({ ...prev, [node.id]: v }))}
            items={items.map((it) => ({ value: it.value, label: it.label }))}
          />
        );
      }
      case 'Text': {
        const text = resolveBindableString(props.text, dataModel);
        const tone = (props.tone as A2UISemanticTone | undefined) ?? 'neutral';
        return (
          <p className={cn('text-body leading-relaxed', props.muted ? 'text-content-muted' : TONE_TEXT_MAP[tone])}>
            {text}
          </p>
        );
      }
      case 'Heading': {
        const text = resolveBindableString(props.text, dataModel);
        const level = props.level === 'h2' ? 'text-section' : 'text-body';
        return <h4 className={cn('font-semibold text-content', level)}>{text}</h4>;
      }
      case 'Badge': {
        const label = resolveBindableString(props.label, dataModel);
        return <StatusBadge tone={mapToneToTagTone(String(props.tone ?? 'neutral'))}>{label}</StatusBadge>;
      }
      case 'Metric': {
        const label = resolveBindableString(props.label, dataModel);
        const value = resolveBindableString(props.value, dataModel);
        const delta = resolveBindableString(props.delta, dataModel);
        return (
          <div className="rounded-lg border border-hairline bg-surface-subtle/40 px-3 py-2.5">
            <div className="text-label text-content-muted">{label}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono text-section font-semibold tabular-nums text-content">{value}</span>
              {delta ? <span className="font-mono text-label tabular-nums text-content-muted">{delta}</span> : null}
            </div>
          </div>
        );
      }
      case 'Table': {
        const cols = Array.isArray(props.columns) ? (props.columns as Array<{ key: string; label: string }>) : [];
        const rawRows =
          Array.isArray(props.rows)
            ? props.rows
            : props.rows && typeof props.rows === 'object' && 'path' in props.rows
              ? resolveJsonPointer(dataModel, String((props.rows as { path: string }).path))
              : [];
        const rows = Array.isArray(rawRows) ? (rawRows as Record<string, unknown>[]) : [];
        return (
          <div className="overflow-x-auto rounded-md border border-hairline bg-surface">
            <table className="w-full border-collapse text-left text-label">
              <thead className="bg-surface">
                <tr>
                  {cols.map((c) => (
                    <th key={c.key} className="border-b border-outline px-3 py-2.5 font-semibold text-content whitespace-nowrap">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-b border-hairline last:border-b-0">
                    {cols.map((c) => (
                      <td key={c.key} className="px-3 py-2 text-content">
                        {String(r[c.key] ?? '—')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case 'List': {
        const rawItems =
          Array.isArray(props.items)
            ? props.items
            : props.items && typeof props.items === 'object' && 'path' in props.items
              ? resolveJsonPointer(dataModel, String((props.items as { path: string }).path))
              : [];
        const items = Array.isArray(rawItems) ? rawItems.map(String) : [];
        const Tag = props.ordered ? 'ol' : 'ul';
        return (
          <Tag className={cn('space-y-1 pl-5 text-body text-content', props.ordered ? 'list-decimal' : 'list-disc')}>
            {items.map((it, idx) => (
              <li key={idx}>{it}</li>
            ))}
          </Tag>
        );
      }
      case 'Callout': {
        const title = resolveBindableString(props.title, dataModel);
        const message = resolveBindableString(props.message, dataModel);
        return (
          <InlineCallout tone={mapToneToCalloutTone(String(props.tone ?? 'neutral'))}>
            {title ? <strong className="mr-1.5 font-semibold">{title}</strong> : null}
            {message}
          </InlineCallout>
        );
      }
      case 'Button': {
        const label = resolveBindableString(props.label, dataModel) || '继续';
        const actionName = String(props.actionName ?? '');
        const disabled = resolveBindableBoolean(props.disabled, dataModel);
        const variant = props.tone === 'brand' ? 'primary' : props.tone === 'danger' ? 'danger' : 'secondary';
        return (
          <LiquidActionButton
            componentId={node.id}
            label={label}
            variant={variant}
            disabled={disabled}
            action={{
              kind: 'AGENT_CONTINUE',
              actionName,
              readableIntent: label,
              collectForm: true,
              formValues: { ...formValues },
            }}
          />
        );
      }
      case 'TextField': {
        const name = String(props.name ?? node.id);
        const label = String(props.label ?? name);
        const initial = resolveBindableString(props.value, dataModel);
        const cur = typeof formValues[name] === 'string' ? (formValues[name] as string) : initial;
        return (
          <div className="space-y-1">
            <label htmlFor={`a2ui_${node.id}`} className="block text-label font-medium text-content">
              {label}
            </label>
            <TextInput
              id={`a2ui_${node.id}`}
              value={cur}
              placeholder={typeof props.placeholder === 'string' ? props.placeholder : undefined}
              onChange={(e) => setFormValues((prev) => ({ ...prev, [name]: e.target.value }))}
            />
          </div>
        );
      }
      case 'Select': {
        const name = String(props.name ?? node.id);
        const label = String(props.label ?? name);
        const initial = resolveBindableString(props.value, dataModel);
        const options = Array.isArray(props.options)
          ? (props.options as Array<{ label: string; value: string }>)
          : [];
        const cur = typeof formValues[name] === 'string' ? (formValues[name] as string) : initial;
        const selectId = `a2ui_select_${node.id}`;
        return (
          <div className="space-y-1">
            <label htmlFor={selectId} className="block text-label font-medium text-content">
              {label}
            </label>
            <SelectInput
              id={selectId}
              aria-label={label}
              value={cur}
              options={options}
              onValueChange={(val) => setFormValues((prev) => ({ ...prev, [name]: val }))}
            />
          </div>
        );
      }
      case 'Checkbox': {
        const name = String(props.name ?? node.id);
        const label = String(props.label ?? name);
        const initial = resolveBindableBoolean(props.checked, dataModel);
        const cur = typeof formValues[name] === 'boolean' ? (formValues[name] as boolean) : initial;
        return (
          <Checkbox
            checked={cur}
            onCheckedChange={(checked) => setFormValues((prev) => ({ ...prev, [name]: checked === true }))}
            label={label}
          />
        );
      }
      default:
        return null;
    }
  }

  return <>{renderNode(rootId, 0)}</>;
}
