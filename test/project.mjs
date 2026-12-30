import { beforeEach } from 'vitest';
import { access, copyFile, mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveConfig } from '../lib/config.mjs';
import { runIntake } from '../lib/intake.mjs';
import { readManifest } from '../lib/manifest.mjs';
import { FIXTURES } from './fixtures/make-fixtures.mjs';

export const now = '2026-01-15';
export const exists = (path) => access(path).then(() => true, () => false);

// A fresh project folder with an empty intake folder for every test.
export function useProject() {
  const project = {
    configure: (raw) => { project.config = resolveConfig(raw, project.root); },
    drop: (fixture, name = fixture) => copyFile(join(FIXTURES, fixture), join(project.from, name)),
    intake: (options = {}) => runIntake({ config: project.config, from: project.from, now, ...options }),
    items: async () => readManifest(project.config.manifestPath).items,
  };
  beforeEach(async () => {
    project.root = await mkdtemp(join(tmpdir(), 'intake with space '));
    project.from = join(project.root, 'drop');
    await mkdir(project.from);
    project.configure({ categories: ['food'], customFields: ['photographer'] });
  });
  return project;
}
