import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readVersionedJson, writeJsonAtomic } from './json-file.mjs';

export const LEDGER_VERSION = 1;

export async function hashFile(filePath) {
  const buf = await readFile(filePath);
  return 'sha256:' + createHash('sha256').update(buf).digest('hex');
}

export async function readLedger(path) {
  return await readVersionedJson(path, { label: 'Ledger', version: LEDGER_VERSION, key: 'entries' })
    ?? { version: LEDGER_VERSION, entries: {} };
}

export async function writeLedger(path, ledger) {
  await writeJsonAtomic(path, ledger);
}

export function hasSeen(ledger, hash) {
  return Object.hasOwn(ledger.entries, hash);
}

export function recordSeen(ledger, hash, entry) {
  ledger.entries[hash] = entry;
}
