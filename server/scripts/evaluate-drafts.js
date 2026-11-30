// Reply/message suggestion evaluation: runs the REAL generator (configured AI_PROVIDER) on the
// eligible posts of the synthetic dataset, for both kinds (public reply + direct message), and
// reports how often the AI produces a guardrail-compliant, contextual suggestion.
//
// Usage:  npm run eval:drafts                         (8 posts × both kinds)
//         npm run eval:drafts -- --posts=21 --show
//         npm run eval:drafts -- --kind=public_reply --json --min-ai=0.8
//
// Privacy: only fictional posts from database/seeds/synthetic-posts.json are used, redacted exactly
// like stored excerpts. Exit code 1 if any final suggestion fails the guardrails (must never happen:
// the template fallback is compliant by construction) or if the AI acceptance rate is below --min-ai.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DRAFT_KINDS } from '../../shared/constants/index.js';
import { loadConfig } from '../src/config/index.js';
import { DEFAULT_SETTINGS } from '../src/repositories/defaults.js';
import { createAIClient } from '../src/services/aiClient.js';
import { checkDraft } from '../src/services/messaging/guardrails.js';
import { createDraftGenerator, guardrailContext } from '../src/services/messaging/index.js';
import { redactExcerpt } from '../src/services/privacy/index.js';

const DATASET = new URL('../../database/seeds/synthetic-posts.json', import.meta.url);

/** Eligible synthetic posts as candidates (same shape the review service passes in). */
export function loadEligibleCandidates(limit = Infinity) {
  const { posts } = JSON.parse(readFileSync(DATASET, 'utf8'));
  return posts
    .filter((p) => p.expected?.classification === 'ALLOW_REVIEW' && (p.langs || ['en']).includes('en'))
    .slice(0, limit)
    .map((p) => ({
      id: p.id,
      is_synthetic: true,
      review_status: 'pending',
      excerpt: redactExcerpt(p.text),
      assessment: { classification: 'ALLOW_REVIEW', message_generation_allowed: true, event_category: p.expected.category },
    }));
}

export async function evaluateDrafts({ config, brand = DEFAULT_SETTINGS.brand, candidates = loadEligibleCandidates(8), kinds = DRAFT_KINDS, deps = {} }) {
  const client = createAIClient(config, deps);
  let calls = 0;
  // Count model calls without changing behaviour.
  const counted = client && { ...client, complete: (...a) => ((calls += 1), client.complete(...a)) };
  const gen = createDraftGenerator(config, { ...deps, aiClient: counted });

  const rows = [];
  for (const candidate of candidates) {
    for (const kind of kinds) {
      const started = Date.now();
      const out = await gen.generate({ candidate, brand, kind });
      rows.push({
        post: candidate.id,
        category: candidate.assessment.event_category,
        kind,
        source: out.source,
        attempts: out.attempts,
        fallback_reason: out.fallback_reason,
        compliant: checkDraft(out.text, brand, guardrailContext(candidate, kind)).ok, // independent re-check
        ms: Date.now() - started,
        excerpt: candidate.excerpt,
        text: out.text,
      });
    }
  }

  const summarise = (list) => {
    const ai = list.filter((r) => r.source === 'ai');
    const fallbacks = {};
    for (const r of list) if (r.fallback_reason) fallbacks[r.fallback_reason] = (fallbacks[r.fallback_reason] || 0) + 1;
    return {
      suggestions: list.length,
      ai_accepted_rate: list.length ? ai.length / list.length : 0,
      first_try_rate: list.length ? ai.filter((r) => r.attempts === 1).length / list.length : 0,
      fallbacks,
      non_compliant_final: list.filter((r) => !r.compliant).length, // must be 0
      avg_ms: list.length ? Math.round(list.reduce((s, r) => s + r.ms, 0) / list.length) : 0,
    };
  };

  return {
    generator: client ? `${client.provider}:${client.model}` : 'offline (templates only)',
    model_calls: calls,
    ...summarise(rows),
    by_kind: Object.fromEntries(kinds.map((k) => [k, summarise(rows.filter((r) => r.kind === k))])),
    rows,
  };
}

const pct = (x) => `${(x * 100).toFixed(1)}%`;

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
  const kinds = args.kind ? [args.kind] : DRAFT_KINDS;
  const report = await evaluateDrafts({ config: loadConfig(), candidates: loadEligibleCandidates(Number(args.posts || 8)), kinds });

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`\nSuggestion evaluation · ${report.generator} · ${report.suggestions} suggestions, ${report.model_calls} model calls`);
    for (const [kind, s] of Object.entries(report.by_kind)) {
      console.log(`\n  ${kind}`);
      console.log(`    AI accepted           ${pct(s.ai_accepted_rate)}  (first try ${pct(s.first_try_rate)})`);
      console.log(`    template fallbacks    ${JSON.stringify(s.fallbacks)}`);
      console.log(`    non-compliant final   ${s.non_compliant_final}  (must be 0)`);
      console.log(`    avg time              ${s.avg_ms} ms`);
    }
    if (args.show) {
      for (const r of report.rows) {
        console.log(`\n[${r.post} · ${r.category} · ${r.kind}] ${r.source}, ${r.attempts} call(s)${r.fallback_reason ? `, fallback: ${r.fallback_reason}` : ''}`);
        console.log(`  post:  ${r.excerpt}`);
        console.log(`  reply: ${r.text.replace(/\n/g, '\n         ')}`);
      }
    }
  }

  const minAi = args['min-ai'] !== undefined ? Number(args['min-ai']) : 0;
  if (report.non_compliant_final > 0 || report.ai_accepted_rate < minAi) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
