import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ToastProvider } from '@enterprise-ui/react';
import '@enterprise-ui/react/styles.css';
import App from './App';
import { PrefsProvider } from './prefs';
import { DataProvider } from './store';
import './app.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PrefsProvider>
      <ToastProvider position="bottom-end">
        <BrowserRouter>
          <DataProvider>
            <App />
          </DataProvider>
        </BrowserRouter>
      </ToastProvider>
    </PrefsProvider>
  </StrictMode>,
);
