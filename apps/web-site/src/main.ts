/**
 * 畅营家商业官网入口：
 * 1. 按与 docs/design/website.html 完全一致的层叠顺序导入自托管字体与样式；
 * 2. 导出 initWebsite() 供浏览器自动启动与单测复用；
 * 3. 不变量：initMotion() 必须在 initHome() 与 initChannels() 完成 DOM 注入后最后执行。
 */
import '@lingshu/ui/fonts/harmonyos-sans-sc.css';
import './styles/theme.css';
import './styles/home.css';
import './styles/sections.css';
import './styles/decision.css';
import './styles/hero.css';
import './styles/channels.css';
import './styles/motion.css';
import './styles/viewport.css';

import { initHome } from './scripts/home.js';
import { initDecision } from './scripts/decision.js';
import { initOrbit } from './scripts/orbit.js';
import { initChannels } from './scripts/channels.js';
import { initMotion } from './scripts/motion.js';

export function initWebsite(): void {
  initHome();
  initDecision();
  initOrbit();
  initChannels();
  // 关键顺序不变量：motion.js 依赖 home.js 与 channels.js 注入的动态节点
  initMotion();
}

// 浏览器运行时自动初始化（单测环境下由用例显式调用）
if (typeof document !== 'undefined' && document.getElementById('hero')) {
  initWebsite();
}
