import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { MerchantSessionProvider } from './session/merchant-session';
import './index.css';

const queryClient = new QueryClient();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <MerchantSessionProvider>
          <App />
        </MerchantSessionProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
