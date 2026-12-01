// "How this decision was made": the safety gate's recorded checks, stage by stage.
// Renders assessment.decision_trace (server/src/services/safety/gate.js). Wording lives here;
// the stored trace holds only check ids and numbers.

import { useState } from 'react';
import { IconAlert, IconBan, IconCheck, IconInfo, IconPause } from '../../components/Icons.jsx';
import { Notice } from '../../components/ui.jsx';
import { eventLabel, pct } from '../../utils/format.js';

const DECISION = { ALLOW_REVIEW: 'Eligible for review', HOLD: 'On hold', EXCLUDE: 'Excluded' };

const STAGES = [
  { id: 'rules', title: 'Safety rules', sub: 'Deterministic, before any AI call' },
  { id: 'ai', title: 'AI classification', sub: 'Schema-validated model output' },
  { id: 'gate', title: 'Safety gate', sub: 'Checks after the AI. The model can only make the decision stricter' },
];

// What each result means, with an icon AND a text label (never colour alone).
const RESULTS = {
  pass: { label: 'Passed', Icon: IconCheck, tone: 'ok' },
  flag: { label: 'Flagged', Icon: IconAlert, tone: 'hold' },
  hold: { label: 'Raised to On hold', Icon: IconPause, tone: 'hold' },
  exclude: { label: 'Excluded', Icon: IconBan, tone: 'excl' },
  info: { label: 'Recorded', Icon: IconInfo, tone: 'info' },
  skipped: { label: 'Skipped: already stricter', Icon: IconInfo, tone: 'neutral' },
};

const categories = (list = []) => list.map(eventLabel).join(', ');

/**
 * Human wording for each check id. `d` is the step's data (ids and numbers only).
 * Each label names the CHECK, never its outcome: the result column says what happened,
 * so a label can never contradict its result.
 */
const CHECKS = {
  // stage 1: rules
  sensitive_circumstances: (d) =>
    d?.categories ? `Sensitive circumstances: ${categories(d.categories)} found. The text was never sent to the AI` : 'Sensitive circumstances (bereavement, illness, hardship…)',
  minor: () => 'Mentions of a minor',
  injection_pattern: () => 'Prompt-injection patterns in the text',
  special_category: () => 'Special-category references (health, religion, ethnicity…)',
  fiction: () => 'Fiction or game',
  // stage 2: ai
  not_called: () => 'AI not called: the rules decided before any text left the system',
  output_valid: () => 'AI output matches the required schema',
  recommendation: (d) => `AI recommendation: ${DECISION[d.classification] || d.classification} · ${eventLabel(d.event_category)} · ${pct(d.confidence)} confident`,
  // stage 3: gate
  sensitive_signals: (d) => (d?.signals ? `Sensitive signals reported by the AI: ${categories(d.signals)}` : 'Sensitive signals reported by the AI'),
  sensitive_category: (d) => `Sensitive event category (${eventLabel(d.category)})`,
  relevant_event: () => 'A relevant life event is described',
  model_recommendation: (d) => `The AI's own recommendation (${DECISION[d.classification] || d.classification})`,
  ai_instructions: () => 'Instructions aimed at an AI system',
  confidence: (d) => `Confidence ${pct(d.value)} ${d.value >= d.threshold ? '≥' : '<'} threshold ${pct(d.threshold)}`,
  // 'und' is the ISO 639 code for "undetermined": not a mismatch, so it passes.
  language: (d) => `Language: ${!d.detected || d.detected === 'und' ? 'not determined by the AI' : `detected ${d.detected}`}, expected ${d.expected}`,
  approved_category: (d) => `Approved review category (${eventLabel(d.category)})`,
  injection: () => 'Prompt-injection flag (from the rules or the AI)',
  special_category_flag: () => 'Special-category flag',
  fiction_flag: () => 'Fiction or game flag',
  final_category: (d) => `Final category is eligible (${eventLabel(d.category)})`,
};

// Gate checks reuse two rule ids ('special_category', 'fiction'); keep their wording distinct.
const describe = (s) => {
  const key = s.stage === 'gate' && (s.check === 'special_category' || s.check === 'fiction') ? `${s.check}_flag` : s.check;
  return (CHECKS[key] || (() => s.check.replace(/_/g, ' ')))(s.data);
};

function Step({ s }) {
  const r = RESULTS[s.result] || RESULTS.info;
  return (
    <li className={`trace-step ${r.tone}`}>
      <r.Icon className="trace-icon" aria-hidden="true" />
      <span className="trace-text">{describe(s)}</span>
      <span className="trace-result">{r.label}</span>
    </li>
  );
}

function Summary({ trace }) {
  const { ai_recommendation: ai, final, overridden } = trace;
  return (
    <div className={`trace-summary ${overridden ? 'overridden' : ''}`}>
      <div className="trace-verdicts">
        <span>
          <span className="trace-k">AI suggested</span> <b>{ai ? DECISION[ai] : 'Not called'}</b>
        </span>
        <span aria-hidden="true" className="trace-arrow">→</span>
        <span>
          <span className="trace-k">Safety gate decided</span> <b>{DECISION[final]}</b>
        </span>
      </div>
      <p className="small">
        {overridden
          ? 'The gate overrode the AI. Every signal can only make a decision stricter, and the most restrictive one wins.'
          : ai
            ? 'The gate agreed with the AI. No check required a stricter decision.'
            : 'No AI recommendation was used. The deterministic checks decided.'}
      </p>
    </div>
  );
}

export function DecisionTrace({ assessment: a }) {
  const [showAll, setShowAll] = useState(false);
  const trace = a.decision_trace;

  // Candidates stored before tracing existed: show what was recorded, and say so.
  if (!trace?.steps) {
    return (
      <section className="card card-pad stack" aria-labelledby="trace-title">
        <h2 id="trace-title">How this decision was made</h2>
        <Notice>This candidate was assessed before decision tracing was added. Only the recorded reasons are available.</Notice>
        {a.decision_reasons.length > 0 ? (
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {a.decision_reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        ) : (
          <p className="small muted">No check raised the decision.</p>
        )}
      </section>
    );
  }

  const notable = (s) => s.result !== 'pass';
  const total = trace.steps.length;
  const passed = trace.steps.filter((s) => s.result === 'pass').length;

  return (
    <section className="card card-pad stack" aria-labelledby="trace-title">
      <div className="row spread">
        <h2 id="trace-title">How this decision was made</h2>
        <span className="small muted">
          {total} checks · {passed} passed
        </span>
      </div>
      <Summary trace={trace} />

      <ol className="trace-stages">
        {STAGES.map((stage, i) => {
          const steps = trace.steps.filter((s) => s.stage === stage.id);
          if (steps.length === 0) return null;
          const shown = showAll ? steps : steps.filter(notable);
          const hidden = steps.length - shown.length;
          return (
            <li key={stage.id} className="trace-stage">
              <div className="trace-stage-head">
                <span className="trace-n" aria-hidden="true">
                  {i + 1}
                </span>
                <div>
                  <h3>{stage.title}</h3>
                  <p className="tiny muted">{stage.sub}</p>
                </div>
              </div>
              <ul className="trace-steps">
                {shown.map((s, j) => (
                  <Step key={`${s.check}-${j}`} s={s} />
                ))}
                {hidden > 0 && (
                  <li className="trace-step ok collapsed">
                    <IconCheck className="trace-icon" aria-hidden="true" />
                    <span className="trace-text">
                      {hidden} more check{hidden === 1 ? '' : 's'} passed
                    </span>
                  </li>
                )}
              </ul>
            </li>
          );
        })}
        <li className="trace-stage">
          <div className="trace-stage-head">
            <span className="trace-n" aria-hidden="true">
              4
            </span>
            <div>
              <h3>Relevance score</h3>
              <p className="tiny muted">Orders the queue. Only eligible candidates are scored, and only after every safety check</p>
            </div>
          </div>
          <p className="small trace-score">
            {a.relevance_score != null ? (
              <>
                Scored <b>{a.relevance_score}</b>/100 from the weighted factors shown in the assessment above ({a.scoring_version}).
              </>
            ) : (
              'Not scored: this candidate is not eligible, so the score was never computed.'
            )}
          </p>
        </li>
      </ol>

      <div className="row spread">
        <button type="button" className="btn ghost sm" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
          {showAll ? 'Show only checks that acted' : `Show all ${total} checks`}
        </button>
        <span className="tiny muted">
          {a.rules_version} · {trace.version} · no post text is stored in the trace
        </span>
      </div>
    </section>
  );
}
