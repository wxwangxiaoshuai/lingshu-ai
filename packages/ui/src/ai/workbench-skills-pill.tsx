import * as PopoverPrimitive from '@radix-ui/react-popover';
import { Check, Search, X, Zap } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../utils/cn.js';
import type { WorkbenchSkillMenuOption } from './workbench-liquid-menus.js';

export interface WorkbenchSkillsPillProps {
  readonly skills: readonly WorkbenchSkillMenuOption[];
  readonly selectedCodes: readonly string[];
  readonly skillsLoadError?: boolean;
  readonly onSelectSkill: (skillCode: string) => void;
}

/** 输入坞「技能」胶囊：搜索并选用本轮技能，对齐 steward-review 输入工具行。 */
export function WorkbenchSkillsPill({
  skills,
  selectedCodes,
  skillsLoadError = false,
  onSelectSkill,
}: WorkbenchSkillsPillProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const active = selectedCodes.length > 0;

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setQuery('');
      setActiveIndex(0);
    }
  };

  const q = query.trim().toLowerCase();
  const filtered = skills.filter(
    (s) => !q || s.title.toLowerCase().includes(q) || (s.description ?? '').toLowerCase().includes(q),
  );

  const handlePanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (filtered.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      const target = filtered[activeIndex];
      if (target) {
        e.preventDefault();
        onSelectSkill(target.skillCode);
        setOpen(false);
      }
    }
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          aria-label="技能"
          data-active={active ? 'true' : undefined}
          className="workbench-bar-pill focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Zap className="h-3.5 w-3.5" aria-hidden="true" />
          <span>技能</span>
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          aria-label="选择技能"
          onKeyDown={handlePanelKeyDown}
          className="workbench-float-panel z-50 w-[330px] p-1.5"
        >
          <div className="flex items-center justify-between px-2 py-1.5 text-body font-semibold text-content">
            选择技能
            <button
              type="button"
              aria-label="关闭面板"
              onClick={() => setOpen(false)}
              className="grid size-6 place-items-center rounded-full text-content-muted hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-focus"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <label className="mx-1 mb-1.5 flex h-8 items-center gap-2 rounded-md border border-hairline bg-surface px-2.5 text-content-muted focus-within:border-brand">
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <input
              type="search"
              value={query}
              autoComplete="off"
              spellCheck={false}
              aria-label="搜索技能"
              placeholder="搜索技能…"
              onChange={(e) => setQuery(e.target.value)}
              className="w-full bg-transparent text-body text-content placeholder:text-content-subtle focus:outline-none"
            />
          </label>
          <div className="max-h-64 space-y-0.5 overflow-y-auto">
            {filtered.length > 0 ? (
              filtered.map((skill, idx) => {
                const selected = selectedCodes.includes(skill.skillCode);
                const focused = idx === activeIndex;
                return (
                  <button
                    key={skill.skillCode}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      onSelectSkill(skill.skillCode);
                      setOpen(false);
                    }}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-focus',
                      (selected || focused) && 'bg-surface-selected',
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium text-content">{skill.title}</span>
                      {skill.description ? (
                        <span className="mt-0.5 block truncate text-label text-content-muted">{skill.description}</span>
                      ) : null}
                    </span>
                    {selected ? <Check className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" /> : null}
                  </button>
                );
              })
            ) : (
              <p className="px-2 py-4 text-center text-label text-content-muted">
                {skillsLoadError ? '技能列表加载失败，请稍后重试' : '没找到技能，请换个关键词'}
              </p>
            )}
          </div>
          <p className="px-2 py-1.5 text-label text-content-subtle">↑ ↓ 选择　↵ 使用　Esc 关闭</p>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
