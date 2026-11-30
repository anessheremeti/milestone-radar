// AT Protocol TID ("timestamp identifier"), the record-key format of app.bsky.feed.post.
// 64-bit integer: 0 | 53-bit microseconds since the Unix epoch | 10-bit clock id, written as
// 13 characters of base32-sortable. Spec: https://atproto.com/specs/tid
//
// AMANET reserves a TID before posting and reuses it on retries: the PDS refuses a second record
// with the same key, so a retried send can never create a duplicate reply.

import { randomInt } from 'node:crypto';

const ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';
export const TID_RE = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

let lastMicros = 0n;

/** @param {{ nowMs?: number, clockId?: number }} [opts] */
export function newTid({ nowMs = Date.now(), clockId = randomInt(1024) } = {}) {
  let micros = BigInt(Math.trunc(nowMs)) * 1000n;
  if (micros <= lastMicros) micros = lastMicros + 1n; // monotonic within this process
  lastMicros = micros;
  let n = (micros << 10n) | BigInt(clockId & 1023);
  let out = '';
  for (let i = 0; i < 13; i += 1) {
    out = ALPHABET[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out;
}
