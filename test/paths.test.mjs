import { beforeEach, describe, expect, it, vi } from 'vitest';
import { statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileKey, resolveOutputs } from '../lib/paths.mjs';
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
