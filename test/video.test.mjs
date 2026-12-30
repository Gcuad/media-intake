import { describe, expect, it, beforeAll, vi } from 'vitest';
import { mkdir, mkdtemp, stat, access, readFile, writeFile, chmod } from 'node:fs/promises';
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
// Not random bytes: now and then ffmpeg takes those for a real video.
const notVideo = 'not a video '.repeat(20000);
let dir;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'vid-')); });

describe('probeVideo', () => {
  it('reads dimensions and duration', async () => {
    const r = await probeVideo(join(F, 'clip-1080p.mp4'));
    expect(r.width).toBe(1920);
    expect(r.height).toBe(1080);
    expect(r.durationSeconds).toBeGreaterThan(2);
  });

  it('names the file, but not its folder, when a name has a "$"', async () => {
    const path = join(dir, 'a$&b.mp4');
    await writeFile(path, notVideo);
    await expect(probeVideo(path)).rejects.toThrow(/^ffprobe failed: a\$&b\.mp4: /);
  });

  it.skipIf(process.platform === 'win32')('names no folder either when the folder name has a line break', async () => {
    const folder = join(dir, 'client\nname');
    await mkdir(folder);
    await writeFile(join(folder, 'a.mp4'), notVideo);
    await expect(probeVideo(join(folder, 'a.mp4'))).rejects.toThrow(/^ffprobe failed: a\.mp4: /);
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
    await writeFile(badInput, notVideo);
    const out = join(dir, 'precreated.mp4');
    await writeFile(out, 'stale output that must not survive a failed transcode');

    await expect(transcodeVideo(badInput, out)).rejects.toThrow();
    await expect(access(out)).rejects.toThrow();
  }, 30000);

  it('reports a short reason, without the full command or local paths', async () => {
    const badInput = join(dir, 'not-a-video.mp4');
    await writeFile(badInput, notVideo);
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
    await writeFile(badInput, notVideo);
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

describe('other private details', () => {
  it('strips chapters, author, device, date and track names', async () => {
    const probe = async (file) => JSON.parse((await run('ffprobe', [
      '-v', 'error', '-show_format', '-show_streams', '-show_chapters', '-of', 'json', file,
    ])).stdout);
    const secrets = /Test Artist|TestPhone 9|2020-02-03|Secret/;
    const before = await probe(join(F, 'clip-tagged.mov'));
    expect(before.chapters).toHaveLength(2);
    expect(JSON.stringify(before)).toMatch(secrets);

    const out = join(dir, 'untagged.mp4');
    await transcodeVideo(join(F, 'clip-tagged.mov'), out);
    const after = await probe(out);
    expect(after.chapters).toEqual([]);
    expect(JSON.stringify(after)).not.toMatch(secrets);
    expect((await readFile(out)).toString('latin1')).not.toMatch(secrets);
  }, 60000);
});

describe('odd frame sizes', () => {
  it.each(['1281x721', '640x361', '320x1'])('converts a %s clip to even dimensions', async (size) => {
    const r = await transcodeVideo(join(F, `clip-${size}.mp4`), join(dir, `even-${size}.mp4`));
    expect([r.width % 2, r.height % 2]).toEqual([0, 0]);
    expect(r.height).toBeGreaterThan(0);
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

// Stand-in tools, for failures the real ffmpeg cannot be made to produce on demand.
describe.skipIf(process.platform === 'win32')('misbehaving ffmpeg', () => {
  const withTool = async (script, fn) => {
    const bin = await mkdtemp(join(tmpdir(), 'fake-bin-'));
    await writeFile(join(bin, 'ffmpeg'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:/bin:/usr/bin`);
    try { return await fn(); } finally { vi.unstubAllEnvs(); }
  };

  it('does not accept an empty poster', async () => {
    const out = join(dir, 'empty.jpg');
    await withTool('for last; do :; done; : > "$last"', () =>
      expect(extractPoster('x.mp4', out)).rejects.toThrow(/poster/));
    await expect(access(out)).rejects.toThrow();
  });

  it('does not accept a poster that ffmpeg failed to finish', async () => {
    const out = join(dir, 'partial.jpg');
    await withTool('for last; do :; done; echo partial > "$last"; exit 1', () =>
      expect(extractPoster('x.mp4', out)).rejects.toThrow(/ffmpeg failed/));
    await expect(access(out)).rejects.toThrow();
  });

  it('is stopped at once when the run is stopped', async () => {
    await withTool('exec sleep 30', async () => {
      const controller = new AbortController();
      const running = transcodeVideo('x.mp4', join(dir, 'stopped.mp4'), { signal: controller.signal });
      setTimeout(() => controller.abort(new Error('stopped')), 200);
      const started = Date.now();
      await expect(running).rejects.toThrow('stopped');
      expect(Date.now() - started).toBeLessThan(5000);
    });
  }, 40000);

  it('reports an installed but broken ffmpeg as a setup problem', async () => {
    await withTool('echo "bad library" >&2; exit 1', () =>
      expect(requireFfmpeg()).rejects.toMatchObject({ name: 'IntakeError', message: expect.stringContaining('bad library') }));
  });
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
