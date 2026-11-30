import { createHash, randomUUID } from 'node:crypto';

/** One-way reference for suppression / de-duplication. Not reversible to the source identifier. */
export function hashRef(value, salt = 'amanet-suppression-v1') {
  return createHash('sha256').update(`${salt}:${value}`).digest('hex');
}

export const newId = () => randomUUID();
