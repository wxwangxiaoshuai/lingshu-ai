import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { DesktopTrayApp } from './App.js';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <DesktopTrayApp />
    </StrictMode>,
  );
}
