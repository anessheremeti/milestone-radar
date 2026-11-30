// Connectivity check for the live Bluesky adapter: logs in with the app password and runs ONE
// searchPosts request (limit 3). Prints only statuses and counts — never post text or identities.
// Usage: npm run bluesky:check --workspace server

import { loadConfig } from '../src/config/index.js';
import { createBlueskyClient } from '../src/integrations/bluesky/client.js';

const HINTS = {
  401: 'Login rejected. Check BLUESKY_IDENTIFIER (e.g. yourname.bsky.social) and that BLUESKY_APP_PASSWORD is a valid, non-revoked app password.',
  403: 'Forbidden. Usually an unauthenticated request; verify the login succeeded.',
  429: 'Rate limited. Wait a few minutes (createSession allows 30 logins per 5 min per account).',
};

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`✖ Configuration: ${err.message}`);
  process.exit(1);
}
if (config.dataMode !== 'bluesky') {
  console.error('✖ DATA_MODE is not "bluesky" in server/.env.');
  process.exit(1);
}

const client = createBlueskyClient({ ...config.bluesky });
try {
  const res = await client.searchPosts({ q: '"first home"', lang: 'en', limit: 3 });
  console.log('✔ Logged in as the configured account');
  console.log(`✔ searchPosts OK: ${res.posts.length} posts returned, hitsTotal≈${res.hitsTotal ?? 'n/a'}, next page ${res.cursor ? 'available' : 'none'}`);
  console.log(`  requests made: ${client.getStats().requests}. Live test mode: ${config.live.testMode}`);
} catch (err) {
  console.error(`✖ Bluesky request failed: HTTP ${err.status} ${err.code}. ${err.message}`);
  if (HINTS[err.status]) console.error(`  Hint: ${HINTS[err.status]}`);
  process.exit(1);
}
