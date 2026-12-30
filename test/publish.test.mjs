import { describe, expect, it } from 'vitest';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { hashFile } from '../lib/hash.mjs';
import { FIXTURES } from './fixtures/make-fixtures.mjs';
import { exists, useProject } from './project.mjs';

const project = useProject();
const { drop, intake, items } = project;

describe('never replacing a published file', () => {
  const short = async (fixture) => (await hashFile(join(FIXTURES, fixture))).slice(7, 15);
  const seed = async (dir, ...names) => {
    await mkdir(dir, { recursive: true });
    for (const n of names) await writeFile(join(dir, n), `published ${n}`);
    return async () => {
      for (const n of names) expect(await readFile(join(dir, n), 'utf8')).toBe(`published ${n}`);
    };
  };

  it('tries another name when the hashed name is taken too', async () => {
    const h = await short('hero-2400.jpg');
    const untouched = await seed(project.config.imageDir, 'a.jpg', `a-${h}.jpg`);
    await drop('hero-2400.jpg', 'a.jpg');
    expect((await intake({ dryRun: true })).accepted[0].target).toBe(`a-${h}-2.jpg`);
    expect((await intake()).accepted[0].target).toBe(`a-${h}-2.jpg`);
    await untouched();
  });

  it('keeps a video and its poster together when only the poster name is taken', async () => {
    const h = await short('clip-short.mp4');
    const untouched = await seed(project.config.videoDir, 'clip-poster.jpg', `clip-${h}.mp4`);
    await drop('clip-short.mp4', 'clip.mp4');
    expect((await intake()).videos[0]).toMatchObject({
      destination: `/videos/clip-${h}-2.mp4`, poster: `/videos/clip-${h}-2-poster.jpg`,
    });
    await untouched();
    expect(await readdir(project.config.videoDir)).toHaveLength(4);
  }, 60000);

  it('does not delete a published video when a new one is rejected', async () => {
    project.configure({ maxVideoMB: 0.001 });
    const names = ['clip.mp4', `clip-${await short('clip-1080p.mp4')}.mp4`];
    const untouched = await seed(project.config.videoDir, ...names);
    await drop('clip-1080p.mp4', 'clip.mp4');
    expect((await intake()).rejected).toHaveLength(1);
    await untouched();
    expect((await readdir(project.config.videoDir)).sort()).toEqual([...names].sort());
  }, 60000);

  it('gives a name used by a failed file to the next file that needs it', async () => {
    await writeFile(join(project.from, 'photo.jpg'), (await readFile(join(FIXTURES, 'hero-2400.jpg'))).subarray(0, 5000));
    await drop('source.png', 'photo.png');
    expect((await intake()).accepted.map((a) => a.target)).toEqual(['photo.jpg']);
  });

  it('does not reuse a URL that the manifest already describes, even if the file is gone', async () => {
    await drop('hero-2400.jpg', 'a.jpg');
    await intake();
    await rm(join(project.config.imageDir, 'a.jpg'));
    await drop('gallery-1600.jpg', 'a.jpg');
    await intake();
    const files = (await items()).map((i) => i.file);
    expect(new Set(files).size).toBe(2);
  });

  it.each([
    ['/media', '/media/.'], ['https://cdn.example.com/i', 'https://CDN.example.com:443/i'], ['/my images', '/my%20images'],
  ])('sees that %s and %s are one address', async (before, after) => {
    project.configure({ publicImagePath: before });
    await drop('hero-2400.jpg', 'a.jpg');
    await intake();
    await rm(join(project.config.imageDir, 'a.jpg'));
    project.configure({ publicImagePath: after });
    await drop('gallery-1600.jpg', 'a.jpg');
    await intake();
    const urls = (await items()).map((i) => new URL(i.file, 'https://example.com').href);
    expect(new Set(urls).size).toBe(2);
  });

  it('does not mistake a full address for a path on the same site', async () => {
    project.configure({ publicImagePath: 'https://example.com/videos' });
    await expect(intake()).resolves.toBeTruthy();
  });

  it('does not take two similar folder names for one folder', async () => {
    project.configure({ imageDir: 'images', videoDir: '\u0131mages', publicVideoPath: '/images' });
    await expect(intake({ dryRun: true })).rejects.toThrow(/"imageDir" and "videoDir"/);
  });

  it('does not reuse the name of an earlier video or its poster, even if the files are gone', async () => {
    await drop('clip-short.mp4', 'x.mp4');
    await intake();
    await rm(project.config.videoDir, { recursive: true });
    await drop('clip-640x361.mp4', 'x.mp4');
    const [{ target }] = (await intake()).accepted;
    expect(target).toMatch(/^x-[0-9a-f]{8}\.mp4$/);
  }, 60000);

  it.each(['reportPath', 'manifestPath', 'ledgerPath'])('refuses a "%s" that is named like a photo or video', async (key) => {
    const untouched = await seed(project.config.imageDir, 'a.jpg');
    project.configure({ [key]: 'public/images/a.jpg' });
    await drop('hero-2400.jpg');
    await expect(intake()).rejects.toThrow(new RegExp(`"${key}".*photo or video`));
    await untouched();
  });

  it('refuses one public path for two different folders, where a photo and a poster could share a URL', async () => {
    for (const [publicImagePath, publicVideoPath] of [
      ['/images', '/images/'], ['/media', '/media/.'], ['https://CDN.example.com/m', 'https://cdn.example.com/m'],
    ]) {
      project.configure({ publicImagePath, publicVideoPath });
      await expect(intake()).rejects.toThrow(/"publicImagePath" and "publicVideoPath"/);
    }
    expect(await exists(join(project.root, 'public'))).toBe(false);
    project.configure({ publicVideoPath: '/images', videoDir: 'public/images' });
    await expect(intake()).resolves.toBeTruthy();
  });

  it('refuses a folder at the name of the lock file', async () => {
    await mkdir(`${project.config.manifestPath}.lock`);
    await expect(intake({ dryRun: true })).rejects.toThrow(/media-manifest\.json\.lock.*folder/);
  });

  it('refuses a report path that is also a folder it needs', async () => {
    project.configure({ reportPath: 'public' });
    await expect(intake()).rejects.toThrow(/"reportPath"/);
    expect(await exists(join(project.root, 'public'))).toBe(false);
  });
});

describe('file name collisions', () => {
  it('keeps both photos when two sources would get the same output name', async () => {
    await drop('hero-2400.jpg', 'photo.jpg');
    await drop('source.png', 'photo.png');
    const r = await intake();
    const targets = r.accepted.map((a) => a.target);
    expect(targets[0]).toBe('photo.jpg');
    expect(targets[1]).toMatch(/^photo-[0-9a-f]{8}\.jpg$/);
    expect((await readdir(project.config.imageDir)).sort()).toEqual([...targets].sort());
  });

  it('never overwrites a photo published by an earlier run', async () => {
    await drop('hero-2400.jpg', 'IMG_0001.jpg');
    await intake();
    const published = await hashFile(join(project.config.imageDir, 'IMG_0001.jpg'));
    await drop('gallery-1600.jpg', 'IMG_0001.jpg');
    const r = await intake();
    expect(r.accepted[0].target).toMatch(/^IMG_0001-[0-9a-f]{8}\.jpg$/);
    expect(await hashFile(join(project.config.imageDir, 'IMG_0001.jpg'))).toBe(published);
  });

  // Git on a Mac stores the short form, so a URL in the long form would lead nowhere.
  it('writes accented letters in their short form', async () => {
    await drop('hero-2400.jpg', 'cafe\u0301.jpg');
    expect((await intake()).accepted[0]).toMatchObject({ file: expect.stringMatching(/^caf/), target: 'caf\u00e9.jpg' });
    // Some drives list every name in the long form.
    expect((await readdir(project.config.imageDir)).map((n) => n.normalize('NFC'))).toEqual(['caf\u00e9.jpg']);
    expect((await items())[0].file).toBe('/images/caf%C3%A9.jpg');
  });

  it('reports the same names in a dry run as in a real run', async () => {
    await drop('hero-2400.jpg', 'photo.jpg');
    await drop('source.png', 'PHOTO.png');
    await drop('mid-1000.jpg', 'caf\u00e9.jpg');
    await drop('wide.bmp', 'cafe\u0301.bmp');
    const dry = await intake({ dryRun: true });
    expect((await intake()).accepted).toEqual(dry.accepted);
  });
});
