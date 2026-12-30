import { beforeEach, describe, expect, it, vi } from 'vitest';
import { statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path, { join } from 'node:path';
import { fileKey, isWithin, resolveOutputs } from '../lib/paths.mjs';
import { useProject } from './project.mjs';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, statSync: vi.fn(actual.statSync) };
});

const project = useProject();

// Some network drives report 0 as the identity of every file and folder.
describe('a drive without file identities', () => {
  beforeEach(async () => {
    const actual = await vi.importActual('node:fs');
    statSync.mockImplementation((...args) => {
      const found = actual.statSync(...args);
      return found && { dev: found.dev, ino: 0n };
    });
  });

  it('accepts ordinary settings', async () => {
    await mkdir(join(project.root, 'public'));
    await expect(resolveOutputs(project.from, project.config)).resolves.toBeTruthy();
  });

  it('still refuses the originals and a shared file by their paths', async () => {
    project.configure({ imageDir: 'drop/x' });
    await expect(resolveOutputs(project.from, project.config)).rejects.toThrow(/intake folder/);
    if (process.platform !== 'win32') {
      project.configure({ reportPath: 'drop/..\\report.md' });
      await expect(resolveOutputs(project.from, project.config)).rejects.toThrow(/intake folder/);
    }
    expect(fileKey(join(project.root, 'a.json'))).toBe(fileKey(join(project.root, 'A.json')));
    expect(fileKey(join(project.root, 'a.json'))).not.toBe(fileKey(join(project.from, 'a.json')));
  });
});

// Windows path rules, with drives whose top folder has no identity.
describe('Windows drives without file identities', () => {
  const load = async (ids = {}) => {
    vi.resetModules();
    vi.doMock('node:path', () => ({ ...path.win32, default: path.win32 }));
    vi.doMock('node:fs', () => ({ statSync: (p) => (/^\w:\\$|^\\\\\w+\\\w+\\$/.test(p) || p in ids ? { dev: 0n, ino: ids[p] ?? 0n } : undefined) }));
    try { return await import('../lib/paths.mjs'); } finally { vi.doUnmock('node:path'); vi.doUnmock('node:fs'); }
  };

  it('tells drives and network shares apart', async () => {
    const win = await load();
    const paths = ['Y:\\site\\a.json', 'Z:\\site\\a.json', '\\\\nas1\\share\\site\\a.json', '\\\\nas2\\share\\site\\a.json'];
    expect(new Set(paths.map(win.fileKey)).size).toBe(4);
    expect(win.fileKey('Y:\\Site\\A.json')).toBe(win.fileKey('y:\\site\\a.json'));
    expect(win.isWithin(win.fileKey('Y:\\public'), win.fileKey('Z:\\public\\images'))).toBe(false);
    expect(win.isWithin(win.fileKey('Y:\\public'), win.fileKey('Y:\\public\\images'))).toBe(true);
  });

  it('does not confuse a folder that has an identity with one that has not', async () => {
    const win = await load({ 'Y:\\site': 7n });
    expect(win.fileKey('Y:\\site\\a.json')).not.toBe(win.fileKey('Z:\\site\\a.json'));
    const folder = win.fileKey(process.cwd().replaceAll('/', '\\'));
    expect(win.isWithin(folder, win.fileKey('Y:\\site\\a.json'))).toBe(false);
  });
});
