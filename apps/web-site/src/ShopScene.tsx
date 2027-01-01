export function ShopScene() {
  return (<svg className="shop-scan" aria-hidden="true" viewBox="0 0 1402 1122" focusable="false">
    <defs><linearGradient id="scan-light" x2="0" y2="1"><stop stopColor="var(--signal)" stopOpacity="0" /><stop offset="1" stopColor="var(--signal)" stopOpacity=".48" /></linearGradient>
      <linearGradient id="scan-falloff"><stop stopColor="white" stopOpacity="0" /><stop offset=".14" stopColor="white" /><stop offset=".86" stopColor="white" /><stop offset="1" stopColor="white" stopOpacity="0" /></linearGradient>
      <mask id="scan-mask"><rect x="220" y="-190" width="970" height="300" fill="url(#scan-falloff)" stroke="none" /></mask></defs>
    <path className="request-line" pathLength="1" d="M310 167H503Q540 167 561 211L590 267Q615 311 690 311" />
    <g className="roof-pulse"><ellipse cx="694" cy="310" rx="184" ry="39" /><ellipse cx="694" cy="310" rx="134" ry="27" /></g>
    <path className="wireframe" pathLength="1" d="M395 799V623L293 606V551L405 464L414 311L610 274L1055 289Q1094 291 1094 319L1087 760L803 869Z M414 311L866 346Q907 350 942 340L1080 302 M405 464L872 499L1091 439 M293 551L836 604L1061 529 M836 604V665L803 672V869 M396 623L803 672L1089 592 M894 348V493" />
    <g className="scan-plane" mask="url(#scan-mask)"><path fill="url(#scan-light)" stroke="none" d="M220 -182H1190V-25L835 86L220 15Z" />
      <path className="scan-edge" d="M220 15L835 86L1190 -25" /><circle cx="835" cy="86" r="8" /></g>
    <path className="street-line" pathLength="1" d="M795 868L589 933L147 870Q21 848 120 796L300 720 M589 933L825 969L1125 882" />
    <path className="base-current" pathLength="1" d="M75 861Q77 899 159 917L674 1034Q782 1057 883 1027L1258 884Q1316 856 1318 815" />
    <defs>
      <radialGradient id="marker-body" cx=".33" cy=".2" r=".86">
        <stop stopColor="#46baff" /><stop offset=".24" stopColor="#086aff" />
        <stop offset=".58" stopColor="#0036cc" /><stop offset=".84" stopColor="#005bff" />
        <stop offset="1" stopColor="#002d9b" />
      </radialGradient>
      <linearGradient id="marker-rim" x2=".55" y2="1">
        <stop stopColor="#b0eaff" /><stop offset=".22" stopColor="#217cff" />
        <stop offset=".57" stopColor="#0039c3" /><stop offset=".8" stopColor="#68bdff" /><stop offset="1" stopColor="#003aca" />
      </linearGradient>
      <linearGradient id="fold" x1="0" y1="0" x2=".6" y2="1">
        <stop stopColor="#91edff" /><stop offset=".48" stopColor="#288fff" /><stop offset="1" stopColor="#003edc" />
      </linearGradient>
      <radialGradient id="landing"><stop stopColor="var(--signal)" stopOpacity=".7" /><stop offset="1" stopColor="var(--signal)" stopOpacity="0" /></radialGradient>
      <path id="glint" d="M0 -18Q2 -2 18 0Q2 2 0 18Q-2 2 -18 0Q-2 -2 0 -18" fill="var(--signal)" stroke="none" />
      <path id="air-route" d="M749 232C835 93 969 219 1080 133S1264 16 1370 4" pathLength="1" />
      <mask id="air-trail"><use href="#air-route" className="trail-window" stroke="white" strokeWidth="14" /></mask>
    </defs>
    <g className="sky">
      <g mask="url(#air-trail)"><use href="#air-route" strokeDasharray=".012 .021" strokeWidth="4" /></g>
      <g className="plane" strokeLinejoin="round" strokeWidth="2" stroke="#0053df">
        <ellipse cx="-72" cy="5" rx="76" ry="12" fill="url(#landing)" stroke="none" />
        <path d="M-79 -44L92 0L-76 7Z" fill="url(#fold)" />
        <path d="M-76 7L92 0L-66 42Z" fill="#0032b2" />
        <path d="M-66 42L-42 13L92 0Z" fill="#2e82f0" />
        <path d="M-51 10L92 0L-37 72Z" fill="url(#fold)" />
        <path d="M-49 10L89 0" stroke="#adf8ff" strokeWidth="2.5" />
      </g>
      <g className="glints">
        <g transform="translate(512 116)"><use href="#glint" /></g>
        <g transform="translate(864 78)"><use href="#glint" /></g>
        <g transform="translate(1182 225)"><use href="#glint" /></g>
      </g>
    </g>
    <ellipse className="landing" cx="694" cy="303" rx="112" ry="23" fill="url(#landing)" stroke="none" />
    <g className="beacon">
      <path fillRule="evenodd" fill="url(#marker-body)" stroke="url(#marker-rim)" strokeWidth="7"
        d="M694 18C610 18 557 113 602 188L680 300Q694 318 708 300L786 188C831 113 778 18 694 18Z M694 77a49 49 0 1 0 0 98a49 49 0 1 0 0 -98" />
      <circle cx="694" cy="126" r="52" stroke="url(#marker-rim)" strokeWidth="9" />
      <path d="M602 95Q621 35 684 27" stroke="white" strokeWidth="6" opacity=".7" />
      <path d="M783 168L710 278" stroke="#88daff" strokeWidth="4" opacity=".54" />
      <circle className="pin-pulse" cx="694" cy="126" r="49" />
    </g>
  </svg>

  );
}
