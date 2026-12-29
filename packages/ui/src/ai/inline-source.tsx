import * as Popover from '@radix-ui/react-popover';
import { isSafeExternalHttpUrl } from '@lingshu/shared';
import { BookOpen, Building2, ExternalLink, Gavel, Globe, Scale, ShieldAlert, X } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '../button.js';
import type { InlineCitationEntry } from './ai-markdown.js';

type Inspect = (key: string) => void;
const SourceContext = createContext<{
  active: string;
  select: (id: string) => void;
  inspect?: Inspect | undefined;
} | null>(null);

// 只保留触发点，不缓存摘录。流式更新撤回权限时立即使用最新条目的不可用原因。
export function SourceScope({ children, inspect }: { children: ReactNode; inspect?: Inspect | undefined }) {
  const [active, select] = useState('');
  return <SourceContext.Provider value={{ active, select, inspect }}>{children}</SourceContext.Provider>;
}

function resolveSourcePresentation(kind: InlineCitationEntry['kind']) {
  switch (kind) {
    case 'web':
      return { Icon: Globe, label: '联网搜索' };
    case 'law':
      return { Icon: Scale, label: '现行法规' };
    case 'case':
      return { Icon: Gavel, label: '裁判类案' };
    case 'penalty':
      return { Icon: ShieldAlert, label: '市监罚单' };
    case 'company':
      return { Icon: Building2, label: '企业风控' };
    default:
      return { Icon: BookOpen, label: '知识库' };
  }
}

function SourceDetail({ entry, inspect }: { entry: InlineCitationEntry; inspect?: Inspect | undefined }) {
  const web = entry.kind === 'web';
  const { Icon, label } = resolveSourcePresentation(entry.kind);
  return (
    <>
      <div className="flex items-center gap-1.5 text-label">
        <Icon size={14} aria-hidden="true" />
        {label}
        {entry.verifiedEffective && (
          <span className="legal-effective-pill">现行有效 ✓</span>
        )}
        <Popover.Close asChild>
          <Button variant="ghost" size="sm" aria-label="收起引用摘录" className="ml-auto px-1.5">
            <X size={15} aria-hidden="true" />
          </Button>
        </Popover.Close>
      </div>
      <h3>{entry.title}</h3>
      {entry.meta && <small>{entry.meta}</small>}
      <p>{entry.unavailableReason || entry.snippet}</p>
      {!entry.unavailableReason && !web && inspect && (
        <Popover.Close asChild>
          <Button variant="text" size="sm" onClick={() => inspect(entry.key)}>查看完整内容</Button>
        </Popover.Close>
      )}
      {!entry.unavailableReason && web && entry.url && isSafeExternalHttpUrl(entry.url) && (
        <a href={entry.url} rel="noopener noreferrer" target="_blank" className="inline-flex items-center gap-1">
          打开原文来源 <ExternalLink size={13} aria-hidden="true" />
        </a>
      )}
    </>
  );
}

export function InlineSource({ entry, selected, onSelect }: {
  entry: InlineCitationEntry;
  selected: boolean;
  onSelect?: ((item: InlineCitationEntry) => void) | undefined;
}) {
  const scope = useContext(SourceContext);
  const id = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pinned = useRef(false);
  const open = scope ? scope.active === id : selected;
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => {
    if (!open) pinned.current = false;
    return cancel;
  }, [open]);
  const enter = () => { cancel(); scope?.select(id); };
  const leave = () => {
    cancel();
    if (!pinned.current && open) timer.current = setTimeout(() => scope?.select(''), 180);
  };
  const { Icon } = resolveSourcePresentation(entry.kind);
  return (
    <Popover.Root open={open} onOpenChange={(value) => {
      cancel();
      if (!scope) return onSelect?.(entry);
      pinned.current = value || !pinned.current;
      scope.select(pinned.current ? id : '');
    }}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={`查看来源：${entry.title}`} data-source={entry.kind}
          className="workbench-cite-pill cursor-pointer focus-visible:outline-2 focus-visible:outline-focus"
          onPointerEnter={(e) => { if (e.pointerType === 'mouse') enter(); }}
          onPointerLeave={leave} onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) enter(); }}
          onBlur={leave}>
          <Icon size={13} strokeWidth={1.8} aria-hidden="true" />
          <span className="max-w-28 truncate">{entry.shortLabel}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={7} collisionPadding={12}
          className="workbench-source-preview" data-source={entry.kind} aria-label={`引用摘录：${entry.title}`}
          onPointerEnter={cancel} onPointerLeave={leave} onFocus={cancel} onClickCapture={() => { pinned.current = true; }}
          onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={() => { pinned.current = true; }}
          onInteractOutside={() => { pinned.current = true; }}>
          <SourceDetail entry={entry} inspect={scope?.inspect} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
