// Run the retention purge once (for cron / scheduled jobs).
import { loadConfig } from '../src/config/index.js';
import { createMemoryStore } from '../src/repositories/memoryStore.js';
import { createSupabaseStore } from '../src/repositories/supabaseStore.js';
import { purgeExpired } from '../src/services/privacy/index.js';

const config = loadConfig();
if (config.store !== 'supabase') {
  console.log('STORE=memory: nothing persistent to purge.');
  process.exit(0);
}
const store = config.store === 'supabase' ? createSupabaseStore(config) : createMemoryStore();
const settings = await store.getSettings();
console.log(JSON.stringify(await purgeExpired(store, { retention: settings.retention })));
