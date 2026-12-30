import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { hasGpsIfd } from './gps.mjs';

const outOfRange = (() => {
  const b = Buffer.alloc(20);
  b.write('II', 0);
  b.writeUInt32LE(9999, 4);
  return b;
})();

const truncated = (() => {
  const b = Buffer.alloc(24);
  b.write('II', 0);
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(50, 8);
  return b;
})();

describe('hasGpsIfd', () => {
  it('returns true for EXIF carrying a real GPS IFD', async () => {
    const { exif } = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .withExif({
        IFD0: { Copyright: 'test' },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '25/1 46/1 0/1',
          GPSLongitudeRef: 'W',
          GPSLongitude: '80/1 11/1 0/1',
        },
      })
      .jpeg()
      .toBuffer({ resolveWithObject: true })
      .then((r) => sharp(r.data).metadata());
    expect(hasGpsIfd(exif)).toBe(true);
  });

  it('returns false for EXIF with no GPS IFD', async () => {
    const { exif } = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .withExif({ IFD0: { Copyright: 'no gps' } })
      .jpeg()
      .toBuffer({ resolveWithObject: true })
      .then((r) => sharp(r.data).metadata());
    expect(hasGpsIfd(exif)).toBe(false);
  });

  it('returns false when there is no EXIF at all', async () => {
    const { exif } = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer({ resolveWithObject: true })
      .then((r) => sharp(r.data).metadata());
    expect(hasGpsIfd(exif)).toBe(false);
  });

  it('returns false, not throw, for an IFD0 offset out of range', () => {
    expect(hasGpsIfd(outOfRange)).toBe(false);
  });

  it('returns false, not throw, for a truncated mid-IFD buffer', () => {
    expect(hasGpsIfd(truncated)).toBe(false);
  });
});
