export function initDecision() {
(() => {
  const get = id => document.getElementById(id);
  const menu = get('menu');
  const links = get('links');

  function showMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    links.classList.toggle('open', open);
  }
  menu.onclick = () => {
    const open = !links.classList.contains('open');
    showMenu(open);
    if (open) links.firstElementChild.focus({preventScroll:true});
  };
  document.addEventListener('click', e => {
    if (!menu.contains(e.target) && !links.contains(e.target)) showMenu(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && links.classList.contains('open')) {
      showMenu(false);
      menu.focus();
    }
  });
  document.addEventListener('focusin', e => {
    if (!links.contains(e.target) && !menu.contains(e.target)) showMenu(false);
  });
  links.addEventListener('click', e => {
    if (e.target.closest('a')) showMenu(false);
  });
  matchMedia('(max-width:960px)').onchange = () => showMenu(false);

  // 按正文上半屏的阅读位置切换导航，长章节也保持高亮，直到下一节进入阅读区。
  const chapters = [...links.children].map(a => get(a.hash.slice(1)));
  let watching, current;
  function markChapter() {
    [...links.children].forEach((link,i) => {
      if (chapters[i] === current) link.setAttribute('aria-current','location');
      else link.removeAttribute('aria-current');
    });
    const active = links.querySelector('[aria-current]');
    if (!active || innerWidth <= 960) return;
    links.style.setProperty('--indicator-x', active.offsetLeft + 'px');
    links.style.setProperty('--indicator-width', active.offsetWidth);
  }
  function trackSections() {
    watching?.disconnect();
    const top = document.querySelector('header').offsetHeight;
    const cut = Math.round(top + (innerHeight - top) * .38);
    watching = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) current = entry.target;
        else if (entry.target === current) current = undefined;
      }
      markChapter();
    }, {rootMargin:`-${cut-1}px 0px -${innerHeight-cut}px 0px`});
    chapters.forEach(el => el && watching.observe(el));
  }
  window.addEventListener('resize',trackSections);
  document.fonts?.ready?.then(markChapter);
  trackSections();

})();

(() => {
  const get = id => document.getElementById(id);

  // 1. 发布确认 3 步交互（仅在当前页面演示，绝不触发真实发布）
  const sheet = document.querySelector('.sheet');
  const originalText = get('ad').innerHTML;
  const revisedText = '周末想来店里看看？<mark>营业到 21:00</mark>，<span>欢迎提前预约。</span>';
  const messages = [
    '“全城最好的服务”难以证实。写清周末几点关门，顾客更好安排时间。',
    '请按门店资料核对营业时间，再确认发布账号和时间。',
    '你已确认这份稿件。实际发布时，电脑助手会按设定时间提交。',
  ];
  const pillars = document.querySelectorAll('.safety-pillars li');
  let phase = 0;

  function review(compare = false) {
    const showingOriginal = phase === 0 || compare;
    pillars.forEach((item,i) => {
      if (i === phase) item.setAttribute('aria-current','step');
      else item.removeAttribute('aria-current');
    });
    sheet.dataset.phase = String(phase);
    get('ad').innerHTML = showingOriginal ? originalText : revisedText;
    get('ad').classList.toggle('revised',!showingOriginal);
    get('original').hidden = phase !== 1;
    get('seePlans').hidden = phase !== 2;
    get('original').setAttribute('aria-pressed',String(compare));
    get('original').textContent = compare ? '看改写稿' : '对照原稿';
    get('statusIcon').setAttribute('href',phase === 2 ? '#check' : '#spark');
    get('reviewStatus').textContent = messages[compare ? 0 : phase];
    get('phase').textContent = ['检查用词','核对文案','已确认'][phase];
    get('approve').textContent = ['查看 AI 改写','模拟确认发布','重新演示'][phase];
    get('approve').disabled = compare;
  }
  get('original').onclick = () => review(get('original').getAttribute('aria-pressed') !== 'true');
  get('approve').onclick = () => {
    phase = (phase+1)%3;
    review();
  };
  review();

  // 窄屏保留每档价格，点击标题可独立展开多档权益。
  const compact = matchMedia('(max-width:960px)');
  const cards = [...document.querySelectorAll('.plan-head button')];
  function expand(button,open) {
    button.setAttribute('aria-expanded',String(open));
    get(button.getAttribute('aria-controls')).hidden = !open;
  }
  function layout() {
    cards.forEach((button,index) => {
      button.hidden = !compact.matches;
      expand(button,!compact.matches || index === 0);
    });
  }
  cards.forEach(button => {
    button.onclick = () => expand(button,button.getAttribute('aria-expanded') !== 'true');
  });
  compact.onchange = layout;
  layout();
})();

}
