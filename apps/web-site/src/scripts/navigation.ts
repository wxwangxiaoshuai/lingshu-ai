/** 阅读进度由真实章节位置决定，菜单内容和开合交给 React。 */
export function initNavigation() {
  const links = document.querySelector<HTMLElement>('#links')!;
  const chapters = Array.from(links.querySelectorAll('a'), a => document.getElementById(a.hash.slice(1)));
  let watching: IntersectionObserver | undefined, current: Element | undefined;
  function markChapter() {
    if (!links.isConnected) return;
    [...links.children].forEach((link, i) => {
      if (chapters[i] === current) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
    const active = links.querySelector<HTMLElement>('[aria-current]');
    if (!active || innerWidth <= 960) return;
    links.style.setProperty('--indicator-x', active.offsetLeft + 'px');
    links.style.setProperty('--indicator-width', String(active.offsetWidth));
  }
  function trackSections() {
    watching?.disconnect();
    const top = document.querySelector('header')!.offsetHeight;
    const cut = Math.round(top + (innerHeight - top) * .38);
    watching = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) current = entry.target;
        else if (entry.target === current) current = undefined;
      }
      markChapter();
    }, { rootMargin: `-${cut - 1}px 0px -${innerHeight - cut}px 0px` });
    chapters.forEach(el => el && watching?.observe(el));
  }
  window.addEventListener('resize', trackSections);
  document.fonts?.ready?.then(markChapter);
  trackSections();

  return () => {
    watching?.disconnect();
    window.removeEventListener('resize', trackSections);
  };
}
