/** 跳到主内容：键盘用户首个 Tab 停靠点 */
export function SkipLink() {
  return (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-sm focus:bg-brand-action focus:px-3 focus:py-1.5 focus:text-label focus:font-medium focus:text-on-action"
    >
      跳到主内容
    </a>
  );
}
