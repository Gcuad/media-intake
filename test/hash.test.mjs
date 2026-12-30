import { describe, expect, it, beforeAll } from 'vitest';
import { link, mkdtemp, readFile, readdir, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashFile, readLedger, writeLedger, hasSeen, recordSeen } from '../lib/hash.mjs';
import { FIXTURES } from './fixtures/make-fixtures.mjs';

const F = FIXTURES;

describe('hashFile', () => {
  it('returns a sha256-prefixed hex digest', async () => {
    const h = await hashFile(join(F, 'gallery-1600.jpg'));
    expect(h).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('matches the published SHA-256 test value', async () => {
    const p = join(await mkdtemp(join(tmpdir(), 'abc-')), 'abc');
    await writeFile(p, 'abc');
    expect(await hashFile(p)).toBe('sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  // Sparse on macOS and Linux, so it takes no real disk space there.
  it.skipIf(process.platform === 'win32')('hashes a file over 2 GiB', async () => {
    const p = join(await mkdtemp(join(tmpdir(), 'big-')), 'big');
    await writeFile(p, '');
    await truncate(p, 2 ** 31 + 1);
    expect(await hashFile(p)).toMatch(/^sha256:/);
  }, 60000);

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

  it('replaces the file instead of writing into it, and leaves no temp file', async () => {
    const own = await mkdtemp(join(tmpdir(), 'atomic-'));
    const p = join(own, 'ledger.json');
    await writeFile(p, 'old');
    await link(p, join(own, 'other-name'));
    await writeLedger(p, { version: 1, entries: {} });
    expect(await readFile(join(own, 'other-name'), 'utf8')).toBe('old');
    expect(await readdir(own)).toEqual(['ledger.json', 'other-name']);
  });

  it('rejects a ledger whose entries are a list, which could not store anything', async () => {
    const p = join(dir, 'list.json');
    await writeFile(p, '{"version":1,"entries":[]}');
    await expect((async () => readLedger(p))()).rejects.toThrow(/list\.json.*entries/);
  });
});
