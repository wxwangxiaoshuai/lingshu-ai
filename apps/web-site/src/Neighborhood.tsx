/** 用静态街区路线衬托可动门店，避免给首屏增加逐帧绘制。 */
export function Neighborhood() {
  return (
    <svg className="neighborhood" viewBox="0 0 800 640" aria-hidden="true">
      <defs>
        <linearGradient id="neighborhood-path">
          <stop stopColor="var(--signal)" stopOpacity="0" />
          <stop offset=".18" stopColor="var(--signal)" stopOpacity=".34" />
          <stop offset=".84" stopColor="var(--signal)" stopOpacity=".34" />
          <stop offset="1" stopColor="var(--signal)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g stroke="url(#neighborhood-path)">
        <path d="M-30 406C10 248 125 248 260 245S612 210 679 267S791 394 851 298" />
        <path d="M-45 482C48 520 114 362 277 422S653 535 712 402S829 343 872 386" strokeDasharray="4 7" />
        <ellipse cx="405" cy="470" rx="404" ry="123" transform="rotate(-6 405 470)" />
        <ellipse cx="405" cy="470" rx="438" ry="138" transform="rotate(-6 405 470)" strokeDasharray="2 8" />
      </g>
      {[[52, 289], [679, 267], [712, 402], [84, 485]].map(([x, y]) =>
        <g key={x} transform={'translate(' + x + ' ' + y + ')'}>
          <circle r="12" fill="var(--selected)" />
          <circle r="5" fill="var(--signal)" stroke="white" strokeWidth="2" />
        </g>)}
    </svg>
  );
}
