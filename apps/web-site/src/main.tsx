import '@lingshu/ui/fonts/harmonyos-sans-sc.css';
import './styles/theme.css';
import './styles/home.css';
import './styles/sections.css';
import './styles/decision.css';
import './styles/hero.css';
import './styles/shop-scene.css';
import './styles/channels.css';
import './styles/motion.css';
import './styles/viewport.css';
import './styles/showcase.css';
import './styles/conversion.css';
import './styles/refinements.css';
import './styles/mobile.css';

import { useEffect } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { App } from './App';
import { initMotion } from './scripts/motion';

// 接管构建期已渲染的正文，保留锚点位置与首屏图片请求。
function Website({ origin }: { origin: string; }) {
  useEffect(initMotion, []);
  return <App origin={origin} />;
}

const root = document.getElementById('root')!;
hydrateRoot(root, <Website origin={root.dataset.origin!} />);
