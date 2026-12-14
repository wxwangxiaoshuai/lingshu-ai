import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from './utils/cn.js';

export interface AccordionItemData {
  readonly value: string;
  readonly title: ReactNode;
  readonly meta?: ReactNode;
  readonly content: ReactNode;
  readonly disabled?: boolean;
}

export interface AccordionProps {
  /** single：同时仅展开一项；multiple：允许多项同时展开 */
  readonly type?: 'single' | 'multiple';
  /** type='single' 时是否允许收起全部项（默认 true） */
  readonly collapsible?: boolean;
  readonly showActionLabel?: boolean;
  readonly items: readonly AccordionItemData[];
  /** 受控展开值（统一使用字符串数组，兼容 single 与 multiple） */
  readonly value?: readonly string[];
  readonly defaultValue?: readonly string[];
  readonly onValueChange?: (next: string[]) => void;
  readonly className?: string;
}

/**
 * L2 折叠面板（WAI-ARIA Accordion）：
 * - 项间采用水平 hairline 分隔，零颜色字面量，展开动效 <= 300ms 且尊重 prefers-reduced-motion
 * - 完整键盘交互：ArrowUp / ArrowDown / Home / End 移动焦点，Enter / Space 切换展开态
 */
export function Accordion({
  type = 'multiple',
  collapsible = true,
  showActionLabel = false,
  items,
  value,
  defaultValue,
  onValueChange,
  className,
}: AccordionProps) {
  const baseId = useId();
  const [innerValue, setInnerValue] = useState<string[]>(() => [...(defaultValue ?? [])]);
  const triggerRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const openValues = value ?? innerValue;

  function toggleItem(itemValue: string) {
    const isOpen = openValues.includes(itemValue);
    let next: string[];
    if (type === 'single') {
      if (isOpen) {
        next = collapsible ? [] : [itemValue];
      } else {
        next = [itemValue];
      }
    } else {
      next = isOpen ? openValues.filter((v) => v !== itemValue) : [...openValues, itemValue];
    }
    if (value === undefined) {
      setInnerValue(next);
    }
    onValueChange?.(next);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    const enabledIndices = items
      .map((item, idx) => (item.disabled ? -1 : idx))
      .filter((idx) => idx >= 0);
    if (enabledIndices.length === 0) return;

    const pos = enabledIndices.indexOf(currentIndex);
    let targetIndex: number | null = null;
    if (e.key === 'ArrowDown') {
      targetIndex = enabledIndices[(pos + 1) % enabledIndices.length]!;
    } else if (e.key === 'ArrowUp') {
      targetIndex = enabledIndices[(pos - 1 + enabledIndices.length) % enabledIndices.length]!;
    } else if (e.key === 'Home') {
      targetIndex = enabledIndices[0]!;
    } else if (e.key === 'End') {
      targetIndex = enabledIndices[enabledIndices.length - 1]!;
    }
    if (targetIndex !== null) {
      e.preventDefault();
      triggerRefs.current[targetIndex]?.focus();
    }
  }

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {items.map((item, index) => {
        const isOpen = openValues.includes(item.value);
        const triggerId = `${baseId}-trigger-${index}`;
        const panelId = `${baseId}-panel-${index}`;
        return (
          <div
            key={item.value}
            className={cn(
              'overflow-hidden rounded-md border border-outline transition-colors duration-200 motion-reduce:transition-none',
              isOpen ? 'border-brand/25 bg-surface' : 'bg-surface-subtle/70',
            )}
          >
            <button
              ref={(el) => {
                triggerRefs.current[index] = el;
              }}
              id={triggerId}
              type="button"
              disabled={item.disabled}
              aria-expanded={isOpen}
              aria-controls={panelId}
              onClick={() => toggleItem(item.value)}
              onKeyDown={(e) => handleKeyDown(e, index)}
              className={cn(
                'flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left text-body font-semibold transition-colors duration-200 motion-reduce:transition-none',
                isOpen ? 'text-brand' : 'text-brand/90',
                'hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand',
                item.disabled &&
                  'cursor-not-allowed text-content-disabled hover:bg-transparent hover:text-content-disabled',
              )}
            >
              <span className={cn('min-w-0 flex-1', showActionLabel ? 'break-words' : 'truncate')}>{item.title}</span>
              <span className="flex shrink-0 items-center gap-2">
                {item.meta ? (
                  <span className="text-caption font-normal text-content-muted">{item.meta}</span>
                ) : null}
                {showActionLabel && (
                  <span aria-hidden="true" className="text-label font-medium">
                    {isOpen ? '收起' : '展开'}
                  </span>
                )}
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex size-6 items-center justify-center rounded-sm border border-brand/20 bg-surface text-brand',
                    isOpen && 'bg-brand/10',
                  )}
                >
                  <ChevronDown
                    className={cn(
                      'size-3.5 transition-transform duration-200 motion-reduce:transition-none',
                      isOpen && 'rotate-180',
                    )}
                  />
                </span>
              </span>
            </button>
            <div
              id={panelId}
              role="region"
              aria-labelledby={triggerId}
              hidden={!isOpen}
              className="border-t border-hairline px-3.5 pb-3.5 pt-2 text-body text-content-muted"
            >
              {isOpen ? item.content : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
