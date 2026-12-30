import { beforeEach, describe, expect, it } from 'vitest';
import { copyFile, mkdir, mkdtemp, readdir, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES } from './fixtures/make-fixtures.mjs';

const BIN = fileURLToPath(new URL('../bin/media-intake.mjs', import.meta.url));
let dir;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cli with space '));
  await mkdir(join(dir, 'drop'));
});

const cli = (args, bin = BIN) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8' });

describe('media-intake command', () => {
  it('prints help', () => {
    const r = cli(['--help']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('--dry-run');
  });

  it('runs through a symlink in a folder with a space, as npm installs it', async () => {
    const link = join(dir, 'media-intake');
    // Windows needs admin rights for symlinks; npm uses .cmd shims there instead.
    if (process.platform === 'win32') return;
    await symlink(BIN, link);
    expect(cli(['--help'], link).stdout).toContain('--dry-run');
  });

  it.each([
    ['no --from', [], /--from/],
    ['an unknown option', ['--form=x'], /--form/],
    ['a missing intake folder', ['--from=nope'], /folder not found.*nope/i],
    ['a missing config file', ['--from=drop', '--config=nope.mjs'], /config file not found/i],
  ])('explains %s without a stack trace and exits 2', (_label, args, message) => {
    const r = cli(args);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(message);
    expect(r.stderr).not.toMatch(/^\s+at /m);
  });

  it('runs with a config file and exits 0', async () => {
    await copyFile(join(FIXTURES, 'hero-2400.jpg'), join(dir, 'drop', 'hero-2400.jpg'));
    await writeFile(join(dir, 'media-intake.config.mjs'), `export default { imageDir: 'out' };`);
    const r = cli(['--from=drop']);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Accepted: 1');
    expect(await readdir(join(dir, 'out'))).toEqual(['hero-2400.jpg']);
  });

  it('exits 1 when a file was rejected', async () => {
    await copyFile(join(FIXTURES, 'tiny-320.jpg'), join(dir, 'drop', 'tiny-320.jpg'));
    expect(cli(['--from=drop', '--dry-run']).status).toBe(1);
  });
});
