import { Button } from '@lingshu/ui/button';
import { useEffect, useState, useLayoutEffect } from 'react';
import { initNavigation } from './scripts/navigation';

export function Header({ origin }: { origin: string; }) {
  useEffect(initNavigation, []);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const menu = document.getElementById('menu')!;
    const links = document.getElementById('links')!;
    links.querySelector('a')?.focus({ preventScroll: true });
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menu.contains(event.target) && !links.contains(event.target)) setOpen(false);
    };
    document.addEventListener('click', outside, options);
    document.addEventListener('focusin', outside, options);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { setOpen(false); menu.focus(); }
    }, options);
    matchMedia('(max-width:960px)').addEventListener('change', () => setOpen(false), options);
    return () => controller.abort();
  }, [open]);
  return (
    <header>
      <div className="wrap bar">
        <a className="logo" href="#top" translate="no"><svg aria-hidden="true"><use href="#cyj-mark" /></svg>畅营家</a>
        <nav id="links" className={open ? "open" : undefined} onClick={() => setOpen(false)} aria-label="主导航"><a href="#channels">渠道能力</a><a href="#compare">经营对比</a><a href="#studio">行业演示</a><a href="#discover">AI 搜店</a>
          <a href="#squad">数字员工</a><a href="#vision">发布确认</a><a href="#pricing">套餐价格</a></nav>
        <div className="actions">
          <a className="login-link" href={origin + "/login"}>登录</a>
          <a className="btn primary" href={origin + "/register"}>免费注册 <svg className="out" aria-hidden="true"><use href="#arrow" /></svg></a>
          <Button type="button" id="menu" aria-label="导航菜单" aria-controls="links" aria-expanded={open} onClick={() => setOpen(!open)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h18" /><path d="M3 16h18" /></svg>
          </Button></div></div></header>
  );
}
