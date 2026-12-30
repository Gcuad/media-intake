import { describe, expect, it, beforeAll, vi } from 'vitest';
import { mkdir, mkdtemp, stat, access, copyFile, readFile, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { probeVideo, transcodeVideo, extractPoster } from '../lib/video.mjs';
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

  it.each([
    ['clip-portrait.mp4', 1080, 1920], ['clip-4k-portrait.mp4', 1080, 1920],
  ])('limits the shorter side of %s to 1080', async (name, width, height) => {
    expect(await transcodeVideo(join(F, name), join(dir, `size-${name}`))).toMatchObject({ width, height });
  }, 60000);

  it('keeps the sound', async () => {
    const out = join(dir, 'sound.mp4');
    await transcodeVideo(join(F, 'clip-portrait.mp4'), out);
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', out]);
    expect(stdout.trim().split(/\s+/)).toEqual(['h264', 'aac']);
  }, 60000);

  it.each(['mp4', 'webm'])('rejects a video that was cut off, instead of publishing the first part (%s)', async (ext) => {
    const out = join(dir, 'cut-off.mp4');
    await expect(transcodeVideo(join(F, `clip-cut-off.${ext}`), out)).rejects.toThrow(/[34]\.0 seconds.*could be read.*with a name that no other file has/);
    await expect(access(out)).rejects.toThrow();
  }, 60000);

  it('accepts a whole video whose stated length is that of another track', async () => {
    await expect(transcodeVideo(join(F, 'clip-long-sound.webm'), join(dir, 'long-sound.mp4'))).resolves.toMatchObject({ width: 320 });
  }, 60000);

  it('accepts a whole video with a small damaged spot, as players do', async () => {
    const bytes = await readFile(join(F, 'clip-faststart.mp4'));
    bytes[Math.floor(bytes.length / 2)] ^= 0xff;
    const path = join(dir, 'glitch.mp4');
    await writeFile(path, bytes);
    await expect(transcodeVideo(path, join(dir, 'glitch-out.mp4'))).resolves.toMatchObject({ height: 1080 });
  }, 60000);

  it('accepts any size limit, however high', async () => {
    await expect(transcodeVideo(join(F, 'clip-short.mp4'), join(dir, 'high.mp4'), { maxBytes: 1e300 })).resolves.toBeTruthy();
  }, 60000);

  it('says that a picture named like a video is a picture', async () => {
    const path = join(dir, 'photo.mp4');
    await copyFile(join(F, 'hero-2400.jpg'), path);
    await expect(transcodeVideo(path, join(dir, 'photo-out.mp4'))).rejects.toThrow(/picture.*add a copy.*that no other file has$/);
  });

  it('throws and deletes the output when the ceiling is exceeded', async () => {
    const out = join(dir, 'toobig.mp4');
    await expect(
      transcodeVideo(join(F, 'clip-1080p.mp4'), out, { maxBytes: 1024 })
    ).rejects.toThrow(/maxVideoMB/);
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
    expect(err.message).toMatch(/^ffprobe failed: \S/);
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

describe('a video with several tracks', () => {
  const loudness = async (file) => {
    const { stderr } = await run('ffmpeg', ['-i', file, '-map', '0:a', '-af', 'volumedetect', '-f', 'null', '-']);
    return Number(/max_volume: (\S+) dB/.exec(stderr)[1]);
  };

  it('uses the tracks that are marked as the main ones', async () => {
    const [out, poster] = [join(dir, 'main.mp4'), join(dir, 'main.jpg')];
    expect(await transcodeVideo(join(F, 'clip-second-track.mp4'), out)).toMatchObject({ width: 640, height: 360 });
    expect((await probeVideo(out)).durationSeconds).toBeGreaterThan(1.9);
    expect(await loudness(out)).toBeGreaterThan(-40);
    await extractPoster(join(F, 'clip-second-track.mp4'), poster);
    expect(await sharp(poster).metadata()).toMatchObject({ width: 640, height: 360 });
  }, 60000);

  it('does not take a cover picture for a video', async () => {
    await expect(transcodeVideo(join(F, 'song-with-cover.mp4'), join(dir, 'song.mp4'))).rejects.toThrow('no video stream found');
  }, 60000);

  // Which track ffmpeg takes here depends on its version, so compare with ffmpeg itself.
  it('leaves the choice to ffmpeg if a track only starts near the end', async () => {
    const [plain, out, poster] = ['plain.mp4', 'late.mp4', 'late.jpg'].map((name) => join(dir, name));
    await run('ffmpeg', ['-v', 'error', '-i', join(F, 'clip-late-track.mp4'), plain]);
    const { width, height, durationSeconds } = await probeVideo(plain);
    expect(await transcodeVideo(join(F, 'clip-late-track.mp4'), out)).toMatchObject({ width, height });
    expect((await probeVideo(out)).durationSeconds).toBeCloseTo(durationSeconds, 1);
    await extractPoster(join(F, 'clip-late-track.mp4'), poster);
    expect(await sharp(poster).metadata()).toMatchObject({ width, height });
  }, 60000);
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
  it.each([['red', [0xda, 0x1d, 0x1d]], ['white', [255, 255, 255]]])('has the same colours as the video (%s)', async (name, colour) => {
    const out = join(dir, `${name}.jpg`);
    await extractPoster(join(F, `clip-${name}-hd.mp4`), out);
    const { data } = await sharp(out).extract({ left: 600, top: 300, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    colour.forEach((value, i) => expect(Math.abs(data[i] - value)).toBeLessThan(6));
  }, 30000);

  it('writes a poster frame', async () => {
    const out = join(dir, 'poster.jpg');
    await extractPoster(join(F, 'clip-1080p.mp4'), out);
    expect((await stat(out)).size).toBeGreaterThan(0);
  }, 30000);

  it('has the same size as the video', async () => {
    const out = join(dir, 'poster-4k.jpg');
    await extractPoster(join(F, 'clip-4k-portrait.mp4'), out);
    expect(await sharp(out).metadata()).toMatchObject({ width: 1080, height: 1920 });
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
  const withTool = async (script, fn, probe = `echo '{"streams":[{}],"format":{"format_name":"mov"}}'`) => {
    const bin = await mkdtemp(join(tmpdir(), 'fake-bin-'));
    for (const [tool, body] of Object.entries({ ffmpeg: script, ffprobe: probe })) {
      await writeFile(join(bin, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    vi.stubEnv('PATH', `${bin}:/bin:/usr/bin`);
    try { return await fn(); } finally { vi.unstubAllEnvs(); }
  };

  it('asks ffmpeg to stop soon after the size limit is passed', async () => {
    const args = join(dir, 'args.txt');
    await withTool(`echo "$*" > "${args}"; exit 1`, () =>
      expect(transcodeVideo('x.mp4', join(dir, 'limited.mp4'), { maxBytes: 1024 })).rejects.toThrow());
    expect(await readFile(args, 'utf8')).toContain(` -fs ${1024 + 1024 * 1024} `);
  });

  // The pictures of a whole video can end early too, for example if it ends on a still.
  it.each([
    ['cut off', 'offset 0x1f: partial file', '', false],
    ['whole, with a harmless message', 'Referenced QT chapter track not found', '', true],
    ['with several videos, so which length counts is unknown', 'offset 0x1f: partial file', ',{}', true],
  ])('compares the length of a file only if it is of use (%s)', async (_label, message, other, accepted) => {
    const probe = (duration, more) => `echo '{"streams":[{"duration":"${duration}"}${more}],"format":{"format_name":"mov"}}'`;
    const running = withTool('for last; do :; done; echo video > "$last"; echo "[mov] ' + `${message}" >&2`, () =>
      transcodeVideo('x.mp4', join(dir, 'length.mp4')).then(() => true, () => false),
    `case "$*" in *x.mp4) ${probe(9, other)};; *) ${probe(2, '')};; esac`);
    expect(await running).toBe(accepted);
  });

  it('does not take the name of a file for a full disk', async () => {
    const script = 'for last; do :; done; echo video > "$last"; echo "no space left on device.mp4: corrupt frame" >&2';
    await withTool(script, () => expect(transcodeVideo('x.mp4', join(dir, 'space.mp4'))).resolves.toBeTruthy());
  });

  it('does not accept an empty poster', async () => {
    const out = join(dir, 'empty.jpg');
    await withTool('exit 0', () =>
      expect(extractPoster('x.mp4', out)).rejects.toThrow(/poster/));
    await expect(access(out)).rejects.toThrow();
  });

  it('does not let ffmpeg write the poster, because version 4.4 hides a full disk', async () => {
    const out = join(dir, 'whole.jpg');
    await withTool('for last; do :; done; case "$last" in *.jpg) echo half > "$last";; *) printf whole;; esac', () =>
      extractPoster('x.mp4', out));
    expect(await readFile(out, 'utf8')).toBe('whole');
  });

  it('does not accept a poster that ffmpeg failed to finish', async () => {
    const out = join(dir, 'partial.jpg');
    await withTool('echo partial; exit 1', () =>
      expect(extractPoster('x.mp4', out)).rejects.toThrow(/ffmpeg failed/));
    await expect(access(out)).rejects.toThrow();
  });

  it.each([
    ['converting', 'exec sleep 30', undefined], ['checking the video', 'exit 1', 'exec sleep 30'],
  ])('is stopped at once while %s', async (_label, script, probe) => {
    await withTool(script, async () => {
      const controller = new AbortController();
      const running = transcodeVideo('x.mp4', join(dir, 'stopped.mp4'), { signal: controller.signal });
      setTimeout(() => controller.abort(new Error('stopped')), 200);
      const started = Date.now();
      await expect(running).rejects.toThrow('stopped');
      expect(Date.now() - started).toBeLessThan(5000);
    }, probe);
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
