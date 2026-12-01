import type { ErrorPageVariant } from './error-page.js';

/**
 * 6 类统一错误页语义 SVG 插画（100% 使用 tokens.css CSS 变量，零硬编码 Hex，零紫色）
 */
export function ErrorIllustration(props: { variant: ErrorPageVariant }) {
  switch (props.variant) {
    case '401':
      return (
        <svg viewBox="0 0 120 96" className="h-24 w-30" aria-hidden="true" fill="none">
          <rect x="14" y="18" width="76" height="58" rx="12" fill="var(--color-surface-selected)" stroke="var(--color-outline)" strokeWidth="1.5" />
          <circle cx="38" cy="40" r="10" fill="var(--color-surface)" stroke="var(--color-brand-action)" strokeWidth="2" />
          <path d="M26 62c2.5-6.5 8-10 12-10s9.5 3.5 12 10" stroke="var(--color-brand-action)" strokeWidth="2" strokeLinecap="round" />
          <rect x="56" y="34" width="22" height="5" rx="2.5" fill="var(--color-brand)" opacity="0.35" />
          <rect x="56" y="45" width="16" height="5" rx="2.5" fill="var(--color-brand)" opacity="0.2" />
          <rect x="74" y="44" width="32" height="28" rx="8" fill="var(--color-surface)" stroke="var(--color-brand-action)" strokeWidth="2" />
          <path d="M83 44v-6a7 7 0 0 1 14 0v6" stroke="var(--color-brand-action)" strokeWidth="2" strokeLinecap="round" />
          <circle cx="90" cy="57" r="3" fill="var(--color-brand-action)" />
        </svg>
      );
    case '403':
      return (
        <svg viewBox="0 0 120 96" className="h-24 w-30" aria-hidden="true" fill="none">
          <path
            d="M60 12 24 26v24c0 20 15.5 32 36 38 20.5-6 36-18 36-38V26L60 12Z"
            fill="var(--color-surface-selected)"
            stroke="var(--color-brand-action)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <rect x="46" y="44" width="28" height="24" rx="6" fill="var(--color-surface)" stroke="var(--color-brand-action)" strokeWidth="2" />
          <path d="M52 44v-6a8 8 0 0 1 16 0v6" stroke="var(--color-brand-action)" strokeWidth="2" strokeLinecap="round" />
          <circle cx="60" cy="55" r="3" fill="var(--color-brand-action)" />
        </svg>
      );
    case '404':
      return (
        <svg viewBox="0 0 120 96" className="h-24 w-30" aria-hidden="true" fill="none">
          <rect x="14" y="16" width="84" height="60" rx="12" fill="var(--color-surface-selected)" stroke="var(--color-outline)" strokeWidth="1.5" />
          <path d="M14 30h84" stroke="var(--color-outline)" strokeWidth="1.5" />
          <circle cx="25" cy="23" r="2.5" fill="var(--color-brand)" opacity="0.5" />
          <circle cx="34" cy="23" r="2.5" fill="var(--color-brand)" opacity="0.3" />
          <rect x="26" y="42" width="30" height="6" rx="3" fill="var(--color-brand)" opacity="0.25" />
          <rect x="26" y="54" width="22" height="6" rx="3" fill="var(--color-brand)" opacity="0.18" />
          <circle cx="78" cy="54" r="16" fill="var(--color-surface)" stroke="var(--color-brand-action)" strokeWidth="2.5" />
          <path d="M90 66l12 12" stroke="var(--color-brand-action)" strokeWidth="3" strokeLinecap="round" />
          <path d="M73 54h10" stroke="var(--color-brand-action)" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case '429':
      return (
        <svg viewBox="0 0 120 96" className="h-24 w-30" aria-hidden="true" fill="none">
          <path
            d="M22 68a38 38 0 0 1 76 0"
            fill="var(--color-surface-selected)"
            stroke="var(--color-brand-action)"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path d="M32 68a28 28 0 0 1 56 0" stroke="var(--color-brand)" strokeWidth="2" strokeDasharray="4 4" opacity="0.45" />
          <path d="M60 68l18-20" stroke="var(--color-warning)" strokeWidth="3" strokeLinecap="round" />
          <circle cx="60" cy="68" r="6" fill="var(--color-surface)" stroke="var(--color-brand-action)" strokeWidth="2.5" />
          <rect x="34" y="76" width="52" height="6" rx="3" fill="var(--color-surface-subtle)" />
        </svg>
      );
    case '500':
      return (
        <svg viewBox="0 0 120 96" className="h-24 w-30" aria-hidden="true" fill="none">
          <rect x="20" y="18" width="66" height="24" rx="7" fill="var(--color-surface-selected)" stroke="var(--color-brand-action)" strokeWidth="1.8" />
          <rect x="20" y="48" width="66" height="24" rx="7" fill="var(--color-surface-selected)" stroke="var(--color-brand-action)" strokeWidth="1.8" />
          <circle cx="32" cy="30" r="3" fill="var(--color-brand-action)" />
          <circle cx="32" cy="60" r="3" fill="var(--color-brand-action)" />
          <rect x="42" y="27.5" width="28" height="5" rx="2.5" fill="var(--color-brand)" opacity="0.3" />
          <rect x="42" y="57.5" width="22" height="5" rx="2.5" fill="var(--color-brand)" opacity="0.3" />
          <path
            d="M88 46 106 78H70L88 46Z"
            fill="var(--color-warning-subtle)"
            stroke="var(--color-warning)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path d="M88 57v9" stroke="var(--color-warning)" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="88" cy="71" r="1.5" fill="var(--color-warning)" />
        </svg>
      );
    case 'network':
      return (
        <svg viewBox="0 0 120 96" className="h-24 w-30" aria-hidden="true" fill="none">
          <circle cx="60" cy="48" r="34" fill="var(--color-surface-selected)" />
          <path d="M34 44c14-13 38-13 52 0" stroke="var(--color-brand-action)" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M43 54c9-8.5 25-8.5 34 0" stroke="var(--color-brand-action)" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="60" cy="66" r="4" fill="var(--color-brand-action)" />
          <path d="M36 26l48 48" stroke="var(--color-warning)" strokeWidth="3" strokeLinecap="round" />
        </svg>
      );
  }
}
