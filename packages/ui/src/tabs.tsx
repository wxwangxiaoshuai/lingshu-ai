import type { ReactNode } from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from './utils/cn.js';

export interface UnderlineTabItem<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  /** 提供后由 Tabs 渲染对应面板（与 aria-controls 自动关联） */
  readonly content?: ReactNode;
}

interface TabsProps<T extends string> {
  readonly ariaLabel: string;
  readonly items: readonly UnderlineTabItem<T>[];
  readonly value: T;
  readonly onChange: (next: T) => void;
  /** 渲染在 Tab 列表与面板之间（如网关就绪引导条） */
  readonly beforeContent?: ReactNode;
  readonly className?: string;
  readonly contentClassName?: string;
}

/** 下划线 Tab 切换条（基于 Radix Tabs）：通栏 1px 基线 + 激活态品牌蓝底条；items 带 content 时同时渲染面板 */
export function UnderlineTabs<T extends string>(props: TabsProps<T>) {
  return (
    <TabsPrimitive.Root
      value={props.value}
      onValueChange={(next) => props.onChange(next as T)}
      className={props.className}
    >
      <TabsPrimitive.List aria-label={props.ariaLabel} className="flex shrink-0 items-center gap-6 border-b border-hairline">
        {props.items.map((item) => {
          const active = item.value === props.value;
          return (
            <TabsPrimitive.Trigger
              key={item.value}
              value={item.value}
              className={cn(
                'relative -mb-px pb-2.5 text-body font-medium outline-none transition-colors duration-fast focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                active ? 'text-brand' : 'text-content-muted hover:text-content',
              )}
            >
              {item.label}
              {active ? <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-brand" aria-hidden="true" /> : null}
            </TabsPrimitive.Trigger>
          );
        })}
      </TabsPrimitive.List>
      {props.beforeContent ? <div className="pt-3">{props.beforeContent}</div> : null}
      {props.items.map((item) =>
        item.content === undefined ? null : (
          <TabsPrimitive.Content key={item.value} value={item.value} className={cn('pt-4', props.contentClassName)}>
            {item.content}
          </TabsPrimitive.Content>
        ),
      )}
    </TabsPrimitive.Root>
  );
}

/** 语义别名：新代码使用 Tabs，旧代码的 UnderlineTabs 继续可用 */
export const Tabs = UnderlineTabs;
