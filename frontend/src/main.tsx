import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Fonts are bundled with the app (no request to Google at runtime).
import '@fontsource/bebas-neue';
import '@fontsource-variable/bricolage-grotesque';
import './styles/tokens.css';
import './styles/global.css';
import './styles/forms.css';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary/ErrorBoundary';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
