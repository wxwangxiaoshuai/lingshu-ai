import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ContextBoundary } from './session/context-boundary';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { MerchantSessionProvider } from './session/merchant-session';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
      <BrowserRouter>
        <MerchantSessionProvider>
          <ContextBoundary><App /></ContextBoundary>
        </MerchantSessionProvider>
      </BrowserRouter>
  </StrictMode>,
);
