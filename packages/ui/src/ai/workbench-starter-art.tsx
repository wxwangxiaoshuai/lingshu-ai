/** 工作台三张任务启动卡的浅色机甲材质插画（对齐 workbench.html .starts） */

function ArtDefs({ uid }: { readonly uid: string }) {
  return (
    <defs>
      <linearGradient id={`${uid}-cobalt`} x2="0.35" y2="1">
        <stop stopColor="var(--ref-wb-cobalt-0)" />
        <stop offset="0.39" stopColor="var(--ref-wb-cobalt-1)" />
        <stop offset="1" stopColor="var(--ref-wb-cobalt-2)" />
      </linearGradient>
      <linearGradient id={`${uid}-jade`} x2="0.5" y2="1">
        <stop stopColor="var(--ref-wb-jade-0)" />
        <stop offset="0.45" stopColor="var(--ref-wb-jade-1)" />
        <stop offset="1" stopColor="var(--ref-wb-jade-2)" />
      </linearGradient>
      <linearGradient id={`${uid}-shell`} x2="0.33" y2="1">
        <stop stopColor="var(--ref-wb-shell-0)" />
        <stop offset="0.5" stopColor="var(--ref-wb-shell-1)" />
        <stop offset="1" stopColor="var(--ref-wb-shell-2)" />
      </linearGradient>
    </defs>
  );
}

export function WorkbenchStarterArt({
  kind,
  uid,
}: {
  readonly kind: 'megaphone' | 'growth' | 'shield';
  readonly uid: string;
}) {
  const cobalt = `url(#${uid}-cobalt)`;
  const jade = `url(#${uid}-jade)`;
  const shell = `url(#${uid}-shell)`;

  if (kind === 'growth') {
    return (
      <svg viewBox="0 0 80 80" aria-hidden="true" className="workbench-starter-art">
        <g transform="rotate(-7 42 45)">
          <path d="M7 58 43 48 75 59 39 71Z" fill="var(--ref-wb-floor)" />
          <g transform="translate(13 42)">
            <rect width="15" height="17" rx="4" fill={shell} />
            <rect x="1" y="0.5" width="13" height="4" rx="2" fill="var(--ref-wb-shell-0)" opacity="0.62" />
          </g>
          <g transform="translate(32 31)">
            <rect width="15" height="28" rx="4" fill={jade} />
            <rect x="1" y="0.5" width="13" height="4" rx="2" fill="var(--ref-wb-shell-0)" opacity="0.62" />
          </g>
          <g transform="translate(51 20)">
            <rect width="15" height="39" rx="4" fill={jade} />
            <rect x="1" y="0.5" width="13" height="4" rx="2" fill="var(--ref-wb-shell-0)" opacity="0.62" />
          </g>
          <path
            d="m11 32 16-12 9 4 21-14m-12 0h13l-3 12"
            fill="none"
            stroke={cobalt}
            strokeWidth="6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        <ArtDefs uid={uid} />
      </svg>
    );
  }

  if (kind === 'shield') {
    return (
      <svg viewBox="0 0 80 80" aria-hidden="true" className="workbench-starter-art">
        <g transform="rotate(10 38 40)">
          <rect x="19" y="10" width="43" height="56" rx="8" fill={cobalt} />
          <rect x="15" y="8" width="43" height="55" rx="8" fill={shell} stroke="var(--ref-wb-line-paper)" />
          <path d="M24 21h23M24 30h15" stroke="var(--ref-wb-line-soft)" strokeLinecap="round" strokeWidth="4" />
        </g>
        <path d="m50 27 20 7q1 24-17 34Q32 62 31 38Z" fill={jade} stroke="var(--ref-wb-line-mint)" strokeWidth="2" />
        <path
          d="m41 47 8 7 12-16"
          fill="none"
          stroke="var(--ref-wb-shell-0)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <ArtDefs uid={uid} />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 80 80" aria-hidden="true" className="workbench-starter-art">
      <g transform="rotate(-19 40 40)">
        <rect x="21" y="39" width="13" height="27" rx="5" fill={cobalt} transform="rotate(-8 21 39)" />
        <rect x="6" y="28" width="29" height="23" rx="10" fill={cobalt} />
        <path d="M23 28Q41 26 54 15L54 63Q40 52 23 51Z" fill={shell} stroke="var(--ref-wb-line-sky)" />
        <path d="M19 29V49" stroke="var(--ref-wb-line-ice)" strokeWidth="3" />
        <ellipse cx="54" cy="39" rx="12" ry="25" fill={cobalt} stroke="var(--ref-wb-line-mist)" />
        <ellipse cx="56" cy="39" rx="8" ry="19" fill="var(--ref-wb-horn)" stroke="var(--ref-wb-horn-edge)" strokeWidth="1.5" />
        <ellipse cx="51" cy="39" rx="4" ry="7" fill={shell} />
        <path
          d="M68 28l5-4m-4 14h7m-8 10 5 4"
          fill="none"
          stroke="var(--ref-wb-sun)"
          strokeWidth="4"
          strokeLinecap="round"
        />
      </g>
      <ArtDefs uid={uid} />
    </svg>
  );
}
