import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { App } from './App';
import { useApp } from './stores/app';
import { useSession, sessionRefs } from './stores/session';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Automated end-to-end test hooks, only when the app was started with SVW_E2E=1.
void window.svw.app.info().then((i) => {
  if ((i as { e2e?: boolean }).e2e) (window as unknown as Record<string, unknown>).__svw = { useApp, useSession, sessionRefs };
});
