import { describe, expect, it, beforeAll, vi } from 'vitest';
import { mkdtemp, stat, access, readFile, writeFile, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { probeVideo, transcodeVideo, extractPoster, VideoTooLargeError } from '../lib/video.mjs';
import { requireFfmpeg } from '../lib/ffmpeg.mjs';
import { FIXTURES, VIDEO_LOCATION } from './fixtures/make-fixtures.mjs';

const run = promisify(execFile);
const F = FIXTURES;
const LIMIT = 8 * 1024 * 1024;
let dir;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'vid-')); });

describe('probeVideo', () => {
  it('reads dimensions and duration', async () => {
    const r = await probeVideo(join(F, 'clip-1080p.mp4'));
    expect(r.width).toBe(1920);
    expect(r.height).toBe(1080);
    expect(r.durationSeconds).toBeGreaterThan(2);
  });
});

describe('transcodeVideo', () => {
  it('produces a smaller mp4 within the ceiling', async () => {
    const out = join(dir, 'out.mp4');
    const r = await transcodeVideo(join(F, 'clip-1080p.mp4'), out, { maxBytes: LIMIT });
    expect(r.bytes).toBeLessThan(LIMIT);
    expect(r.height).toBe(1080);
    expect((await stat(out)).size).toBe(r.bytes);
  }, 60000);

  it('throws and deletes the output when the ceiling is exceeded', async () => {
    const out = join(dir, 'toobig.mp4');
    await expect(
      transcodeVideo(join(F, 'clip-1080p.mp4'), out, { maxBytes: 1024 })
    ).rejects.toThrow(VideoTooLargeError);
    await expect(access(out)).rejects.toThrow();
  }, 60000);

  it('removes a pre-existing file at destPath when ffmpeg itself fails', async () => {
    const badInput = join(dir, 'corrupt.mp4');
    await writeFile(badInput, randomBytes(200 * 1024));
    const out = join(dir, 'precreated.mp4');
    await writeFile(out, 'stale output that must not survive a failed transcode');

    await expect(transcodeVideo(badInput, out)).rejects.toThrow();
    await expect(access(out)).rejects.toThrow();
  }, 30000);

  it('reports a short reason, without the full command or local paths', async () => {
    const badInput = join(dir, 'not-a-video.mp4');
    await writeFile(badInput, randomBytes(2048));
    const err = await transcodeVideo(badInput, join(dir, 'never.mp4')).catch((e) => e);
    expect(err.message).toMatch(/^ffmpeg failed: \S/);
    expect(err.message).not.toContain('libx264');
    expect(err.message).not.toContain(dir);
    expect(err.message).not.toContain('\n');
  }, 30000);

  // Directory permissions work differently on Windows, and root ignores them.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("surfaces ffmpeg's error rather than a secondary unlink failure", async () => {
    const lockedDir = await mkdtemp(join(tmpdir(), 'vid-locked-'));
    const badInput = join(lockedDir, 'corrupt.mp4');
    const out = join(lockedDir, 'out.mp4');
    await writeFile(badInput, randomBytes(200 * 1024));
    await writeFile(out, 'stale output');

    try {
      await chmod(lockedDir, 0o500); // no write perm: unlink(out) will fail with EACCES
      let caught;
      try {
        await transcodeVideo(badInput, out);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      expect(caught.message).not.toMatch(/unlink|EACCES/i);
    } finally {
      await chmod(lockedDir, 0o700); // restore so temp dir can be cleaned up
    }
  }, 30000);
});

describe('metadata stripping', () => {
  const probeAll = async (file) => (await run('ffprobe', [
    '-v', 'error', '-show_format', '-show_streams', '-show_chapters', '-of', 'json', file,
  ])).stdout;

  it.each(['clip-with-gps.mp4', 'clip-with-gps.mov'])('strips the GPS location from %s', async (name) => {
    // Guard against a vacuous test: the fixture must carry a location first.
    expect(await probeAll(join(F, name))).toContain(VIDEO_LOCATION);

    const out = join(dir, `stripped-${name}.mp4`);
    const poster = join(dir, `stripped-${name}.jpg`);
    await transcodeVideo(join(F, name), out);
    await extractPoster(join(F, name), poster);

    expect(await probeAll(out)).not.toMatch(/"location|ISO6709|51\.4778/i);
    expect((await readFile(out)).includes('51.4778')).toBe(false);
    expect((await readFile(poster)).includes('51.4778')).toBe(false);
    const meta = await sharp(poster).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
  }, 60000);
});

describe('extractPoster', () => {
  it('writes a poster frame', async () => {
    const out = join(dir, 'poster.jpg');
    await extractPoster(join(F, 'clip-1080p.mp4'), out);
    expect((await stat(out)).size).toBeGreaterThan(0);
  }, 30000);

  it('writes a poster for a clip shorter than the usual one-second mark', async () => {
    const out = join(dir, 'short-poster.jpg');
    await extractPoster(join(F, 'clip-short.mp4'), out);
    expect((await stat(out)).size).toBeGreaterThan(0);
  }, 30000);

  it('treats a percent sign in the file name literally', async () => {
    const out = join(dir, '100%d.jpg');
    await extractPoster(join(F, 'clip-1080p.mp4'), out);
    expect((await stat(out)).size).toBeGreaterThan(0);
  }, 30000);
});

describe('requireFfmpeg', () => {
  it('names the missing tool and says how to install it', async () => {
    vi.stubEnv('PATH', dir);
    try {
      await expect(requireFfmpeg()).rejects.toThrow(/ffmpeg.*not found.*install/is);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('passes when both tools are installed', async () => {
    await expect(requireFfmpeg()).resolves.toBeUndefined();
  });
});
