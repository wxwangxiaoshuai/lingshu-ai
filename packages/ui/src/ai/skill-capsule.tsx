import { ChevronDown, X } from 'lucide-react';
import { AssetIcon } from '../asset-icon.js';
import { Button } from '../button.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../dropdown-menu.js';

export interface SkillChoice {
  readonly code: string;
  readonly label: string;
  readonly icon?: string | null | undefined;
  readonly select: () => void;
}

export function SkillCapsule({ label, icon, choices, remove }: {
  label: string;
  icon: string | null | undefined;
  choices: readonly SkillChoice[];
  remove: () => void;
}) {
  const content = (
    <>
      <span className="size-5 shrink-0 rounded-md bg-brand p-1 text-white">
        <AssetIcon value={icon ?? null} fallback="document" />
      </span>
      <span className="max-w-40 truncate">{label}</span>
    </>
  );
  return (
    <span className="inline-flex items-center rounded-lg border border-brand/20 bg-brand-subtle p-0.5 text-label font-medium text-brand-action">
      {choices.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" aria-label={`切换技能 ${label}`} className="h-7 gap-1.5 px-1.5 text-current">
              {content}<ChevronDown aria-hidden="true" className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-64 max-w-72 overflow-y-auto">
            {choices.map((item) => (
              <DropdownMenuItem key={item.code} onSelect={item.select}>
                <span className="size-4 shrink-0"><AssetIcon value={item.icon ?? null} fallback="document" /></span>
                <span className="truncate">{item.label}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : <span className="flex items-center gap-1.5 px-1.5">{content}</span>}
      <Button type="button" variant="ghost" size="icon" aria-label={`移除 ${label}`} onClick={remove}
        className="size-7 border-l border-brand/20 text-current">
        <X aria-hidden="true" className="size-3.5" />
      </Button>
    </span>
  );
}
