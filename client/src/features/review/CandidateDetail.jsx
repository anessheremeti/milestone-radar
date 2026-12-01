import { useState } from 'react';
import { IconEye, IconLink, IconSparkle } from '../../components/Icons.jsx';
import { Button, ClassificationPill, ErrorNote, Notice, ReviewPill, SafetyPill, SourceTag, SyntheticPill, useToast } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { dateTime, eventLabel, flagLabel, pct } from '../../utils/format.js';
import { MessageAssistant } from '../messaging/MessageAssistant.jsx';

const BD_LABELS = {
  confidence: 'Classification confidence',
  explicitness: 'Explicitness of event',
  offering_relevance: 'Relevance to offering',
  context_sufficiency: 'Context sufficiency',
};

export function CandidateDetail({ id, user, draftingDisabled, onChanged }) {
  const toast = useToast();
  const { data: c, error, loading, reload } = useAsync(({ signal }) => api.candidate(id, { signal }), [id]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(null);
  const [context, setContext] = useState(null);
  const canReview = user.role !== 'analyst';

  async function decide(decision) {
    setBusy(decision);
    try {
      await api.review(id, decision, note || undefined);
      setNote('');
      toast(decision === 'pending' ? 'Candidate reopened' : `Candidate ${decision}`);
      await reload();
      onChanged();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function loadContext() {
    setBusy('context');
    try {
      setContext(await api.context(id));
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  }

  if (loading && !c) return <div className="card card-pad"><div className="skeleton" style={{ height: 260 }} /></div>;
  if (error) return <ErrorNote error={error} />;
  if (!c) return null;
  const a = c.assessment;
  // Live test mode blocks drafting for real people only; synthetic candidates stay draftable.
  const draftingBlocked = draftingDisabled && !c.is_synthetic;
  if (!a) {
    return <Notice kind="warn">This candidate has no assessment yet, so it cannot be reviewed. It is removed automatically.</Notice>;
  }

  return (
    <div className="detail">
      <section className="card">
        <div className="card-head">
          <div className="row">
            <SourceTag source={c.source} />
            {c.is_synthetic && <SyntheticPill />}
            <ReviewPill value={c.review_status} />
          </div>
          <span className="small muted">Retained until {dateTime(c.expires_at)}</span>
        </div>
        <div className="card-pad stack">
          <div className="section-label">Source content · redacted excerpt</div>
          <blockquote className="quote" style={{ margin: 0 }}>{c.excerpt}</blockquote>
          <div className="row small muted">
            <span>Posted {dateTime(c.post_created_at)}</span>
            <span>·</span>
            <span>Language: {c.language}</span>
            <span>·</span>
            {c.post_url ? (
              <a href={c.post_url} target="_blank" rel="noopener noreferrer nofollow" className="row" style={{ gap: 4 }}>
                <IconLink width={13} height={13} /> Public post reference
              </a>
            ) : (
              <span className="mono">{c.source_uri}</span>
            )}
          </div>
          {canReview && (
            <div className="row">
              <Button className="sm" loading={busy === 'context'} onClick={loadContext}>
                <IconEye width={14} height={14} /> Check post still exists and load context
              </Button>
              {context && (
                <span className="small muted">
                  {context.exists ? 'The post is still public.' : 'The post was deleted or is no longer available. Dismiss this candidate.'}
                  {context.parent_text && ` Replying to: "${context.parent_text.slice(0, 120)}…"`} (not stored)
                </span>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="card card-pad stack">
        <div className="row spread">
          <div className="section-label">
            <IconSparkle width={14} height={14} /> AI-generated assessment
          </div>
          <div className="row">
            <ClassificationPill value={a.classification} />
            <SafetyPill flags={a.safety_flags} />
          </div>
        </div>
        <div className="ai-box">
          <dl className="kv" style={{ margin: 0 }}>
            <div>
              <dt>Event category</dt>
              <dd>{eventLabel(a.event_category)}</dd>
            </div>
            <div>
              <dt>Confidence</dt>
              <dd>{pct(a.confidence)}</dd>
            </div>
            <div>
              <dt>Relevance score</dt>
              <dd>{a.relevance_score ?? 'Not scored'}</dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd className="mono" style={{ fontWeight: 500 }}>{a.model}</dd>
            </div>
          </dl>
          {a.reasoning_summary && (
            <p className="small">
              <b>AI summary:</b> {a.reasoning_summary}
            </p>
          )}
          {a.safety_flags.length > 0 && (
            <div className="row">
              {a.safety_flags.map((f) => (
                <span key={f} className="pill hold">
                  {flagLabel(f)}
                </span>
              ))}
            </div>
          )}
          {a.decision_reasons.length > 0 && (
            <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
              {a.decision_reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
        </div>
        {a.score_breakdown && (
          <div className="breakdown" aria-label="Score breakdown">
            {a.score_breakdown.map((b) => (
              <div className="bd-row" key={b.key} title={`value ${pct(b.value)} × weight ${pct(b.weight)} = ${b.contribution} points`}>
                <span>{BD_LABELS[b.key] || b.key}</span>
                <div className="bd-track">
                  <div className="bd-fill" style={{ width: `${b.value * 100}%` }} />
                </div>
                <span className="num small muted">
                  {b.contribution.toFixed(1)} pts · {Math.round(b.weight * 100)}%
                </span>
              </div>
            ))}
          </div>
        )}
        <p className="tiny muted">
          AI output is a suggestion. It is not a fact about the person and not evidence that they need insurance. Rules: {a.rules_version} · prompt: {a.prompt_version}
        </p>
      </section>

      {canReview && (
        <section className="card card-pad stack">
          <h2>Your decision</h2>
          <input className="input" placeholder="Optional note (no personal details)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="row">
            {c.review_status === 'pending' ? (
              <>
                <Button className="ok" loading={busy === 'approved'} onClick={() => decide('approved')}>
                  Approve as relevant
                </Button>
                <Button className="danger" loading={busy === 'rejected'} onClick={() => decide('rejected')}>
                  Reject
                </Button>
                <Button loading={busy === 'dismissed'} onClick={() => decide('dismissed')}>
                  Dismiss
                </Button>
              </>
            ) : (
              <>
                <span className="small muted">Decided {dateTime(c.reviewed_at)}.</span>
                {(c.review_status === 'approved' || user.role === 'admin') && (
                  <Button className="sm" loading={busy === 'pending'} onClick={() => decide('pending')}>
                    Reopen
                  </Button>
                )}
                {c.review_status === 'approved' && (
                  <Button className="sm danger" loading={busy === 'rejected'} onClick={() => decide('rejected')}>
                    Reject
                  </Button>
                )}
              </>
            )}
          </div>
          {a.classification === 'HOLD' && <Notice kind="warn">This candidate is on hold. Message drafting stays disabled even if you approve it.</Notice>}
        </section>
      )}

      {canReview && a.classification === 'ALLOW_REVIEW' && a.message_generation_allowed && !draftingBlocked && (
        <MessageAssistant candidate={c} onChanged={reload} />
      )}
      {draftingBlocked && a.classification === 'ALLOW_REVIEW' && (
        <Notice kind="warn">Reply suggestions for real people are disabled in live technical test mode. Set LIVE_DRAFTING_ENABLED=true on the server to allow them.</Notice>
      )}
    </div>
  );
}
