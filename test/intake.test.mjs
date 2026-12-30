import { describe, expect, it, vi } from 'vitest';
import { copyFile, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import sharp from 'sharp';
import { hashFile, readLedger } from '../lib/hash.mjs';
import { emptyManifest, readManifest, writeManifest } from '../lib/manifest.mjs';
import { renderReport } from '../lib/report.mjs';
import { FIXTURES } from './fixtures/make-fixtures.mjs';
import { exists, now, useProject } from './project.mjs';

const project = useProject();
const { drop, intake, items } = project;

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
    expect(await readFile(project.config.reportPath, 'utf8')).toContain('hero-2400.jpg');
  });

  it('uses the configured placeholder, thresholds and public path', async () => {
    project.configure({
      placeholderAlt: 'TODO', publicImagePath: 'https://cdn.example.com/i',
      thresholds: { minWidth: 100, smallWidth: 200, heroWidth: 300 },
    });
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
    expect(await readdir(project.config.imageDir)).toEqual([]);
  });

  it('flags an accepted mid-size image as small', async () => {
    await drop('mid-1000.jpg');
    expect((await intake()).small).toEqual([{ file: 'mid-1000.jpg', width: 1000 }]);
  });

  it('skips a published file on a second run', async () => {
    await drop('gallery-1600.jpg');
    await intake();
    const second = await intake();
    expect(second.skipped).toEqual([{ file: 'gallery-1600.jpg', reason: 'already published as `gallery-1600.jpg`' }]);
    expect(second.accepted).toHaveLength(0);
  });

  it('skips a published video on a second run', async () => {
    await drop('clip-short.mp4');
    await intake();
    expect((await intake()).skipped).toHaveLength(1);
    expect(await readdir(project.config.videoDir)).toHaveLength(2);
  }, 60000);

  it('keeps everything a person wrote in the manifest when new photos arrive', async () => {
    await drop('gallery-1600.jpg');
    await intake();
    const manifest = await readManifest(project.config.manifestPath);
    Object.assign(manifest.items[0], {
      alt: 'A yellow wall', category: 'food', fields: { photographer: 'Sam' }, custom: { order: 3 },
    });
    await writeManifest(project.config.manifestPath, manifest);
    await drop('hero-2400.jpg');
    await intake();
    const after = await items();
    expect(after).toHaveLength(2);
    expect(after[0]).toEqual(manifest.items[0]);
  });

  it('keeps numbers that JavaScript cannot hold exactly', async () => {
    await drop('gallery-1600.jpg');
    await intake();
    const path = project.config.manifestPath;
    const edited = (await readFile(path, 'utf8'))
      .replace('"photographer": null', '"photographer": null, "assetId": 1234567890123456789, "size": 1e400, "price": 1.10')
      .replace('"items": [', '"items": [{ "file": 1.10 },');
    await writeFile(path, edited);
    await drop('hero-2400.jpg');
    await intake();
    const after = await readFile(path, 'utf8');
    for (const text of ['1234567890123456789', '1e400', '1.10']) expect(after).toContain(`: ${text}`);
    expect(await items()).toHaveLength(3);
  });

  it('never saves over a manifest whose accents it cannot read', async () => {
    const saved = Buffer.from('{"version":1,"items":[{"alt":"Caf\u00e9"}]}', 'latin1');
    await writeFile(project.config.manifestPath, saved);
    await drop('hero-2400.jpg');
    await expect(intake()).rejects.toThrow(/manifest.*UTF-8.*save a copy with a name that no other file has/i);
    expect(await readFile(project.config.manifestPath)).toEqual(saved);
    expect(await exists(project.config.imageDir)).toBe(false);
  });

  it('reads a manifest that starts with the invisible mark some Windows editors add', async () => {
    await writeFile(project.config.manifestPath, '\ufeff{"version":1,"items":[{"alt":"Caf\u00e9"}]}');
    await drop('hero-2400.jpg');
    await intake();
    expect((await items()).map((i) => i.alt)).toEqual(['Caf\u00e9', 'Image pending description']);
  });

  it.each([
    ['two descriptions', '{"version":1,"items":[\n{"alt":"A red \\"door\\": open",\n"alt":"Image pending description"}]}', /"alt".*line 3/],
    ['two lists, as after a merge', '{"version":1,"items":[{"alt":"a"}],\n"items":[]}', /"items".*line 2/],
    ['one name written in two ways', '{"version":1,"items":[{"alt":"a","\\u0061lt":"b"}]}', /"alt".*line 1/],
  ])('does not throw away text when an entry has %s', async (_label, text, message) => {
    await writeFile(project.config.manifestPath, text);
    await drop('hero-2400.jpg');
    await expect(intake()).rejects.toThrow(message);
    expect(await readFile(project.config.manifestPath, 'utf8')).toBe(text);
    expect(await exists(project.config.imageDir)).toBe(false);
  });

  it('accepts the same name in different entries, and text that looks like a name', async () => {
    const text = '{"version":1,"items":[{"alt":"a","fields":{"alt":"\\"alt\\": {"}},{"alt":"}","x":["alt","alt"]}]}';
    await writeFile(project.config.manifestPath, text);
    await drop('hero-2400.jpg');
    await intake();
    expect(await items()).toHaveLength(3);
  });

  it('explains a manifest that is nested too deeply', async () => {
    await writeFile(project.config.manifestPath, `{"version":1,"items":[{"x":${'['.repeat(20000)}${']'.repeat(20000)}}]}`);
    await expect(intake()).rejects.toMatchObject({ name: 'IntakeError', message: expect.stringContaining('manifest') });
  });

  describe('a file that was processed before', () => {
    const publishAgain = /#publishing-a-file-again/;
    const expectMissing = async (reason) => {
      const result = await intake();
      expect(result).toMatchObject({ accepted: [], rejected: [], skipped: [] });
      expect(result.missing).toEqual([{ file: expect.any(String), reason: expect.stringMatching(reason), hash: expect.any(String) }]);
      const text = await readFile(project.config.reportPath, 'utf8');
      expect(text).toMatch(publishAgain);
      // The code in the report leads to one entry of the ledger.
      const [, code] = text.match(/\(code `(\w+)`\)/);
      expect((await readFile(project.config.ledgerPath, 'utf8')).split(code)).toHaveLength(2);
    };

    it('is missing if the manifest no longer lists the photo', async () => {
      await drop('gallery-1600.jpg', 'a.jpg');
      await intake();
      await rm(project.config.manifestPath);
      await expectMissing(/`a\.jpg`.*manifest/);
      const path = project.config.ledgerPath;
      await writeFile(path, JSON.stringify({ version: 1, entries: {} }));
      expect((await intake()).accepted).toHaveLength(1);
    });

    it('is missing if the photo itself is gone', async () => {
      await drop('gallery-1600.jpg', 'a #1.jpg');
      await intake();
      await rm(join(project.config.imageDir, 'a #1.jpg'));
      await expectMissing(/`a #1\.jpg`.*"imageDir"/);
    });

    it.each(['/images/', '/images/team'])('is missing if its entry leads to a folder (%s)', async (file) => {
      await drop('gallery-1600.jpg', 'a.jpg');
      await intake();
      await mkdir(join(project.config.imageDir, 'team'));
      const manifest = await readManifest(project.config.manifestPath);
      manifest.items[0].file = file;
      await writeManifest(project.config.manifestPath, manifest);
      await expectMissing(/not in the current "imageDir"/);
    });

    it.each(['a.mp4', 'a-poster.jpg'])('is missing if %s is gone', async (name) => {
      await drop('clip-short.mp4', 'a.mp4');
      await intake();
      await rm(join(project.config.videoDir, name));
      await expectMissing(new RegExp(`\`${name}\`.*"videoDir"`));
    }, 60000);

    it('is published beside what is left, and loses no text, with the steps in the README', async () => {
      await drop('gallery-1600.jpg', 'a.jpg');
      await drop('hero-2400.jpg', 'b.jpg');
      await drop('clip-short.mp4', 'c.mp4');
      await intake();
      const { imageDir, videoDir, manifestPath, ledgerPath } = project.config;
      const written = await readManifest(manifestPath);
      written.items.forEach((item) => { item.alt = `Text of ${item.file}`; });
      await writeManifest(manifestPath, written);
      const left = [join(imageDir, 'b.jpg'), join(videoDir, 'c.mp4')];
      const before = await Promise.all(left.map((path) => readFile(path)));
      await rm(join(imageDir, 'a.jpg'));
      await rm(join(videoDir, 'c-poster.jpg'));
      expect((await intake()).missing.map(({ file }) => file)).toEqual(['a.jpg', 'c.mp4']);

      const codes = [...(await readFile(project.config.reportPath, 'utf8')).matchAll(/\(code `(\w+)`\)/g)].map(([, code]) => code);
      const isOther = (hash) => !codes.some((code) => hash.includes(code));
      await writeManifest(manifestPath, { ...written, items: written.items.filter(({ hash }) => isOther(hash)) });
      const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
      ledger.entries = Object.fromEntries(Object.entries(ledger.entries).filter(([hash]) => isOther(hash)));
      await writeFile(ledgerPath, JSON.stringify(ledger));

      expect((await intake()).accepted.map(({ target }) => target)).toEqual(['a.jpg', expect.stringMatching(/^c-\w{8}\.mp4$/)]);
      expect(await Promise.all(left.map((path) => readFile(path)))).toEqual(before);
      expect((await items()).map(({ alt }) => alt)).toEqual(['Text of /images/b.jpg', project.config.placeholderAlt]);
    }, 60000);

    it('is found again when a person renamed the photo and its entry, also in a subfolder', async () => {
      await drop('gallery-1600.jpg', 'a.jpg');
      await intake();
      await mkdir(join(project.config.imageDir, 'team'));
      await rename(join(project.config.imageDir, 'a.jpg'), join(project.config.imageDir, 'team', 'sam b.jpg'));
      const manifest = await readManifest(project.config.manifestPath);
      manifest.items[0].file = '/images/team/sam%20b.jpg';
      await writeManifest(project.config.manifestPath, manifest);
      expect(await intake()).toMatchObject({
        missing: [], skipped: [{ file: 'a.jpg', reason: 'already published as `team/sam b.jpg`' }],
      });
    });

    it('says that a changed folder setting can be the reason', async () => {
      await drop('clip-short.mp4', 'a.mp4');
      await intake();
      project.configure({ videoDir: 'other' });
      await expectMissing(/`a\.mp4` is not in the current "videoDir"/);
      expect(await readFile(project.config.reportPath, 'utf8')).toMatch(/changed a folder setting/);
    }, 60000);

    it('is not called missing if its address is outside the image folder', async () => {
      await drop('gallery-1600.jpg', 'a.jpg');
      await intake();
      project.configure({ imageDir: 'other', publicImagePath: '/other' });
      expect(await intake()).toMatchObject({
        missing: [], skipped: [{ file: 'a.jpg', reason: 'already published as `/images/a.jpg`' }],
      });
    });
  });

  it('counts the photos from earlier runs that still have the placeholder', async () => {
    await drop('gallery-1600.jpg');
    await intake();
    expect((await intake()).pending).toBe(1);
    const manifest = await readManifest(project.config.manifestPath);
    manifest.items[0].alt = 'A yellow wall';
    await writeManifest(project.config.manifestPath, manifest);
    expect((await intake()).pending).toBe(0);
  });

  it('names the subfolders and other files that it ignores, but not hidden files', async () => {
    await mkdir(join(project.from, 'more photos'));
    for (const name of ['a.gif', 'IMG_0001', '.DS_Store', 'Thumbs.db', 'desktop.ini']) await writeFile(join(project.from, name), '');
    expect((await intake()).ignored).toEqual(['IMG_0001', 'a.gif', 'more photos/']);
    expect(await readFile(project.config.reportPath, 'utf8')).toContain('`more photos/`');
  });

  it('says what to do about a file that it cannot read', async () => {
    await writeFile(join(project.from, 'broken.jpg'), 'not an image');
    await writeFile(join(project.from, 'broken.mp4'), 'not a video');
    const [photo, video] = (await intake()).rejected.map((r) => r.reason);
    expect(photo).toMatch(/export it as a JPEG with a name that no other file has/);
    expect(video).toMatch(/export it as an MP4 with a name that no other file has/);
  });

  it('asks to check a photo that it had to read less strictly', async () => {
    const jpeg = await readFile(join(FIXTURES, 'gallery-1600.jpg'));
    const scan = jpeg.indexOf(Buffer.from([0xff, 0xda]));
    const end = scan + 2 + jpeg.readUInt16BE(scan + 2);
    await writeFile(join(project.from, 'odd.jpg'), jpeg.fill(0, end - 3, end));
    await intake();
    expect(await readFile(project.config.reportPath, 'utf8')).toMatch(/`odd\.jpg`.*damage/);
  });

  it('says that the poster of an HDR video can look wrong', async () => {
    await drop('clip-hdr.mp4');
    await drop('clip-short.mp4');
    const { videos } = await intake();
    expect(videos.map((v) => v.hdr)).toEqual([true, undefined]);
    expect(await readFile(project.config.reportPath, 'utf8')).toMatch(/clip-hdr\.mp4.*HDR.*poster/);
  }, 60000);

  it('tells which file it is working on', async () => {
    await drop('hero-2400.jpg', 'a.jpg');
    await drop('tiny-320.jpg', 'b.jpg');
    const seen = [];
    await intake({ onFile: (...args) => seen.push(args) });
    expect(seen).toEqual([['a.jpg', 1, 2], ['b.jpg', 2, 2]]);
  });

  it('uses the local date', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-01-16T04:30:00Z') });
    try {
      expect(new Date().getHours()).toBe(23);
      await drop('gallery-1600.jpg');
      await intake({ now: undefined });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
    expect((await items())[0].addedAt).toBe('2026-01-15');
  });

  it.skipIf(process.platform === 'win32')('ignores a pipe instead of waiting for it', async () => {
    execFileSync('mkfifo', [join(project.from, 'a.jpg')]);
    expect(await intake()).toMatchObject({ accepted: [], rejected: [], skipped: [] });
  });

  it.skipIf(process.platform === 'win32')('rejects a link to a pipe instead of waiting for it', async () => {
    execFileSync('mkfifo', [join(project.root, 'pipe')]);
    await symlink(join(project.root, 'pipe'), join(project.from, 'a.jpg'));
    expect((await intake()).rejected).toEqual([{ file: 'a.jpg', reason: 'this is not a regular file' }]);
  });

  it.skipIf(process.platform === 'win32')('names a file with a "$" correctly in the reason', async () => {
    await symlink(join(project.root, 'gone'), join(project.from, 'a$&b.jpg'));
    expect((await intake()).rejected[0].reason).toBe("ENOENT: no such file or directory, stat 'a$&b.jpg'");
  });

  it('ignores the "._" files that macOS adds on some drives', async () => {
    await writeFile(join(project.from, '._hero-2400.jpg'), 'Mac OS X');
    expect(await intake()).toMatchObject({ accepted: [], rejected: [], skipped: [] });
  });

  it('shows the same manifest name in the saved report as on screen when it is a link', async () => {
    if (process.platform === 'win32') return;
    await mkdir(join(project.root, 'client name'));
    await writeManifest(join(project.root, 'client name', 'm.json'), emptyManifest());
    await symlink(join('client name', 'm.json'), project.config.manifestPath);
    await drop('hero-2400.jpg');
    const result = await intake();
    expect(await readFile(project.config.reportPath, 'utf8')).toBe(renderReport(result, project.config));
  });

  it('ignores a subfolder named like a video, and does not ask for ffmpeg because of it', async () => {
    await mkdir(join(project.from, 'clips.mp4'));
    vi.stubEnv('PATH', project.from);
    try {
      expect(await intake()).toMatchObject({ accepted: [], rejected: [], skipped: [] });
    } finally { vi.unstubAllEnvs(); }
  });

  it('writes URLs that lead back to the exact file name', async () => {
    const odd = process.platform === 'win32' ? 'a #1 sale%41 café' : 'a #1? sale%41 café';
    await drop('hero-2400.jpg', `${odd}.jpg`);
    await drop('clip-short.mp4', `${odd}.mp4`);
    const { videos: [video] } = await intake();
    const nameIn = (url) => decodeURIComponent(new URL(url, 'https://example.com').pathname.split('/').at(-1));
    expect(nameIn((await items())[0].file)).toBe(`${odd}.jpg`);
    expect(nameIn(video.destination)).toBe(`${odd}.mp4`);
    expect(nameIn(video.poster)).toBe(`${odd}-poster.jpg`);
  }, 60000);

  it('skips a byte-identical duplicate within a single run', async () => {
    await drop('dupe-a.jpg');
    await drop('dupe-b.jpg');
    const expected = [{ file: 'dupe-b.jpg', reason: 'duplicate of another file in this folder' }];
    expect((await intake({ dryRun: true })).skipped).toEqual(expected);
    const r = await intake();
    expect(r.accepted).toHaveLength(1);
    expect(r.skipped).toEqual(expected);
  });

  it('does not let a file with the wrong extension hide an identical photo', async () => {
    await drop('gallery-1600.jpg', 'a.bmp');
    await drop('gallery-1600.jpg', 'b.jpg');
    const r = await intake();
    expect(r.rejected.map((x) => x.file)).toEqual(['a.bmp']);
    expect(r.accepted.map((x) => x.file)).toEqual(['b.jpg']);
  });

  it('skips a file recorded in the manifest even if the ledger is missing', async () => {
    await drop('hero-2400.jpg');
    await intake();
    await rm(project.config.ledgerPath);
    const r = await intake();
    expect(r.skipped).toHaveLength(1);
    expect(await items()).toHaveLength(1);
  });

  it('writes nothing at all in dry-run mode', async () => {
    await drop('hero-2400.jpg');
    await drop('clip-1080p.mp4');
    const r = await intake({ dryRun: true });
    expect(r.accepted).toHaveLength(2);
    expect(await readdir(project.root)).toEqual(['drop']);
  });

  it('leaves the originals byte-identical', async () => {
    for (const f of ['with-gps.jpg', 'wide.bmp', 'tiny-320.jpg', 'clip-short.mp4']) await drop(f);
    const snapshot = async () => Promise.all((await readdir(project.from)).map(async (n) => [n, await hashFile(join(project.from, n))]));
    const before = await snapshot();
    await intake();
    expect(await snapshot()).toEqual(before);
  }, 60000);

  it('converts a BMP to JPEG', async () => {
    await drop('wide.bmp');
    const r = await intake();
    expect(r.accepted[0].target).toBe('wide.jpg');
    expect(await sharp(join(project.config.imageDir, 'wide.jpg')).metadata()).toMatchObject({ format: 'jpeg', width: 1600 });
  });

  it('applies the resolution floor to a BMP', async () => {
    await drop('tiny.bmp');
    expect((await intake()).rejected[0].reason).toMatch(/900px/);
  });

  it('carries on past a file it cannot read', async () => {
    await writeFile(join(project.from, 'broken.jpg'), 'not an image');
    await drop('hero-2400.jpg');
    const r = await intake();
    expect(r.rejected.map((x) => x.file)).toEqual(['broken.jpg']);
    expect(r.accepted).toHaveLength(1);
  });

  it('leaves no partial output behind for a truncated photo', async () => {
    const whole = await readFile(join(FIXTURES, 'hero-2400.jpg'));
    await writeFile(join(project.from, 'cut-off.jpg'), whole.subarray(0, whole.length / 2));
    const r = await intake();
    expect(r.rejected.map((x) => x.file)).toEqual(['cut-off.jpg']);
    expect(await readdir(project.config.imageDir)).toEqual([]);
  });

  it('keeps local folder names out of the report', async () => {
    for (const f of ['hero-2400.jpg', 'tiny-320.jpg']) await drop(f);
    await copyFile(new URL('./fixtures/sample.heic', import.meta.url), join(project.from, 'phone.heic'));
    await writeFile(join(project.from, 'broken.jpg'), 'not an image');
    await writeFile(join(project.from, 'broken.mp4'), 'not a video');
    await writeFile(join(project.from, 'broken.bmp'), 'not a bitmap');
    // A file that cannot be opened: the system error quotes its full path.
    if (process.platform !== 'win32') await symlink(join(project.from, 'gone'), join(project.from, 'missing.jpg'));
    const r = await intake();
    expect(r.rejected).toHaveLength(process.platform === 'win32' ? 5 : 6);
    const report = await readFile(project.config.reportPath, 'utf8');
    expect(report).toContain('`media-manifest.json`');
    expect(report).not.toContain('intake with space');
    expect(report).not.toMatch(/drop[\\/]/);
  }, 60000);

  it('reports a video with its poster but keeps it out of the manifest', async () => {
    await drop('clip-short.mp4');
    const r = await intake();
    expect(r.videos).toEqual([{
      file: 'clip-short.mp4', destination: '/videos/clip-short.mp4', poster: '/videos/clip-short-poster.jpg',
    }]);
    expect(readLedger(project.config.ledgerPath).entries).toEqual({
      [await hashFile(join(FIXTURES, 'clip-short.mp4'))]: { source: 'clip-short.mp4', target: 'clip-short.mp4', addedAt: now },
    });
    expect((await readdir(project.config.videoDir)).sort()).toEqual(['clip-short-poster.jpg', 'clip-short.mp4']);
    expect(await items()).toEqual([]);
  }, 60000);

  it('rejects a video over the configured size limit', async () => {
    project.configure({ maxVideoMB: 0.001 });
    await drop('clip-1080p.mp4');
    const r = await intake();
    expect(r.rejected[0].reason).toMatch(/0\.001MB limit/);
    expect(await readdir(project.config.videoDir)).toEqual([]);
  }, 60000);
});

describe('missing ffmpeg', () => {
  const withoutFfmpeg = async (fn) => {
    vi.stubEnv('PATH', project.from);
    try { return await fn(); } finally { vi.unstubAllEnvs(); }
  };

  it.each(['clip-short.mp4', 'wide.bmp'])('stops before writing anything when the folder has %s', async (name) => {
    await drop('hero-2400.jpg');
    await drop(name);
    await withoutFfmpeg(() => expect(intake()).rejects.toThrow(/ffmpeg/));
    expect(await exists(project.config.imageDir)).toBe(false);
  });

  it('is not needed for a folder of ordinary photos', async () => {
    await drop('hero-2400.jpg');
    const r = await withoutFfmpeg(() => intake());
    expect(r.accepted).toHaveLength(1);
  });
});
