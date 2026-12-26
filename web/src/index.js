import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import * as serviceWorkerRegistration from './serviceWorkerRegistration';

const container = document.getElementById('root');
const root = createRoot(container);

root.render(<App />);

// Register the service worker for PWA offline support.
// Change register() to unregister() to disable PWA.
serviceWorkerRegistration.register({
  // The user chooses when to reload, so a half-entered sale is never lost.
  onUpdate: (registration) => {
    window.dispatchEvent(new CustomEvent('app-update-ready', { detail: registration }));
  },
});
