import { useState } from 'react';
import { useAsync } from '../../hooks/useAsync.js';
import { IconAlert, IconLink, IconLock, IconRefresh, IconSparkle } from '../../components/Icons.jsx';
import { Button, Notice, useToast } from '../../components/ui.jsx';
import { api } from '../../services/api.js';
import { dateTime } from '../../utils/format.js';

// Two kinds of suggestion per person. Limits mirror the server guardrails (300 = Bluesky post limit).
const KINDS = {
  public_reply: {
    label: 'Public reply',
    noun: 'reply',
    max: 300,
    empty: 'No reply yet. The assistant reads what this person wrote and suggests a short, genuine reply for their thread. Replies never pitch products.',
  },
  direct_message: {
    label: 'Direct message',
    noun: 'message',
    max: 600,
    empty: 'No message yet. Messages respond to what this person wrote, identify AMANET honestly, avoid pressure and include an opt-out.',
  },
};

// Why the server used a pre-approved template instead of the AI suggestion (see server messaging service).
const FALLBACK_NOTES = {
  guardrails: 'The AI suggestions did not pass the communication guardrails, so a pre-approved template is shown instead.',
  provider_error: 'The AI provider was unavailable, so a pre-approved template is shown instead.',
  invalid_output: 'The AI returned an unusable answer, so a pre-approved template is shown instead.',
};

const STATUS = {
  draft: ['neutral', 'Draft'],
  approved_not_sent: ['ok', 'Approved, not sent'],
  sending: ['info', 'Posting…'],
  sent: ['ok', 'Posted'],
  retracted: ['neutral', 'Deleted'],
  rejected: ['excl', 'Rejected'],
};

// Readable reasons for a failed send (codes come from the server, never content).
const SEND_ERRORS = {
  post_unavailable: 'the original post was deleted or is no longer visible',
  replies_disabled: 'the author restricted who can reply',
  bluesky_rejected: 'Bluesky refused the reply',
  bluesky_unavailable: 'Bluesky was unavailable',
  send_failed: 'an unexpected error',
};

/** at://did/app.bsky.feed.post/rkey → https://bsky.app/profile/did/post/rkey (null for dry runs). */
const postWebUrl = (uri) => {
  const m = /^at:\/\/(did:[^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri || '');
  return m ? `https://bsky.app/profile/${m[1]}/post/${m[2]}` : null;
};

const isTemplate = (draft) => draft?.generator?.startsWith('template');
const kindOf = (draft) => draft.kind || 'direct_message'; // drafts from before migration 0009
const graphemes = (t) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(t)].length;

export function MessageAssistant({ candidate, onChanged }) {
  const [kind, setKind] = useState('public_reply');
  const outbound = useAsync(() => api.outboundStatus(), [candidate.id]);
  const drafts = candidate.drafts || [];
  const countOf = (k) => drafts.filter((d) => kindOf(d) === k).length;

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2 className="row" style={{ gap: 8 }}>
            <IconSparkle width={16} height={16} /> Reply assistant
          </h2>
          <p>
            Suggestions based on what this person said, for you to edit.{' '}
            {outbound.data?.enabled ? 'Approved public replies can be posted after a final confirmation; messages are copy-only.' : 'AMANET never posts or sends anything.'}
          </p>
        </div>
        <div className="tabs" role="tablist" aria-label="Suggestion type">
          {Object.entries(KINDS).map(([k, v]) => (
            <button key={k} role="tab" aria-selected={kind === k} className={`tab ${kind === k ? 'active' : ''}`} onClick={() => setKind(k)}>
              {v.label}
              {countOf(k) > 0 && <span className="n">{countOf(k)}</span>}
            </button>
          ))}
        </div>
      </div>
      {/* keyed by kind: each tab keeps its own text/edit state */}
      <DraftPanel
        key={kind}
        kind={kind}
        candidate={candidate}
        drafts={drafts.filter((d) => kindOf(d) === kind)}
        outbound={outbound.data}
        onChanged={async () => {
          await onChanged();
          outbound.reload();
        }}
      />
    </section>
  );
}

function DraftPanel({ kind, candidate, drafts, outbound, onChanged }) {
  const toast = useToast();
  const meta = KINDS[kind];
  const current = drafts[0] || null;
  const [text, setText] = useState(current?.text || '');
  const [busy, setBusy] = useState(null);
  const [violations, setViolations] = useState(current?.guardrail_violations || []);
  const [lastGen, setLastGen] = useState(null); // details of the most recent generation (not stored)
  const [confirming, setConfirming] = useState(null); // 'send' | 'retract' while the confirmation is open
  const dirty = current && text !== current.text;
  const closed = ['rejected', 'dismissed'].includes(candidate.review_status);
  const length = graphemes(text);

  async function act(name, fn) {
    setBusy(name);
    try {
      const out = await fn();
      if (out?.text !== undefined) setText(out.text);
      if (out?.guardrail_violations) setViolations(out.guardrail_violations);
      await onChanged();
      return out;
    } catch (e) {
      if (e.details?.violations) setViolations(e.details.violations);
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  }

  const generate = () =>
    act('gen', () => api.generateDraft(candidate.id, { kind })).then((r) => {
      if (!r) return;
      setLastGen(r);
      if (r.fallback_reason) toast(`AI ${meta.noun} not usable. A safe template was used instead.`);
    });
  const save = () => act('save', () => api.editDraft(current.id, text)).then((r) => r && toast(r.guardrail_violations.length ? 'Saved. Fix the issues below before approval.' : 'Saved'));
  const approve = () => act('approve', () => api.approveDraft(current.id)).then((r) => r && toast(`${meta.label} approved. It has not been ${kind === 'public_reply' ? 'posted' : 'sent'}.`));
  const reject = () => act('reject', () => api.rejectDraft(current.id));
  const canSend = kind === 'public_reply' && Boolean(outbound?.enabled) && Boolean(outbound.kinds?.includes(kind));
  const dryRun = outbound?.mode === 'dry_run';
  const send = () =>
    act('send', () => api.sendDraft(current.id)).then((r) => {
      setConfirming(null);
      if (r) toast(r.dry_run ? 'Dry run: recorded as posted, but nothing was published.' : 'Reply posted to Bluesky.');
    });
  const retract = () =>
    act('retract', () => api.retractDraft(current.id)).then((r) => {
      setConfirming(null);
      if (r) toast('Reply deleted.');
    });
  const copy = async () => {
    await navigator.clipboard.writeText(current.text);
    toast('Copied. You are responsible for the channel, consent and disclosure.');
  };

  const [cls, label] = current ? STATUS[current.status] : [];

  return (
    <div className="card-pad stack">
      {!current ? (
        <div className="row spread">
          <span className="small muted">{meta.empty}</span>
          <Button className="primary" loading={busy === 'gen'} onClick={generate} disabled={closed}>
            Suggest {meta.noun}
          </Button>
        </div>
      ) : (
        <>
          <div className="row spread">
            <span className="row tiny muted" style={{ gap: 6 }}>
              <span className={`pill ${isTemplate(current) ? 'neutral' : 'info'}`}>{isTemplate(current) ? 'Template' : 'AI suggestion'}</span>
              <span className="mono">{current.generator}</span> · {current.edited_by_human ? 'edited by a person' : 'unedited'} · {dateTime(current.updated_at)}
            </span>
            <span className={`pill ${cls}`}>{label}</span>
          </div>
          <textarea
            className="textarea"
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={current.status !== 'draft'}
            maxLength={900}
            aria-label={meta.label}
            style={kind === 'public_reply' ? { minHeight: 90 } : undefined}
          />
          <div className="row spread tiny muted">
            <span>{kind === 'public_reply' ? 'Posted from your account as a reply in their thread, if you choose to.' : 'A private first-contact message, if you choose to send one.'}</span>
            <span style={length > meta.max ? { color: 'var(--danger, #b42318)', fontWeight: 600 } : undefined}>
              {length}/{meta.max}
            </span>
          </div>
          {lastGen?.id === current.id && lastGen.fallback_reason && <Notice kind="warn">{FALLBACK_NOTES[lastGen.fallback_reason] || FALLBACK_NOTES.invalid_output}</Notice>}
          {lastGen?.id === current.id && lastGen.source === 'ai' && (
            <p className="tiny muted" style={{ margin: 0 }}>
              Passed all guardrails{lastGen.attempts > 1 ? ` after ${lastGen.attempts - 1} automatic revision${lastGen.attempts > 2 ? 's' : ''}` : ' on the first try'}.
              {lastGen.tone_notes && ` Tone: ${lastGen.tone_notes}`}
            </p>
          )}
          {violations.length > 0 && (
            <div className="stack" style={{ gap: 4 }}>
              {violations.map((v, i) => (
                <div className="violation" key={`${v.id}-${i}`}>
                  <IconAlert width={14} height={14} /> {v.message}
                </div>
              ))}
            </div>
          )}
          <div className="draft-status">
            <IconLock width={14} height={14} />
            {current.status === 'sent' ? (
              <b>
                Posted on {dateTime(current.sent_at)}
                {String(current.sent_uri).startsWith('at://dry-run/') ? ' (dry run: nothing was published).' : '.'}
              </b>
            ) : current.status === 'retracted' ? (
              <b>Posted, then deleted on {dateTime(current.retracted_at)}.</b>
            ) : current.status === 'approved_not_sent' ? (
              <b>Approved by a person on {dateTime(current.approved_at)}. Not sent.</b>
            ) : (
              <b>Not sent.</b>
            )}
            <span>
              {canSend
                ? `Only approved public replies can be posted, one per person, at most ${outbound.maxPerHour} per hour.`
                : kind === 'direct_message'
                  ? 'Messages are never sent from AMANET. Copy the text if appropriate.'
                  : 'Posting is turned off. Copy the text if appropriate.'}
            </span>
          </div>
          {current.send_error && current.status === 'approved_not_sent' && (
            <Notice kind="warn">The last attempt to post failed: {SEND_ERRORS[current.send_error] || current.send_error}. Nothing was posted.</Notice>
          )}
          {confirming && (
            <div className="notice warn stack" role="alertdialog" aria-label="Confirm" style={{ gap: 8 }}>
              {confirming === 'send' ? (
                <span>
                  {dryRun ? <b>Dry run. </b> : null}
                  This {dryRun ? 'simulates a public reply' : 'publicly replies'} to this person on Bluesky from the AMANET account, exactly as written above.
                  {` ${outbound.remaining} of ${outbound.maxPerHour} posts left this hour.`}
                </span>
              ) : (
                <span>This deletes the posted reply from Bluesky. People may already have seen it.</span>
              )}
              <div className="row">
                <Button className="sm" onClick={() => setConfirming(null)}>
                  Cancel
                </Button>
                <Button
                  className={confirming === 'send' ? 'sm primary' : 'sm danger'}
                  loading={busy === confirming}
                  onClick={confirming === 'send' ? send : retract}
                  disabled={confirming === 'send' && outbound.remaining < 1}
                >
                  {confirming === 'send' ? (dryRun ? 'Confirm (dry run)' : 'Confirm and post') : 'Delete reply'}
                </Button>
              </div>
            </div>
          )}
          {current.status === 'draft' ? (
            <div className="row spread">
              <div className="row">
                <Button className="sm" loading={busy === 'gen'} onClick={generate}>
                  <IconRefresh width={14} height={14} /> Regenerate
                </Button>
                <Button className="sm" loading={busy === 'save'} onClick={save} disabled={!dirty}>
                  Save edits
                </Button>
              </div>
              <div className="row">
                <Button className="danger" loading={busy === 'reject'} onClick={reject}>
                  Reject
                </Button>
                <Button
                  className="primary"
                  loading={busy === 'approve'}
                  onClick={approve}
                  disabled={dirty || candidate.review_status !== 'approved'}
                  title={candidate.review_status !== 'approved' ? 'Approve the candidate first' : undefined}
                >
                  Approve
                </Button>
              </div>
            </div>
          ) : (
            <div className="row spread">
              <Button className="sm" loading={busy === 'gen'} onClick={generate} disabled={closed}>
                New {meta.noun}
              </Button>
              {current.status === 'sending' && canSend && (
                // Normally transient. If the server restarted mid-post, the server allows a retry after
                // two minutes, with the same record key, so it can never post twice.
                <Button className="sm" loading={busy === 'send'} onClick={send}>
                  Retry posting
                </Button>
              )}
              {current.status === 'sent' && canSend && (
                <div className="row">
                  {postWebUrl(current.sent_uri) && (
                    <a className="btn sm" href={postWebUrl(current.sent_uri)} target="_blank" rel="noopener noreferrer nofollow">
                      <IconLink width={13} height={13} /> View reply
                    </a>
                  )}
                  <Button className="sm danger" onClick={() => setConfirming('retract')} disabled={Boolean(confirming)}>
                    Delete reply
                  </Button>
                </div>
              )}
              {current.status === 'approved_not_sent' && (
                <div className="row">
                  {canSend && (
                    <Button className="sm primary" onClick={() => setConfirming('send')} disabled={Boolean(confirming) || candidate.review_status !== 'approved'}>
                      Post reply{dryRun ? ' (dry run)' : ''}
                    </Button>
                  )}
                  {kind === 'public_reply' && candidate.post_url && (
                    <a className="btn sm" href={candidate.post_url} target="_blank" rel="noopener noreferrer nofollow">
                      <IconLink width={13} height={13} /> Open post to reply
                    </a>
                  )}
                  <Button className="sm" onClick={copy}>
                    Copy text
                  </Button>
                </div>
              )}
            </div>
          )}
          {current.status === 'draft' && candidate.review_status !== 'approved' && (
            <p className="tiny muted">Approve the candidate above before approving a suggestion. Save any edits first.</p>
          )}
        </>
      )}
      <Notice kind="warn">
        Approval doesn't make contact lawful. Before replying or messaging, confirm the channel, the legal basis, the platform rules and the person's preferences with compliance.
      </Notice>
    </div>
  );
}
