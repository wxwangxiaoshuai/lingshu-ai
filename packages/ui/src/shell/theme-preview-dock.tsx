import { useEffect, useState } from 'react';
import { Check, Palette } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../dropdown-menu.js';
import { Tooltip } from '../overlays.js';

type SurfaceThemeId = 'default' | 'ice' | 'warm' | 'pure' | 'aurora' | 'crisp';

const STORAGE_KEY = 'ls.ui.surfaceTheme';

const SURFACE_THEMES: readonly {
  readonly id: SurfaceThemeId;
  readonly label: string;
  readonly desc: string;
}[] = [
  { id: 'default', label: '默认中性灰', desc: '经典中性灰壳层' },
  { id: 'ice', label: '极净瓷白（A）', desc: '冰蓝冷调壳层 + 纯白画布' },
  { id: 'warm', label: '轻暖米白（C）', desc: '温润米白底板 + 纸感工作区' },
  { id: 'pure', label: '极致纯白（D）', desc: '通体纯白 + 1px 极细分割线' },
  { id: 'aurora', label: '青蓝极光（E）', desc: '清透青蓝玻璃壳层 + 悬浮白卡' },
  { id: 'crisp', label: '云白锐利（F）', desc: '极浅云白侧栏 + 曜石黑高对比' },
];

function readSavedTheme(): SurfaceThemeId {
  try {
    const val = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (
      val === 'default' ||
      val === 'ice' ||
      val === 'warm' ||
      val === 'pure' ||
      val === 'aurora' ||
      val === 'crisp'
    ) {
      return val;
    }
  } catch {
    // 隐私模式降级
  }
  return 'default';
}

/** 顶栏右上角极简外观主题切换入口（保留默认 + A/C/D/E/F，持久化至 localStorage） */
export function ThemeSwitcherButton() {
  const [theme, setTheme] = useState<SurfaceThemeId>(() => readSavedTheme());

  useEffect(() => {
    const root = globalThis.document?.documentElement;
    if (!root) return;
    if (theme === 'default') {
      root.removeAttribute('data-ls-theme');
    } else {
      root.setAttribute('data-ls-theme', theme);
    }
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, theme);
    } catch {
      // 忽略存储异常
    }
  }, [theme]);

  return (
    <DropdownMenu>
      <Tooltip content="切换界面主题" side="bottom">
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="切换界面主题"
            className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-content-muted transition-colors duration-fast hover:bg-surface-hover hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25"
          >
            <Palette className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        {SURFACE_THEMES.map((opt) => {
          const active = theme === opt.id;
          return (
            <DropdownMenuItem key={opt.id} onSelect={() => setTheme(opt.id)}>
              <div className="flex w-full items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-body font-medium text-content">{opt.label}</div>
                  <div className="truncate text-label text-content-subtle">{opt.desc}</div>
                </div>
                {active ? (
                  <Check className="size-4 shrink-0 text-brand" strokeWidth={2} aria-hidden="true" />
                ) : null}
              </div>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
