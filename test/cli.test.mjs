import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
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
    expect(spawnSync(link, ['--help'], { cwd: dir, encoding: 'utf8' }).stdout).toContain('--dry-run');
  });

  it.each([
    ['no --from', [], /--from/],
    ['an unknown option', ['--form=x'], /--form/],
    ['a missing intake folder', ['--from=nope'], /folder not found.*nope/i],
    ['a folder without --from', ['drop'], /--from="drop"/],
    ['a folder with a space and no quotes', ['--from=client', 'photos', '2026'], /--from="client photos 2026"/],
    ['a missing folder in the home folder', ['--from=~/no such folder here'], /folder not found: (?!.*~)/i],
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

  it('does not let debug settings write files among the originals', async () => {
    const drop = join(dir, 'drop');
    await copyFile(join(FIXTURES, 'clip-short.mp4'), join(drop, 'a.mp4'));
    await copyFile(join(FIXTURES, 'hero-2400.jpg'), join(drop, 'b.jpg'));
    await writeFile(join(drop, 'keep.txt'), 'an original');
    await writeFile(join(dir, 'x.mjs'), 'export default {};');
    for (const FFREPORT of ['level=32', 'file=keep.txt']) {
      for (const extra of [['--dry-run'], []]) {
        const r = spawnSync(process.execPath, [BIN, '--from=.', '--config=../x.mjs', ...extra], {
          cwd: drop, encoding: 'utf8', env: { ...process.env, FFREPORT, VIPS_PROFILE: '1' },
        });
        expect(r.status).toBe(0);
      }
    }
    expect((await readdir(drop)).sort()).toEqual(['a.mp4', 'b.jpg', 'keep.txt']);
    expect(await readFile(join(drop, 'keep.txt'), 'utf8')).toBe('an original');
  }, 60000);

  it('exits 1 when a file was rejected', async () => {
    await copyFile(join(FIXTURES, 'tiny-320.jpg'), join(dir, 'drop', 'tiny-320.jpg'));
    expect(cli(['--from=drop', '--dry-run']).status).toBe(1);
    expect(cli(['--from=drop']).status).toBe(1);
  });

  it.each([
    ['a manifest whose items are not a list', async () => writeFile(join(dir, 'media-manifest.json'), '{"version":1,"items":{}}'), /items/],
    ['a manifest with a strange version', async () => writeFile(join(dir, 'media-manifest.json'), '{"version":{"toString":1},"items":[]}'), /version/],
    ['a ledger that is a list', async () => writeFile(join(dir, '.media-intake-ledger.json'), '{"version":1,"entries":[]}'), /entries/],
    ['a file where a folder is needed', async () => writeFile(join(dir, 'public'), ''), /public/],
    ['a folder where the report should go', async () => mkdir(join(dir, 'media-intake-report.md')), /reportPath/],
  ])('explains %s without a stack trace, before publishing anything', async (_label, prepare, message) => {
    await copyFile(join(FIXTURES, 'hero-2400.jpg'), join(dir, 'drop', 'a.jpg'));
    await prepare();
    const r = cli(['--from=drop']);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(message);
    expect(r.stderr).not.toMatch(/^\s+at /m);
    expect((await readdir(join(dir, 'public', 'images')).catch(() => []))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('explains an unreadable intake folder', async () => {
    await chmod(join(dir, 'drop'), 0);
    const r = cli(['--from=drop']);
    await chmod(join(dir, 'drop'), 0o700);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/permission denied/);
    expect(r.stderr).not.toMatch(/^\s+at /m);
  });

  // Windows ends a process without letting it clean up, so this cannot hold there.
  it.skipIf(process.platform === 'win32').each([['SIGINT', 130], ['SIGTERM', 143]])('cleans up after %s and can be run again', async (signal, code) => {
    await copyFile(join(FIXTURES, 'hero-2400.jpg'), join(dir, 'drop', 'a.jpg'));
    await copyFile(join(FIXTURES, 'clip-long.mp4'), join(dir, 'drop', 'b.mp4'));
    const child = spawn(process.execPath, [BIN, '--from=drop'], { cwd: dir });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    const videoDir = join(dir, 'public', 'videos');
    await vi.waitFor(async () => expect((await readdir(videoDir)).length).toBeGreaterThan(0), { timeout: 20000, interval: 5 });
    child.kill(signal);
    const [status] = await once(child, 'close');
    expect(status).toBe(code);
    expect(stderr).toMatch(/run the same command again/i);
    expect(await readdir(videoDir)).toEqual([]);
    expect((await readdir(dir)).filter((n) => /lock|tmp/.test(n))).toEqual([]);
    const { items } = JSON.parse(await readFile(join(dir, 'media-manifest.json'), 'utf8'));
    expect(items.map((i) => i.file)).toEqual(['/images/a.jpg']);

    // A shorter clip under the same name, so that the second run is quick.
    await copyFile(join(FIXTURES, 'clip-short.mp4'), join(dir, 'drop', 'b.mp4'));
    const again = cli(['--from=drop']);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('Skipped: 1');
    expect((await readdir(videoDir)).sort()).toEqual(['b-poster.jpg', 'b.mp4']);
  }, 60000);

  it.skipIf(process.platform === 'win32')('refuses a second run while the first is working', async () => {
    await mkdir(join(dir, 'drop2'));
    await copyFile(join(FIXTURES, 'clip-long.mp4'), join(dir, 'drop', 'a.mp4'));
    await copyFile(join(FIXTURES, 'hero-2400.jpg'), join(dir, 'drop2', 'b.jpg'));
    const first = spawn(process.execPath, [BIN, '--from=drop'], { cwd: dir, stdio: 'ignore' });
    const closed = once(first, 'close');
    const videoDir = join(dir, 'public', 'videos');
    await vi.waitFor(async () => expect((await readdir(videoDir)).length).toBeGreaterThan(0), { timeout: 20000, interval: 5 });
    const second = cli(['--from=drop2']);
    first.kill('SIGINT');
    expect((await closed)[0]).toBe(130);
    expect(second.status).toBe(2);
    expect(second.stderr).toMatch(/Another run/);
    expect(await readdir(join(dir, 'public', 'images'))).toEqual([]);
  }, 60000);

  it('never loses an entry when two runs overlap', async () => {
    await mkdir(join(dir, 'drop2'));
    await copyFile(join(FIXTURES, 'hero-2400.jpg'), join(dir, 'drop', 'same.jpg'));
    await copyFile(join(FIXTURES, 'gallery-1600.jpg'), join(dir, 'drop2', 'same.jpg'));
    const statuses = await Promise.all(['drop', 'drop2'].map(async (from) => {
      const child = spawn(process.execPath, [BIN, `--from=${from}`], { cwd: dir, stdio: 'ignore' });
      return (await once(child, 'close'))[0];
    }));
    const { items } = JSON.parse(await readFile(join(dir, 'media-manifest.json'), 'utf8'));
    expect(items).toHaveLength(statuses.filter((s) => s === 0).length);
    expect(await readdir(join(dir, 'public', 'images'))).toHaveLength(items.length);
  });
});
