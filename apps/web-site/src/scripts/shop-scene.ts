import { useEffect, useRef, useState } from 'react';

/** 播放意愿与可见性分开记录，离屏再返回也保留访客的暂停选择。 */
export function useShopScene() {
  const art = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [paused, setPaused] = useState(false);
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const picture = image.current!;
    let onScreen = false;
    const sync = () => {
      setReady(picture.complete && picture.naturalWidth > 0 && !reduce.matches);
      setVisible(onScreen && !document.hidden);
    };
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = Boolean(entry?.isIntersecting);
      sync();
    });
    observer.observe(art.current!);
    picture.addEventListener('load', sync);
    picture.addEventListener('error', sync);
    document.addEventListener('visibilitychange', sync);
    reduce.addEventListener('change', sync);
    sync();
    return () => {
      observer.disconnect();
      picture.removeEventListener('load', sync);
      picture.removeEventListener('error', sync);
      document.removeEventListener('visibilitychange', sync);
      reduce.removeEventListener('change', sync);
    };
  }, []);

  const label = paused ? '播放门店动画' : '暂停门店动画';
  return { art, image, ready, paused, running: ready && visible && !paused, label, toggle: () => setPaused(p => !p) };
}
