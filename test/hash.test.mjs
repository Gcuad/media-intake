import { describe, expect, it, beforeAll, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { hashFile, readLedger, writeLedger, hasSeen, recordSeen } from '../lib/hash.mjs';
import { FIXTURES } from './fixtures/make-fixtures.mjs';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, rename: vi.fn(actual.rename) };
});

const F = FIXTURES;

describe('hashFile', () => {
  it('returns a sha256-prefixed hex digest', async () => {
    const h = await hashFile(join(F, 'gallery-1600.jpg'));
    expect(h).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('gives identical hashes for byte-identical files', async () => {
    const a = await hashFile(join(F, 'dupe-a.jpg'));
    const b = await hashFile(join(F, 'dupe-b.jpg'));
    expect(a).toBe(b);
  });

  it('gives different hashes for different files', async () => {
    const a = await hashFile(join(F, 'dupe-a.jpg'));
    const b = await hashFile(join(F, 'hero-2400.jpg'));
    expect(a).not.toBe(b);
  });
});

describe('ledger', () => {
  let dir;
  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'ledger-')); });

  it('returns an empty ledger when the file does not exist', async () => {
    const l = await readLedger(join(dir, 'missing.json'));
    expect(l).toEqual({ version: 1, entries: {} });
  });

  it('round-trips through write and read', async () => {
    const p = join(dir, 'ledger.json');
    const l = { version: 1, entries: {} };
    recordSeen(l, 'sha256:abc', { source: 'a.jpg', target: 'b.jpg', addedAt: '2026-01-15' });
    await writeLedger(p, l);
    expect(await readLedger(p)).toEqual(l);
  });

  it('hasSeen reports membership', () => {
    const l = { version: 1, entries: {} };
    expect(hasSeen(l, 'sha256:abc')).toBe(false);
    recordSeen(l, 'sha256:abc', { source: 'a.jpg', target: 'b.jpg', addedAt: '2026-01-15' });
    expect(hasSeen(l, 'sha256:abc')).toBe(true);
  });

  it('writes temp file in destination directory before atomic rename', async () => {
    const { rename } = await import('node:fs/promises');
    const p = join(dir, 'atomic.json');
    await writeLedger(p, { version: 1, entries: {} });
    expect(rename).toHaveBeenCalled();
    const [tempPath] = rename.mock.calls[0];
    expect(dirname(tempPath)).toBe(dirname(p));
  });
});
