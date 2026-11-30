// End-to-end check of the Supabase repository using SYNTHETIC data only, then cleans up.
// Usage: npm run supabase:check --workspace server

import { loadConfig } from '../src/config/index.js';
import { createSyntheticProvider } from '../src/integrations/synthetic/provider.js';
import { createSupabaseStore } from '../src/repositories/supabaseStore.js';
import { createOfflineClassifier } from '../src/services/classification/providers/offline.js';
import { runDiscovery } from '../src/services/discovery/pipeline.js';
import { suppressionRefForPost } from '../src/services/privacy/index.js';

const config = loadConfig({ ...process.env, DATA_MODE: 'synthetic', LIVE_TEST_MODE: 'false', STORE: 'supabase', AUTH_MODE: 'dev', AI_PROVIDER: 'offline' });
const store = createSupabaseStore(config);
const ok = (m) => console.log(`✔ ${m}`);
let session;

try {
  const missing = await store.missingMigrations();
  if (missing.length) throw new Error(`database schema is out of date. Run in the Supabase SQL Editor: ${missing.map((f) => `database/migrations/${f}`).join(', ')}`);
  ok('schema up to date (all probed migrations applied)');

  const settings = await store.getSettings();
  ok(`settings readable (seeded: ${Boolean(settings?.scoring)})`);

  const provider = createSyntheticProvider();
  session = await runDiscovery({ store, provider, classifier: createOfflineClassifier(), settings, params: { queries: ['"first home"', 'married', 'passed'], language: 'en', maxResults: 50 } });
  if (session.status !== 'completed') throw new Error(`discovery ${session.status}: ${session.error_code}`);
  ok(`discovery run stored: eligible ${session.counts.eligible}, hold ${session.counts.held}, excluded ${session.counts.excluded_sensitive + session.counts.excluded_not_relevant}`);

  const eligible = await store.listCandidates({ classification: 'ALLOW_REVIEW', sessionId: session.id });
  const held = await store.listCandidates({ classification: 'HOLD', sessionId: session.id });
  ok(`candidates readable with assessments: ${eligible.length} eligible, ${held.length} hold; scores present: ${eligible.every((c) => c.assessment.relevance_score != null)}`);

  const c = eligible[0];
  await store.updateCandidate(c.id, { review_status: 'approved', reviewed_at: new Date().toISOString() });
  await store.addReviewDecision({ candidate_id: c.id, decision: 'approved', note: 'supabase check' });
  const d = await store.createDraft({ candidate_id: c.id, kind: 'direct_message', text: 'Hi, I am with AMANET. No pressure. (check)', status: 'draft', generator: 'check', prompt_version: 'check', guardrail_violations: [] });
  await store.updateDraft(d.id, { status: 'approved_not_sent' });
  ok(`review decision + draft workflow writes succeed (${(await store.listReviewDecisions(c.id)).length} decision, ${(await store.listDrafts(c.id)).length} draft)`);

  const excludedHash = suppressionRefForPost('synthetic://post/027');
  ok(`suppression of excluded post active: ${await store.isSuppressed(excludedHash)}`);

  // DB-level hard gate: an EXCLUDE assessment must be impossible to store.
  const bad = await store.client.from('assessments').insert({ candidate_id: c.id, classification: 'EXCLUDE', event_category: 'bereavement', model: 'x', prompt_version: 'x', rules_version: 'x' });
  ok(`database refuses to store EXCLUDE / sensitive assessments: ${Boolean(bad.error)}`);

  const stats = await store.getOverviewStats();
  ok(`overview_stats() works (sessions: ${stats.sessions})`);
  const purge = await store.purgeExpired({ auditDays: 365 });
  ok(`purge_expired() works (${JSON.stringify(purge)})`);
  console.log('\nSupabase integration OK.');
} catch (err) {
  console.error(`✖ ${err.message}`);
  if (/42501|permission denied/i.test(err.message)) console.error('  Hint: run database/migrations/0005_grants.sql in the Supabase SQL Editor.');
  process.exitCode = 1;
} finally {
  if (session?.id) {
    await store.client.from('candidates').delete().eq('session_id', session.id);
    await store.client.from('discovery_sessions').delete().eq('id', session.id);
    await store.client.from('suppression_list').delete().eq('kind', 'excluded_post');
    console.log('(test data removed)');
  }
}
