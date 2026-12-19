import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { readConfig } from './config';
import { SessionCache } from './auth/sessionCache';
import { createServices, type ServiceOverrides } from './services';
import { App } from './ui/App';
import './ui/global.css';

async function boot(): Promise<void> {
  const container = document.getElementById('root');
  if (!container) return;

  const config = readConfig(import.meta.env, __FAKE_BACKEND__);
  let overrides: ServiceOverrides = {};
  if (__FAKE_BACKEND__) {
    // Replaced by a literal at build time, so the whole fake backend is dropped from production bundles.
    const { createFakeEnvironment } = await import('./fake/index');
    const fake = createFakeEnvironment({ cache: new SessionCache() });
    overrides = {
      auth: fake.auth,
      fetchImpl: fake.fetch,
      microsoft: fake.microsoft,
      graphFetch: fake.graph.fetch,
    };
  }

  const services = createServices(config, overrides);
  services.session.start();
  services.autoRefresh.start();
  services.auth.prepare();

  createRoot(container).render(
    <StrictMode>
      <App services={services} />
    </StrictMode>,
  );
}

void boot();
