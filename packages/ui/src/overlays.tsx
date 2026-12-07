import * as PopoverPrimitive from '@radix-ui/react-popover';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ReactNode } from 'react';

export function TooltipProvider(props: { children: ReactNode; delayDuration?: number }) {
  return (
    <TooltipPrimitive.Provider delayDuration={props.delayDuration ?? 200}>
      {props.children}
    </TooltipPrimitive.Provider>
  );
}

export function Tooltip(props: {
  content: ReactNode;
  children: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  disabled?: boolean;
}) {
  if (props.disabled) {
    return <>{props.children}</>;
  }

  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{props.children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={props.side ?? 'right'}
          sideOffset={8}
          className="z-50 max-w-72 whitespace-normal rounded-md border border-hairline bg-surface px-2.5 py-1.5 text-label leading-relaxed font-normal text-content shadow-overlay"
        >
          {props.content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export function Popover(props: {
  trigger: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  contentClassName?: string;
  /** 可选触发器悬浮提示：使用 Radix Trigger 组合透传 ref 与 onClick，避免自定义组件吞掉事件 */
  tooltip?: ReactNode;
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
}) {
  const triggerNode = (
    <PopoverPrimitive.Trigger asChild>{props.trigger}</PopoverPrimitive.Trigger>
  );

  const popoverBody = (
    <PopoverPrimitive.Root open={props.open} onOpenChange={props.onOpenChange}>
      {props.tooltip ? (
        <TooltipPrimitive.Trigger asChild>{triggerNode}</TooltipPrimitive.Trigger>
      ) : (
        triggerNode
      )}
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align={props.align ?? 'start'}
          side={props.side ?? 'bottom'}
          sideOffset={6}
          className={`z-50 rounded-lg border border-hairline bg-surface p-2 text-body text-content shadow-overlay ${props.contentClassName ?? ''}`}
        >
          {props.children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );

  if (!props.tooltip) {
    return popoverBody;
  }

  return (
    <TooltipPrimitive.Root>
      {popoverBody}
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={props.tooltipSide ?? 'right'}
          sideOffset={8}
          className="z-50 rounded-md border border-hairline bg-surface px-2.5 py-1.5 text-label font-medium text-content shadow-overlay"
        >
          {props.tooltip}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
