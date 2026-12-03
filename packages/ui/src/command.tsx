import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Command as Cmdk } from 'cmdk';
import { Search } from 'lucide-react';

export interface CommandItemData {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly icon?: ReactNode;
  readonly keywords?: readonly string[];
}

export interface CommandGroupData {
  readonly heading: string;
  readonly items: readonly CommandItemData[];
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** 分组（调用方可把「最近访问」作为第一组传入） */
  readonly groups: readonly CommandGroupData[];
  readonly onSelect: (id: string) => void;
  readonly title?: string;
  readonly placeholder?: string;
  readonly emptyText?: string;
}

const ITEM_CLS =
  'flex h-9 cursor-pointer items-center gap-2 rounded-sm px-2.5 text-body text-content data-[selected=true]:bg-surface-selected data-[selected=true]:text-brand-action';

/** 全局命令面板（⌘K）：基于 cmdk，分组 + 模糊搜索 + 方向键 / 回车选择 */
export function CommandPalette({ open, onOpenChange, groups, onSelect, title = '快速跳转', placeholder = '搜索页面或操作…', emptyText = '没有匹配结果' }: CommandPaletteProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-30 bg-overlay/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[18%] left-1/2 z-40 w-[min(560px,calc(100%_-_2rem))] -translate-x-1/2 overflow-hidden rounded-xl bg-surface shadow-overlay"
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          <Cmdk label={title}>
            <div className="flex items-center gap-2 border-b border-hairline px-4">
              <Search className="size-4 shrink-0 text-content-muted" strokeWidth={1.75} aria-hidden="true" />
              <Cmdk.Input placeholder={placeholder} className="h-12 w-full bg-transparent text-body text-content placeholder:text-content-subtle focus:outline-none" />
            </div>
            <Cmdk.List className="max-h-80 overflow-y-auto p-2">
              <Cmdk.Empty className="py-8 text-center text-body text-content-muted">{emptyText}</Cmdk.Empty>
              {groups.map((group) => (
                <Cmdk.Group
                  key={group.heading}
                  heading={group.heading}
                  className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-label [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-content-subtle"
                >
                  {group.items.map((item) => (
                    <Cmdk.Item
                      key={item.id}
                      value={`${item.label} ${item.id}`}
                      keywords={item.keywords ? [...item.keywords] : undefined}
                      onSelect={() => {
                        onSelect(item.id);
                        onOpenChange(false);
                      }}
                      className={ITEM_CLS}
                    >
                      {item.icon ? <span aria-hidden="true" className="shrink-0 text-content-muted">{item.icon}</span> : null}
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.hint ? <span className="text-label text-content-subtle">{item.hint}</span> : null}
                    </Cmdk.Item>
                  ))}
                </Cmdk.Group>
              ))}
            </Cmdk.List>
          </Cmdk>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
