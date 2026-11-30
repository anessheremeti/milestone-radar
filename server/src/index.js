import { createApp } from './app.js';
import { loadConfig } from './config/index.js';
import { purgeExpired } from './services/privacy/index.js';
import { logger } from './utils/logger.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`\n[AMANET] Refusing to start: ${err.message}\n`);
  process.exit(1);
}

const { app, ctx } = createApp(config);

// Storage limitation: purge expired data hourly (and once at startup).
async function scheduledPurge() {
  try {
    const settings = await ctx.store.getSettings();
    const result = await purgeExpired(ctx.store, { retention: settings.retention });
    logger.info('retention_purge', result);
  } catch (err) {
    logger.error('retention_purge_failed', { error: err.message });
  }
}
scheduledPurge();
setInterval(scheduledPurge, 60 * 60_000).unref();

// Runs left "running" by a previous process (crash/restart) are marked interrupted at startup;
// a sweep every minute catches runs whose heartbeat stopped.
// Fail loudly (but keep serving) when the database is behind the code.
ctx.store
  .missingMigrations?.()
  .then((missing) => missing?.length && logger.error('database_schema_out_of_date', { run_in_supabase_sql_editor: missing.map((f) => `database/migrations/${f}`) }))
  .catch((err) => logger.warn('schema_check_failed', { error: err.message }));
ctx.discovery.startMaintenance();

// Scheduled monitoring (daily/weekly saved searches). Disable with SCHEDULER_ENABLED=false.
if (config.scheduler.enabled) ctx.monitoring.start();

app.listen(config.port, () => {
  logger.info('amanet_api_started', {
    port: config.port,
    dataMode: config.dataMode,
    ai: config.ai.provider,
    store: config.store,
    auth: config.authMode,
    outboundMessaging: config.outboundMessagingEnabled,
  });
  if (config.dataMode === 'synthetic') logger.info('synthetic_mode', { notice: 'All content is SYNTHETIC. No real users are processed.' });
});
