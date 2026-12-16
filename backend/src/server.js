import { createProvider } from './ai/index.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createBrainDumpService, createPlanService } from './plan/service.js';
import { createStorage } from './storage/index.js';

async function main() {
  const config = loadConfig();
  const { port, host, corsOrigin, aiTimeoutMs, planRateLimit, production } = config;

  const storage = await createStorage(config);
  if (storage.backupPath) {
    console.log(`Migrated legacy storage to v2. Backup: ${storage.backupPath}`);
  }
  if (storage.schemaCreated?.length) {
    console.log(`Created database objects: ${storage.schemaCreated.join(', ')}`);
  }

  // A missing or unsupported provider is a warning, not a boot failure: the
  // task endpoints keep working and only the AI endpoints report 503. This is
  // deliberate — a public demo must run without a shared Gemini key.
  const { provider, reason } = createProvider(config);
  const serviceDeps = {
    provider,
    unavailableReason: reason,
    timeoutMs: aiTimeoutMs,
    quota: storage.quota,
  };
  const planService = createPlanService(serviceDeps);
  const brainDumpService = createBrainDumpService(serviceDeps);

  const app = createApp({
    storage,
    corsOrigin,
    planService,
    brainDumpService,
    planRateLimit,
    authRequired: config.authRequired,
    trustProxyHops: config.trustProxyHops,
    provisioningLimit: config.maxNewWorkspacesPerIp,
  });

  const server = app.listen(port, host, () => {
    const address = server.address();
    const shown = typeof address === 'object' && address ? address.port : port;
    console.log(`Atlas API listening on http://${host}:${shown}`);
    console.log(`Mode: ${production ? 'production' : 'development'}`);
    console.log(`Storage: ${storage.describe()}`);
    console.log(
      `Workspace auth: ${
        config.authRequired ? 'required (Bearer 64-hex)' : 'optional — local single workspace'
      }`,
    );
    console.log(`CORS origins: ${corsOrigin === '*' ? '* (any)' : [corsOrigin].flat().join(', ')}`);
    console.log(
      provider
        ? `Planning provider: ${provider.name} (${provider.model}), timeout ${aiTimeoutMs}ms`
        : 'Planning provider: none — /api/plan and /api/brain-dump return 503',
    );
    console.log(
      `AI quotas per ${config.aiQuotaWindowMs}ms — workspace ${fmt(config.aiQuota.workspace)}, ip ${fmt(
        config.aiQuota.ip,
      )}, global ${fmt(config.aiQuota.global)}`,
    );
    if (storage.kind === 'postgres' && storage.publicAccessRevoked === false) {
      console.warn('[db] Public access could not be revoked automatically — verify it by hand.');
    }
    if (host !== '127.0.0.1' && host !== 'localhost') {
      console.warn(
        `[security] Bound to ${host}, not loopback. Workspace tokens are the only access control.`,
      );
    }
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Set PORT to pick another.`);
    } else {
      console.error('Server error:', err);
    }
    process.exit(1);
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      console.log(`\nReceived ${signal}, shutting down.`);
      server.close(async () => {
        await storage.close().catch(() => {});
        process.exit(0);
      });
    });
  }
}

const fmt = (value) => (Number.isFinite(value) ? String(value) : 'unlimited');

main().catch((err) => {
  console.error('Failed to start Atlas API:', err.message ?? err);
  process.exit(1);
});
