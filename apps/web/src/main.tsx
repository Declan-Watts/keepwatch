import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/glance.css';
import './styles/network-logs.css';
import './styles/actions.css';
import { App } from './App';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
