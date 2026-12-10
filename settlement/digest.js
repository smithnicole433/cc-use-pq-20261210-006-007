import { createHash } from 'node:crypto';
import { normalized } from '../terms/checks.js';

export function digest(payload) {
  return createHash('sha256').update(JSON.stringify(normalized(payload))).digest('hex');
}
