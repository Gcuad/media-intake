import { beforeEach, describe, expect, it, vi } from 'vitest';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { runIntake } from '../lib/intake.mjs';
import { resolveConfig } from '../lib/config.mjs';
import { createItem, emptyManifest, readManifest, writeManifest } from '../lib/manifest.mjs';
import { hashFile } from '../lib/hash.mjs';
import { FIXTURES } from './fixtures/make-fixtures.mjs';

const now = '2026-01-15';
let root, from, config;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'intake with space '));
  from = join(root, 'drop');
  await mkdir(from);
  config = resolveConfig({ categories: ['food'], customFields: ['photographer'] }, root);
});

const drop = (fixture, name = fixture) => copyFile(join(FIXTURES, fixture), join(from, name));
const intake = (options = {}) => runIntake({ config, from, now, ...options });
const items = async () => (await readManifest(config.manifestPath)).items;
const exists = (path) => access(path).then(() => true, () => false);

describe('runIntake', () => {
  it('creates missing output folders and records a photo in the manifest', async () => {
    await drop('hero-2400.jpg');
    const r = await intake();
    expect(r.accepted).toEqual([{ file: 'hero-2400.jpg', target: 'hero-2400.jpg', slot: 'hero' }]);
    expect(await items()).toEqual([{
      file: '/images/hero-2400.jpg', slot: 'hero', category: null, alt: 'Image pending description',
      width: 2400, height: 1600, hash: await hashFile(join(FIXTURES, 'hero-2400.jpg')),
      addedAt: now, small: false, fields: { photographer: null },
    }]);
    expect(await readFile(config.reportPath, 'utf8')).toContain('hero-2400.jpg');
  });

  it('uses the configured placeholder, thresholds and public path', async () => {
    config = resolveConfig({
      placeholderAlt: 'TODO', publicImagePath: 'https://cdn.example.com/i',
      thresholds: { minWidth: 100, smallWidth: 200, heroWidth: 300 },
    }, root);
    await drop('tiny-320.jpg');
    await intake();
    expect((await items())[0]).toMatchObject({
      alt: 'TODO', slot: 'hero', file: 'https://cdn.example.com/i/tiny-320.jpg',
    });
  });

  it('rejects images below the resolution floor and does not copy them', async () => {
    await drop('tiny-320.jpg');
    const r = await intake();
    expect(r.rejected).toHaveLength(1);
    expect(await readdir(config.imageDir)).toEqual([]);
  });

  it('flags an accepted mid-size image as small', async () => {
    await drop('mid-1000.jpg');
    expect((await intake()).small).toEqual([{ file: 'mid-1000.jpg', width: 1000 }]);
  });

  it('skips a published file on a second run', async () => {
    await drop('gallery-1600.jpg');
    await intake();
    const second = await intake();
    expect(second.skipped).toHaveLength(1);
    expect(second.accepted).toHaveLength(0);
  });

  it('skips a byte-identical duplicate within a single run', async () => {
    await drop('dupe-a.jpg');
    await drop('dupe-b.jpg');
    const expected = [{ file: 'dupe-b.jpg', reason: 'duplicate of another file in this folder' }];
    expect((await intake({ dryRun: true })).skipped).toEqual(expected);
    const r = await intake();
    expect(r.accepted).toHaveLength(1);
    expect(r.skipped).toEqual(expected);
  });

  it('skips a file recorded in the manifest even if the ledger is missing', async () => {
    await drop('hero-2400.jpg');
    const manifest = emptyManifest();
    manifest.items.push(createItem({
      file: '/images/hero-2400.jpg', slot: 'hero', alt: 'x', width: 2400, height: 1600,
      hash: await hashFile(join(FIXTURES, 'hero-2400.jpg')), addedAt: now, small: false,
    }));
    await writeManifest(config.manifestPath, manifest);
    const r = await intake();
    expect(r.skipped).toHaveLength(1);
    expect(await items()).toHaveLength(1);
  });

  it('writes nothing at all in dry-run mode', async () => {
    await drop('hero-2400.jpg');
    await drop('clip-1080p.mp4');
    const r = await intake({ dryRun: true });
    expect(r.accepted).toHaveLength(2);
    expect(await readdir(root)).toEqual(['drop']);
  });

  it('leaves the originals byte-identical', async () => {
    for (const f of ['with-gps.jpg', 'wide.bmp', 'tiny-320.jpg', 'clip-short.mp4']) await drop(f);
    const snapshot = async () => Promise.all((await readdir(from)).map(async (n) => [n, await hashFile(join(from, n))]));
    const before = await snapshot();
    await intake();
    expect(await snapshot()).toEqual(before);
  }, 60000);

  it('converts a BMP to JPEG', async () => {
    await drop('wide.bmp');
    const r = await intake();
    expect(r.accepted[0].target).toBe('wide.jpg');
    expect(await sharp(join(config.imageDir, 'wide.jpg')).metadata()).toMatchObject({ format: 'jpeg', width: 1600 });
  });

  it('applies the resolution floor to a BMP', async () => {
    await drop('tiny.bmp');
    expect((await intake()).rejected[0].reason).toMatch(/900px/);
  });

  it('carries on past a file it cannot read', async () => {
    await writeFile(join(from, 'broken.jpg'), 'not an image');
    await drop('hero-2400.jpg');
    const r = await intake();
    expect(r.rejected.map((x) => x.file)).toEqual(['broken.jpg']);
    expect(r.accepted).toHaveLength(1);
  });

  it('leaves no partial output behind for a truncated photo', async () => {
    const whole = await readFile(join(FIXTURES, 'hero-2400.jpg'));
    await writeFile(join(from, 'cut-off.jpg'), whole.subarray(0, whole.length / 2));
    const r = await intake();
    expect(r.rejected.map((x) => x.file)).toEqual(['cut-off.jpg']);
    expect(await readdir(config.imageDir)).toEqual([]);
  });

  it('keeps local folder names out of the report', async () => {
    for (const f of ['hero-2400.jpg', 'tiny-320.jpg']) await drop(f);
    await copyFile(new URL('./fixtures/sample.heic', import.meta.url), join(from, 'phone.heic'));
    await writeFile(join(from, 'broken.jpg'), 'not an image');
    await writeFile(join(from, 'broken.mp4'), 'not a video');
    await writeFile(join(from, 'broken.bmp'), 'not a bitmap');
    await mkdir(join(from, 'folder.jpg'));
    // A file that cannot be opened: the system error quotes its full path.
    if (process.platform !== 'win32') await symlink(join(from, 'gone'), join(from, 'missing.jpg'));
    const r = await intake();
    expect(r.rejected).toHaveLength(process.platform === 'win32' ? 6 : 7);
    const report = await readFile(config.reportPath, 'utf8');
    expect(report).toContain('`media-manifest.json`');
    expect(report).not.toContain('intake with space');
  }, 60000);

  it('reports a video with its poster but keeps it out of the manifest', async () => {
    await drop('clip-short.mp4');
    const r = await intake();
    expect(r.videos).toEqual([{
      file: 'clip-short.mp4', destination: '/videos/clip-short.mp4', poster: '/videos/clip-short-poster.jpg',
    }]);
    expect((await readdir(config.videoDir)).sort()).toEqual(['clip-short-poster.jpg', 'clip-short.mp4']);
    expect(await items()).toEqual([]);
  }, 60000);

  it('rejects a video over the configured size limit', async () => {
    config = resolveConfig({ maxVideoMB: 0.001 }, root);
    await drop('clip-1080p.mp4');
    const r = await intake();
    expect(r.rejected[0].reason).toMatch(/0\.001MB limit/);
    expect(await readdir(config.videoDir)).toEqual([]);
  }, 60000);
});

describe('file name collisions', () => {
  it('keeps both photos when two sources would get the same output name', async () => {
    await drop('hero-2400.jpg', 'photo.jpg');
    await drop('source.png', 'photo.png');
    const r = await intake();
    const targets = r.accepted.map((a) => a.target);
    expect(targets[0]).toBe('photo.jpg');
    expect(targets[1]).toMatch(/^photo-[0-9a-f]{8}\.jpg$/);
    expect((await readdir(config.imageDir)).sort()).toEqual([...targets].sort());
  });

  it('never overwrites a photo published by an earlier run', async () => {
    await drop('hero-2400.jpg', 'IMG_0001.jpg');
    await intake();
    const published = await hashFile(join(config.imageDir, 'IMG_0001.jpg'));
    await drop('gallery-1600.jpg', 'IMG_0001.jpg');
    const r = await intake();
    expect(r.accepted[0].target).toMatch(/^IMG_0001-[0-9a-f]{8}\.jpg$/);
    expect(await hashFile(join(config.imageDir, 'IMG_0001.jpg'))).toBe(published);
  });

  it('reports the same names in a dry run as in a real run', async () => {
    await drop('hero-2400.jpg', 'photo.jpg');
    await drop('source.png', 'PHOTO.png');
    const dry = await intake({ dryRun: true });
    expect((await intake()).accepted).toEqual(dry.accepted);
  });
});

describe('protecting the originals', () => {
  it('refuses an output folder that is the intake folder', async () => {
    config = resolveConfig({ imageDir: 'drop' }, root);
    await drop('hero-2400.jpg');
    await expect(intake()).rejects.toThrow(/"imageDir".*intake folder/);
  });

  it('refuses a report, manifest or video folder inside the intake folder', async () => {
    for (const key of ['reportPath', 'manifestPath', 'ledgerPath', 'videoDir']) {
      config = resolveConfig({ [key]: 'drop/x' }, root);
      await expect(intake()).rejects.toThrow(new RegExp(`"${key}".*intake folder`));
    }
  });

  it.skipIf(process.platform === 'win32')('sees through a symlink to the intake folder', async () => {
    await symlink(from, join(root, 'link'));
    config = resolveConfig({ imageDir: 'link/out' }, root);
    await expect(intake()).rejects.toThrow(/"imageDir".*intake folder/);
  });
});

describe('missing ffmpeg', () => {
  const withoutFfmpeg = async (fn) => {
    vi.stubEnv('PATH', from);
    try { return await fn(); } finally { vi.unstubAllEnvs(); }
  };

  it('stops before writing anything when the folder has a video or a BMP', async () => {
    await drop('hero-2400.jpg');
    await drop('wide.bmp');
    await withoutFfmpeg(() => expect(intake()).rejects.toThrow(/ffmpeg/));
    expect(await exists(config.imageDir)).toBe(false);
  });

  it('is not needed for a folder of ordinary photos', async () => {
    await drop('hero-2400.jpg');
    const r = await withoutFfmpeg(() => intake());
    expect(r.accepted).toHaveLength(1);
  });
});
