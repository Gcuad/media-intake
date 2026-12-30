import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { readVersionedJson, writeJson } from './files.mjs';

export const LEDGER_VERSION = 1;

export async function hashFile(filePath, { signal } = {}) {
  // Streamed, because videos can be larger than Node can hold in one piece.
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash, { signal });
  return 'sha256:' + hash.digest('hex');
}

const isEntries = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export function readLedger(path, { mustExist } = {}) {
  return readVersionedJson(path, { label: 'ledger', version: LEDGER_VERSION, key: 'entries', isValid: isEntries, mustExist })
    ?? { version: LEDGER_VERSION, entries: {} };
}

export function writeLedger(path, ledger, expected) {
  writeJson(path, ledger, expected);
}

export function hasSeen(ledger, hash) {
  return Object.hasOwn(ledger.entries, hash);
}

export function recordSeen(ledger, hash, entry) {
  ledger.entries[hash] = entry;
}
