// Minimal structured logger. Never log post text, excerpts, drafts, tokens or credentials.
// Any field whose key looks sensitive is redacted defensively.

const REDACT_KEYS = /^(text|excerpt|content|message|draft|body|password|token|authorization|apikey|api_key|secret|accessjwt|refreshjwt)$/i;

function redact(value, depth = 0) {
  if (value == null || depth > 4) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = REDACT_KEYS.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function write(level, msg, fields) {
  if (process.env.NODE_ENV === 'test' && level !== 'error') return;
  const line = { ts: new Date().toISOString(), level, msg, ...redact(fields || {}) };
  (level === 'error' ? console.error : console.log)(JSON.stringify(line));
}

export const logger = {
  info: (msg, fields) => write('info', msg, fields),
  warn: (msg, fields) => write('warn', msg, fields),
  error: (msg, fields) => write('error', msg, fields),
};

export { redact };
