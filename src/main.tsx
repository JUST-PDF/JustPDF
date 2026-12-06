import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PlatformProvider } from './app/PlatformProvider';
import './index.css';
import { startPersistence } from './services/persistence';
import { offerRecovery } from './services/persistence/recovery';
import { createPlatform, setPlatform } from './services/platform/current';

const platform = createPlatform();
setPlatform(platform);

const root = document.getElementById('root');
if (!root) throw new Error('#root 요소가 없습니다.');

startPersistence();
void offerRecovery();

createRoot(root).render(
  <StrictMode>
    <PlatformProvider platform={platform}>
      <App />
    </PlatformProvider>
  </StrictMode>,
);
