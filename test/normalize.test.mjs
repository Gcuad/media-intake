import { describe, expect, it, beforeAll } from 'vitest';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readDimensions, normalizeImage } from '../lib/normalize.mjs';
import { FIXTURES } from './fixtures/make-fixtures.mjs';
import { hasGpsIfd } from './gps.mjs';

const F = FIXTURES;
let dir;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'norm-')); });

describe('readDimensions', () => {
  it('reads plain dimensions', async () => {
    expect(await readDimensions(join(F, 'gallery-1600.jpg'))).toEqual({ width: 1600, height: 1200 });
  });

  it('transposes dimensions for a rotated EXIF orientation', async () => {
    const p = join(dir, 'rotated.jpg');
    await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile(p);
    expect(await readDimensions(p)).toEqual({ width: 1200, height: 1600 });
  });
});

describe('readDimensions on HEIC', () => {
  // sample.heic is a solid colour made with macOS sips. Neither sharp nor ffmpeg
  // can write this format, so it is the one fixture that is committed.
  it('says how to fix it instead of passing the dry run and failing later', async () => {
    await expect(readDimensions(fileURLToPath(new URL('./fixtures/sample.heic', import.meta.url))))
      .rejects.toThrow(/HEIC.*export.*JPEG with a name that no other file has/i);
  });
});

describe('normalizeImage', () => {
  it('strips GPS and every other metadata block', async () => {
    const src = join(F, 'with-gps.jpg');
    // Guard against a vacuous test: confirm the fixture genuinely carries GPS,
    // in both EXIF and XMP, before asserting it is gone after normalization.
    const before = await sharp(src).metadata();
    expect(hasGpsIfd(before.exif)).toBe(true);
    expect(before.xmp.toString()).toContain('GPSLatitude');

    const out = join(dir, 'stripped.jpg');
    await normalizeImage(src, out);
    const after = await sharp(out).metadata();
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
  });

  it('strips an ICC profile and IPTC author from a photo that has them', async () => {
    const src = join(F, 'with-icc-iptc.jpg');
    const before = await sharp(src).metadata();
    expect(before.icc).toBeDefined();
    expect(before.iptc.toString('latin1')).toContain('Test Photographer');

    const out = join(dir, 'stripped-icc.jpg');
    await normalizeImage(src, out);
    const after = await sharp(out).metadata();
    expect([after.icc, after.iptc, after.exif]).toEqual([undefined, undefined, undefined]);
  });

  // Windows does not let anyone change or delete a file that is still open.
  it('does not keep the photo open afterwards', async () => {
    await normalizeImage(join(F, 'gallery-1600.jpg'), join(dir, 'closed.jpg'));
    expect(sharp.cache().items.current).toBe(0);
  });

  it.each([['rgb', 'srgb'], ['grey', 'b-w']])('gives transparent areas a white background (%s)', async (_label, space) => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .toColourspace(space).png().toBuffer();
    const out = join(dir, `white-${space}.jpg`);
    await normalizeImage(png, out);
    expect((await sharp(out).stats()).channels.every((c) => c.min > 250)).toBe(true);
  });

  it('accepts a good photo with the odd scan header that some phones write', async () => {
    const jpeg = await readFile(join(FIXTURES, 'gallery-1600.jpg'));
    const scan = jpeg.indexOf(Buffer.from([0xff, 0xda]));
    const at = scan + 2 + jpeg.readUInt16BE(scan + 2) - 3;
    expect([...jpeg.subarray(at, at + 3)]).toEqual([0, 63, 0]);
    jpeg.fill(0, at, at + 3);
    const path = join(dir, 'odd-scan.jpg');
    await writeFile(path, jpeg);
    expect(await normalizeImage(path, join(dir, 'odd-scan-out.jpg'))).toMatchObject({ width: 1600, height: 1200, lenient: true });
    await writeFile(path, jpeg.subarray(0, jpeg.length / 2));
    await expect(normalizeImage(path, join(dir, 'odd-scan-cut.jpg'))).rejects.toThrow();
  });

  it('converts a PNG source to JPEG', async () => {
    const out = join(dir, 'converted.jpg');
    const res = await normalizeImage(join(F, 'source.png'), out);
    expect((await sharp(out).metadata()).format).toBe('jpeg');
    expect(res.width).toBe(1600);
    expect(res.bytes).toBeGreaterThan(0);
  });

  it('bakes in EXIF rotation so output dimensions are already correct', async () => {
    const src = join(dir, 'rot-src.jpg');
    await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 4, g: 5, b: 6 } } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile(src);
    const out = join(dir, 'rot-out.jpg');
    const res = await normalizeImage(src, out);
    expect(res).toMatchObject({ width: 1200, height: 1600 });
  });
});
