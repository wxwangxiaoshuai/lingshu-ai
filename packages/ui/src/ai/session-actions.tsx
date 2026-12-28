import type { AgentSessionVisibility } from '@lingshu/shared';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Archive, Check, Ellipsis, LockKeyhole, Pencil, RotateCcw, Store, Trash2, Users } from 'lucide-react';
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '../dropdown-menu.js';

export interface SessionActionsProps {
  title: string;
  archived?: boolean;
  running?: boolean;
  /** 画布标题栏用「会话选项」；会话列表默认「管理会话 {title}」 */
  triggerLabel?: string;
  visibility: AgentSessionVisibility;
  options: readonly { value: AgentSessionVisibility; label: string }[];
  onVisibility: (value: AgentSessionVisibility) => void;
  onRename: () => void;
  onArchive: () => void;
  onDelete: () => void;
}

function VisibilityGroup({ visibility, options, onVisibility }: SessionActionsProps) {
  return (
    <Menu.RadioGroup aria-label="可见范围" value={visibility} onValueChange={(value) => {
      const selected = options.find((item) => item.value === value);
      if (selected && selected.value !== visibility) onVisibility(selected.value);
    }}>
      <Menu.Label className="px-2.5 pb-1 pt-0.5 text-workbench-meta text-content-subtle">可见范围</Menu.Label>
      {options.map(({ value, label }) => {
        const Icon = value === 'PRIVATE' ? LockKeyhole : value === 'STORE_SHARED' ? Store : Users;
        return (
          <Menu.RadioItem key={value} value={value}
            className="flex cursor-pointer select-none items-center gap-2.5 px-2.5 outline-none data-[highlighted]:bg-surface-hover data-[state=checked]:text-brand-action">
            <Icon strokeWidth={1.75} aria-hidden="true" />
            {label}
            <Menu.ItemIndicator className="ml-auto"><Check strokeWidth={1.75} aria-hidden="true" /></Menu.ItemIndicator>
          </Menu.RadioItem>
        );
      })}
    </Menu.RadioGroup>
  );
}

/** 会话行只保留一个触发点，菜单打开后由 Radix 保持焦点与选中语义。 */
export function SessionActions(props: SessionActionsProps) {
  const ArchiveIcon = props.archived ? RotateCcw : Archive;
  return (
    <Menu.Root>
      <Menu.Trigger type="button" aria-label={props.triggerLabel ?? `管理会话 ${props.title}`}
        className="inline-flex size-7 items-center justify-center rounded-md text-content-muted outline-none transition-colors hover:bg-brand/10 hover:text-brand-action focus-visible:ring-2 focus-visible:ring-focus data-[state=open]:bg-brand/10 data-[state=open]:text-brand-action pointer-coarse:size-11">
        <Ellipsis className="size-4" strokeWidth={2.5} aria-hidden="true" />
      </Menu.Trigger>
      <DropdownMenuContent align="start" side="right" sideOffset={8} collisionPadding={10}
        className="w-44 rounded-xl p-1.5 text-body [&_svg]:size-4 [&_svg]:shrink-0 [&_[role^=menuitem]]:h-9 [&_[role^=menuitem]]:gap-2.5 [&_[role^=menuitem]]:rounded-md [&_[role^=menuitem]]:font-normal pointer-coarse:[&_[role^=menuitem]]:h-11">
        <DropdownMenuItem className="text-body" onSelect={props.onRename}>
          <Pencil strokeWidth={1.75} aria-hidden="true" />重命名
        </DropdownMenuItem>
        <DropdownMenuItem className="text-body" onSelect={props.onArchive}>
          <ArchiveIcon strokeWidth={1.75} aria-hidden="true" />{props.archived ? '恢复会话' : '归档会话'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <VisibilityGroup {...props} />
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-body" tone="danger" disabled={props.running} onSelect={props.onDelete}>
          <Trash2 strokeWidth={1.75} aria-hidden="true" />删除会话
        </DropdownMenuItem>
      </DropdownMenuContent>
    </Menu.Root>
  );
}
