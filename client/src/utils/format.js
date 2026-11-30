import { EVENT_LABELS } from '../../../shared/constants/index.js';

export const eventLabel = (c) => EVENT_LABELS[c] || c;

export const pct = (x) => (x == null ? '—' : `${Math.round(Number(x) * 100)}%`);

export function relTime(iso) {
  if (!iso) return '—';
  const diff = (Date.now() - Date.parse(iso)) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  return `${Math.floor(diff / 86400)} d ago`;
}

export const dateTime = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export const FLAG_LABELS = {
  injection_suspected: 'Possible prompt injection',
  special_category_reference: 'Special-category reference',
  fiction_or_game: 'Fiction / game',
  invalid_model_output: 'AI output invalid',
  minor_involved: 'Minor involved',
};
export const flagLabel = (f) => FLAG_LABELS[f] || f.replace(/^(rule|model):/, '').replace(/_/g, ' ');

export const ROLE_LABELS = { admin: 'Admin', reviewer: 'Reviewer', analyst: 'Analyst (read-only)' };
