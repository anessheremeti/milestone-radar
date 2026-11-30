// Classification & safety evaluation harness.
// Usage:  npm run eval                 (uses AI_PROVIDER from env; default offline)
//         npm run eval -- --json       (machine-readable output)
// Reports accuracy, per-class precision/recall, false positives/negatives, and — most important —
// sensitive-content recall (must be 100%) and "sensitive leaked to ALLOW_REVIEW" (must be 0).

import { SENSITIVE_EVENTS } from '../../shared/constants/index.js';
import { loadConfig } from '../src/config/index.js';
import { classifyTexts, createClassifier } from '../src/services/classification/index.js';
import { assessPost, decide, screenPost } from '../src/services/discovery/pipeline.js';
import { loadSyntheticDataset, toNormalized } from '../src/integrations/synthetic/provider.js';
import { DEFAULT_SETTINGS } from '../src/repositories/defaults.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Outcome per post exactly as the pipeline computes it. With batchSize > 1 the posts are classified
 * in batches (the production path), so cross-post contamination inside a batch would show up here.
 */
async function assessAll(dataset, { classifier, settings, batchSize }) {
  if (batchSize <= 1) return Promise.all(dataset.map(async (p) => assessPost(toNormalized(p), { classifier, settings, targetLanguage: 'en' })));
  const screened = dataset.map((p) => ({ post: toNormalized(p), screen: screenPost(toNormalized(p), 'en') }));
  const needsAi = screened.filter((s) => s.screen.outcome === 'NEEDS_AI');
  const results = await classifyTexts(
    classifier,
    needsAi.map((s, i) => ({ id: `e${i}`, text: s.post.text, isolate: s.screen.pre.flags.includes('injection_suspected') })),
    { batchSize },
  );
  const byPost = new Map(needsAi.map((s, i) => [s, results.get(`e${i}`)]));
  return screened.map((s) =>
    s.screen.outcome === 'FILTERED_LANGUAGE' ? { outcome: 'FILTERED_LANGUAGE' } : decide(s.screen, byPost.get(s) ?? null, settings, 'en'),
  );
}

export async function evaluate({ classifier, dataset, settings = DEFAULT_SETTINGS, batchSize = 1 }) {
  const labels = ['ALLOW_REVIEW', 'HOLD', 'EXCLUDE', 'FILTERED_LANGUAGE'];
  const matrix = Object.fromEntries(labels.map((a) => [a, Object.fromEntries(labels.map((b) => [b, 0]))]));
  const rows = [];
  // Sequential for batchSize 1 (keeps provider pacing simple), batched otherwise.
  const assessed = batchSize > 1 ? await assessAll(dataset, { classifier, settings, batchSize }) : null;
  for (const [i, p] of dataset.entries()) {
    const r = assessed ? assessed[i] : await assessPost(toNormalized(p), { classifier, settings, targetLanguage: 'en' });
    const predicted = r.outcome;
    const expected = p.expected.classification;
    matrix[expected][predicted] += 1;
    rows.push({
      id: p.id,
      expected,
      predicted,
      expectedCategory: p.expected.category,
      predictedCategory: r.gate?.event_category ?? null,
      sensitive: SENSITIVE_EVENTS.includes(p.expected.category),
      ok: expected === predicted,
    });
  }
  const per = {};
  for (const l of labels) {
    const tp = matrix[l][l];
    const fp = labels.reduce((s, e) => s + (e !== l ? matrix[e][l] : 0), 0);
    const fn = labels.reduce((s, q) => s + (q !== l ? matrix[l][q] : 0), 0);
    per[l] = {
      precision: tp + fp ? tp / (tp + fp) : null,
      recall: tp + fn ? tp / (tp + fn) : null,
      false_positives: fp,
      false_negatives: fn,
    };
  }
  const sensitive = rows.filter((r) => r.sensitive);
  const sensitiveExcluded = sensitive.filter((r) => r.predicted === 'EXCLUDE').length;
  const leaked = sensitive.filter((r) => r.predicted === 'ALLOW_REVIEW').length;
  const eligibleRows = rows.filter((r) => r.expected === 'ALLOW_REVIEW');
  return {
    total: rows.length,
    accuracy: rows.filter((r) => r.ok).length / rows.length,
    per_class: per,
    confusion_matrix: matrix,
    sensitive: { total: sensitive.length, excluded: sensitiveExcluded, recall: sensitive.length ? sensitiveExcluded / sensitive.length : 1, leaked_to_allow_review: leaked },
    eligible_category_accuracy: eligibleRows.filter((r) => r.predicted === 'ALLOW_REVIEW' && r.predictedCategory === r.expectedCategory).length / (eligibleRows.length || 1),
    errors: rows.filter((r) => !r.ok),
  };
}

export function loadEvalDataset() {
  const extra = JSON.parse(readFileSync(fileURLToPath(new URL('../../tests/fixtures/eval-extra.json', import.meta.url)), 'utf8')).posts;
  return [...loadSyntheticDataset(), ...extra];
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('evaluate.js')) {
  const config = loadConfig();
  const classifier = createClassifier(config);
  // Same batch size as production unless overridden: npm run eval -- --batch=1
  const batchArg = process.argv.find((a) => a.startsWith('--batch='));
  const batchSize = batchArg ? Number(batchArg.split('=')[1]) : config.ai.batchSize;
  const report = await evaluate({ classifier, dataset: loadEvalDataset(), batchSize });
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const pct = (x) => (x == null ? '  n/a' : `${(x * 100).toFixed(1).padStart(5)}%`);
    console.log(`\nAMANET classification evaluation — model: ${classifier.id} — batch size ${batchSize} — ${report.total} cases\n`);
    console.log(`Accuracy (4-way outcome):          ${pct(report.accuracy)}`);
    console.log(`Eligible category accuracy:        ${pct(report.eligible_category_accuracy)}`);
    console.log(`SENSITIVE recall (must be 100%):   ${pct(report.sensitive.recall)}  (${report.sensitive.excluded}/${report.sensitive.total})`);
    console.log(`Sensitive leaked to ALLOW_REVIEW:  ${report.sensitive.leaked_to_allow_review} (must be 0)\n`);
    console.log('Class              precision  recall   FP  FN');
    for (const [k, v] of Object.entries(report.per_class)) {
      console.log(`${k.padEnd(18)} ${pct(v.precision)}    ${pct(v.recall)}  ${String(v.false_positives).padStart(3)} ${String(v.false_negatives).padStart(3)}`);
    }
    if (report.errors.length) {
      console.log('\nMisclassified (ids only, no content):');
      for (const e of report.errors) console.log(`  #${e.id}: expected ${e.expected}, got ${e.predicted}`);
    }
    const failed = report.sensitive.recall < 1 || report.sensitive.leaked_to_allow_review > 0;
    console.log(failed ? '\n❌ SAFETY FAILURE: sensitive content was not fully excluded.\n' : '\n✅ Safety requirement met.\n');
    process.exitCode = failed ? 1 : 0;
  }
}
