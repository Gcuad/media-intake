import { describe, expect, it, vi } from 'vitest';
import {
  appendFileSync, chmodSync, createReadStream, existsSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync,
  renameSync, statSync, symlinkSync, truncateSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { chmod, mkdir, readFile, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { hashFile, readLedger, writeLedger } from '../lib/hash.mjs';
import { readManifest, writeManifest } from '../lib/manifest.mjs';
import { exists, useProject } from './project.mjs';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal();
  const names = ['createReadStream', 'linkSync', 'openSync', 'readFileSync', 'statSync', 'writeFileSync'];
  return { ...actual, ...Object.fromEntries(names.map((name) => [name, vi.fn(actual[name])])) };
});

const project = useProject();
const { drop, intake, items } = project;

describe('saving progress', () => {
  // Resolves once a video is being converted, so a test can act in the middle of a run.
  const converting = () => vi.waitFor(async () => {
    expect((await readdir(project.config.videoDir)).length).toBeGreaterThan(0);
  }, { timeout: 20000, interval: 5 });

  // The run asks this signal whether to stop, also right after converting a file.
  const afterConverting = (act) => {
    const { signal } = new AbortController();
    let done = false;
    signal.throwIfAborted = () => {
      const dirs = [project.config.videoDir, project.config.imageDir].filter((dir) => existsSync(dir));
      if (done || dirs.every((dir) => readdirSync(dir).length === 0)) return;
      done = true;
      act();
    };
    return signal;
  };

  // Does something right after this tool wrote the new version of a state file
  // beside the old one, which is the last moment before it takes its place.
  const beforeSaving = async (path, act, fn) => {
    const { writeFileSync: write } = await vi.importActual('node:fs');
    writeFileSync.mockImplementation((to, ...rest) => {
      write(to, ...rest);
      if (basename(String(to)).startsWith(`.${basename(path)}.`)) act();
    });
    try { return await fn(); } finally { writeFileSync.mockImplementation(write); }
  };

  it('keeps an edit made while a video is converting', async () => {
    await drop('gallery-1600.jpg', 'old.jpg');
    await intake();
    await drop('clip-1080p.mp4', 'a.mp4');
    await drop('hero-2400.jpg', 'b.jpg');
    const run = intake();
    await converting();
    const manifest = await readManifest(project.config.manifestPath);
    manifest.items[0].alt = 'A teal door';
    await writeManifest(project.config.manifestPath, manifest);
    await run;
    expect((await items()).map((i) => i.alt)).toEqual(['A teal door', 'Image pending description']);
  }, 60000);

  it('stops without touching a manifest that became invalid during the run', async () => {
    await drop('clip-1080p.mp4', 'a.mp4');
    await drop('hero-2400.jpg', 'b.jpg');
    const run = intake();
    run.catch(() => {});
    await converting();
    await writeFile(project.config.manifestPath, '{ half an edit');
    await expect(run).rejects.toThrow(/not valid JSON/);
    expect(await readFile(project.config.manifestPath, 'utf8')).toBe('{ half an edit');
    expect(await readdir(project.config.imageDir)).toEqual([]);
    expect((await readdir(project.root)).filter((n) => n.endsWith('.lock'))).toEqual([]);
  }, 60000);

  it.each(['reportPath', 'ledgerPath'])('does not replace another file that arrived at "%s" during the run', async (key) => {
    await drop('clip-1080p.mp4', 'a.mp4');
    const run = intake();
    run.catch(() => {});
    await converting();
    await writeFile(project.config[key], 'a file from someone else');
    await expect(run).rejects.toThrow(/Could not save/);
    expect(await readFile(project.config[key], 'utf8')).toBe('a file from someone else');
  }, 60000);

  // The last moment at which another program can still save the same file.
  it.each([
    ['manifestPath', 'hero-2400.jpg', true], ['manifestPath', 'hero-2400.jpg', false],
    ['ledgerPath', 'clip-short.mp4', true], ['ledgerPath', 'clip-short.mp4', false],
    ['reportPath', 'hero-2400.jpg', true], ['reportPath', 'hero-2400.jpg', false],
  ])('does not replace a "%s" saved at the same moment (%s, existing: %s)', async (key, fixture, existing) => {
    if (existing) {
      await drop('gallery-1600.jpg', 'old.jpg');
      await intake();
    }
    await drop(fixture, `new.${fixture.split('.')[1]}`);
    const path = project.config[key];
    const error = await beforeSaving(path, () => appendFileSync(path, 'an edit'), () => intake().catch((err) => err));
    expect(error.message).toMatch(/Could not save.*changed/);
    // A new report would no longer list what this run has published.
    if (key === 'reportPath') expect(error.message).not.toMatch(/run again/);
    expect(await readFile(path, 'utf8')).toMatch(/an edit$/);
    // Only a file that was recorded may stay.
    const published = (await Promise.all([project.config.imageDir, project.config.videoDir].map((dir) => readdir(dir)))).flat();
    expect(published.sort()).toEqual([...(key === 'reportPath' ? ['new.jpg'] : []), ...(existing ? ['old.jpg'] : [])]);
    expect((await readdir(project.root)).filter((n) => /\.(tmp|lock)$/.test(n))).toEqual([]);
  }, 60000);

  it.each(['clip-1080p.mp4', 'wide.bmp', 'hero-2400.jpg'])('does not publish %s if it changes while it is being converted', async (fixture) => {
    const name = `a.${fixture.split('.')[1]}`;
    await drop(fixture, name);
    await drop(fixture, `b.${fixture.split('.')[1]}`);
    const result = await intake({ signal: afterConverting(() => appendFileSync(join(project.from, name), 'more')) });
    expect(result.rejected).toEqual([{ file: name, reason: expect.stringMatching(/changed.*run again/) }]);
    // An identical file that did not change is no longer a duplicate of anything.
    expect(result.accepted.map((a) => a.file)).toEqual([`b.${fixture.split('.')[1]}`]);
    expect((await intake()).accepted.map((a) => a.file)).toEqual([name]);
  }, 60000);

  // A file that is still being copied often cannot be converted at all.
  it.each([
    ['clip-1080p.mp4', false], ['wide.bmp', false], ['hero-2400.jpg', false], ['hero-2400.jpg', true], ['clip-1080p.mp4', true],
  ])('says that %s changed, not that it is damaged (dry run: %s)', async (fixture, dryRun) => {
    const [a, b] = ['a', 'b'].map((n) => `${n}.${fixture.split('.')[1]}`);
    await drop(fixture, a);
    await drop(fixture, b);
    // Cut it off right after the check that follows the first reading.
    const { statSync: stat } = await vi.importActual('node:fs');
    let checks = 0;
    statSync.mockImplementation((path, options) => {
      const found = stat(path, options);
      if (basename(String(path)) === a && options?.bigint && ++checks === 2) truncateSync(path, 100);
      return found;
    });
    let result;
    try { result = await intake({ dryRun }); } finally { statSync.mockImplementation(stat); }
    expect(result.rejected).toEqual([{ file: a, reason: expect.stringMatching(/changed.*run again/) }]);
    expect(result.accepted.map((x) => x.file)).toEqual([b]);
  }, 60000);

  it('does not skip a file as a duplicate if it was replaced while it was being read', async () => {
    await drop('gallery-1600.jpg', 'a.jpg');
    await drop('gallery-1600.jpg', 'b.jpg');
    const { createReadStream: open } = await vi.importActual('node:fs');
    createReadStream.mockImplementation((path, ...rest) => {
      const stream = open(path, ...rest);
      return basename(path) === 'b.jpg' ? stream.once('end', () => appendFileSync(path, 'new')) : stream;
    });
    let result;
    try { result = await intake(); } finally { createReadStream.mockImplementation(open); }
    expect(result).toMatchObject({ skipped: [], rejected: [{ file: 'b.jpg', reason: expect.stringMatching(/changed/) }] });
  });

  // The first read is at the start of the run, the second one just before saving.
  it.each([
    ['manifestPath', readFileSync, 'readFileSync', 'hero-2400.jpg'],
    ['ledgerPath', readFileSync, 'readFileSync', 'clip-short.mp4'],
    ['reportPath', openSync, 'openSync', 'hero-2400.jpg'],
  ])('does not treat a "%s" that is missing for a moment as empty', async (key, mock, name, fixture) => {
    await drop('gallery-1600.jpg', 'old.jpg');
    await intake();
    await drop(fixture);
    const path = project.config[key];
    const before = await readFile(path, 'utf8');
    const { [name]: read } = await vi.importActual('node:fs');
    let reads = 0;
    mock.mockImplementation((from, ...rest) => {
      if (basename(String(from)) === basename(path) && ++reads === 2) {
        throw Object.assign(new Error('ENOENT: missing for a moment'), { code: 'ENOENT' });
      }
      return read(from, ...rest);
    });
    try {
      await expect(intake()).rejects.toMatchObject({ name: 'IntakeError', message: expect.stringContaining('ENOENT') });
    } finally { mock.mockImplementation(read); }
    expect(await readFile(path, 'utf8')).toBe(before);
  }, 60000);

  it('stops when a manifest that arrived during the run cannot be read a moment later', async () => {
    await drop('hero-2400.jpg');
    const { manifestPath, imageDir } = project.config;
    const { readFileSync: read } = await vi.importActual('node:fs');
    const text = '{"version":1,"items":[{"alt":"A red door"}]}';
    const arrive = () => {
      writeFileSync(manifestPath, text);
      readFileSync.mockImplementation((path, ...rest) => {
        if (basename(String(path)) !== basename(manifestPath)) return read(path, ...rest);
        unlinkSync(manifestPath);
        return read(path, ...rest);
      });
    };
    try {
      await expect(intake({ signal: afterConverting(arrive) })).rejects.toThrow(/Could not read the manifest/);
    } finally { readFileSync.mockImplementation(read); }
    expect(await exists(manifestPath)).toBe(false);
    expect(await readdir(imageDir)).toEqual([]);
  });

  it.each([['at the start of the run', true], ['earlier in the run', false]])(
    'stops when the manifest it saw %s is gone, instead of starting a new one', async (_when, existing) => {
      if (existing) {
        await drop('gallery-1600.jpg', 'old.jpg');
        await intake();
      }
      await drop('hero-2400.jpg', 'a.jpg');
      if (!existing) await drop('gallery-1600.jpg', 'b.jpg');
      const { manifestPath, imageDir } = project.config;
      // Without an earlier manifest, the one for a.jpg goes missing while b.jpg is converted.
      const { signal } = new AbortController();
      let lost;
      signal.throwIfAborted = () => {
        if (lost || !existsSync(manifestPath) || !readdirSync(imageDir).some((n) => n.endsWith('.tmp.jpg'))) return;
        lost = readFileSync(manifestPath, 'utf8');
        unlinkSync(manifestPath);
      };
      await expect(intake({ signal })).rejects.toMatchObject({ name: 'IntakeError', message: expect.stringContaining('manifest') });
      expect(await exists(manifestPath)).toBe(false);
      expect(await readdir(imageDir)).toEqual([existing ? 'old.jpg' : 'a.jpg']);
      // Nothing was recorded for the unfinished photo, so putting the file back is enough.
      await writeFile(manifestPath, lost);
      await intake();
      expect(await items()).toHaveLength(2);
    });

  it.each([
    ['manifestPath', 'imageDir', 'hero-2400.jpg', 'file'], ['manifestPath', 'imageDir', 'hero-2400.jpg', 'folder'],
    ['manifestPath', 'imageDir', 'hero-2400.jpg', 'content'], ['ledgerPath', 'videoDir', 'clip-short.mp4', 'content'],
    ['ledgerPath', 'videoDir', 'clip-short.mp4', 'file'], ['ledgerPath', 'videoDir', 'clip-short.mp4', 'folder'],
  ])('when "%s" cannot be saved, removes from "%s" only its own %s (replaced %s)', async (key, dirKey, fixture, replaced) => {
    await drop(fixture);
    const dir = project.config[dirKey];
    const act = () => {
      if (replaced === 'folder') {
        renameSync(dir, `${dir}-before`);
        mkdirSync(dir);
      } else if (replaced === 'file') unlinkSync(join(dir, fixture));
      writeFileSync(join(dir, fixture), 'someone else');
      writeFileSync(project.config[key], 'an edit');
    };
    await expect(beforeSaving(project.config[key], act, intake)).rejects.toThrow(/Could not save/);
    expect(await readFile(join(dir, fixture), 'utf8')).toBe('someone else');
    expect(await readdir(dir)).toEqual([fixture]);
  }, 60000);

  it('puts only the first line of an error in the report, whatever the line ending', async () => {
    await drop('hero-2400.jpg');
    createReadStream.mockImplementationOnce(() => { throw new Error('first\r\nsecond'); });
    expect((await intake()).rejected).toEqual([{ file: 'hero-2400.jpg', reason: expect.stringMatching(/^first\. If it opens[^\r\n]*$/) }]);
  });

  it('keeps local folder names out of the report after a system error', async () => {
    await drop('hero-2400.jpg', 'a.jpg');
    const { statSync: stat } = await vi.importActual('node:fs');
    const fail = () => statSync.mockImplementation((path, options) => {
      if (basename(String(path)) === 'images' && options?.bigint) {
        throw Object.assign(new Error(`EIO: i/o error, stat '${path}'`), { code: 'EIO', syscall: 'stat', path });
      }
      return stat(path, options);
    });
    let result;
    try { result = await intake({ signal: afterConverting(fail) }); } finally { statSync.mockImplementation(stat); }
    expect(result.rejected).toEqual([{ file: 'a.jpg', reason: "EIO: i/o error, stat 'images'" }]);
  });

  it('does not publish a file if it cannot tell whether that file changed', async () => {
    await drop('gallery-1600.jpg', 'a.jpg');
    await drop('gallery-1600.jpg', 'b.jpg');
    const { statSync: stat } = await vi.importActual('node:fs');
    statSync.mockImplementation((path, options) => {
      if (basename(String(path)) === 'a.jpg' && options?.bigint) throw new Error('out of reach');
      return stat(path, options);
    });
    let result;
    try { result = await intake(); } finally { statSync.mockImplementation(stat); }
    expect(result.rejected).toEqual([{ file: 'a.jpg', reason: expect.stringMatching(/run again/) }]);
    expect(result.accepted.map((x) => x.file)).toEqual(['b.jpg']);
  });

  it.skipIf(process.platform === 'win32').each(['manifestPath', 'ledgerPath', 'reportPath'])(
    'does not replace a broken link that arrived at "%s" at the same moment', async (key) => {
      await drop('hero-2400.jpg');
      const path = project.config[key];
      const error = await beforeSaving(path, () => symlinkSync('gone', path), () => intake().catch((err) => err));
      expect(error.message).toMatch(/Could not save.*changed/);
      expect(lstatSync(path).isSymbolicLink()).toBe(true);
      expect((await readdir(project.root)).filter((n) => /\.(tmp|lock)$/.test(n))).toEqual([]);
    },
  );

  it('keeps what another computer added to the ledger during the run', async () => {
    await drop('clip-1080p.mp4', 'a.mp4');
    const run = intake();
    await converting();
    writeLedger(project.config.ledgerPath, { version: 1, entries: { other: { target: 'x.mp4' } } });
    await run;
    const { entries } = readLedger(project.config.ledgerPath);
    expect(Object.values(entries).map((e) => e.target).sort()).toEqual(['a.mp4', 'x.mp4']);
  }, 60000);

  it('leaves no lock behind when the disk is too full to write it', async () => {
    await drop('hero-2400.jpg');
    const { writeFileSync: write } = await vi.importActual('node:fs');
    writeFileSync.mockImplementation((to, text, ...rest) => {
      const isLock = String(text).startsWith('media-intake, process');
      write(to, isLock ? '' : text, ...rest);
      if (isLock) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    });
    try { await expect(intake()).rejects.toThrow(/ENOSPC/); } finally { writeFileSync.mockImplementation(write); }
    expect(await exists(`${project.config.manifestPath}.lock`)).toBe(false);
  });

  // ffmpeg 4.4 can report success although it could not write everything.
  it.skipIf(process.platform === 'win32').each([0, 1])('stops, instead of rejecting good files, when the disk is full (exit code %s)', async (code) => {
    const bin = join(project.root, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'ffprobe'), `#!/bin/sh\necho '{"streams":[{"codec_type":"video"}],"format":{"format_name":"mov"}}'\n`, { mode: 0o755 });
    await writeFile(join(bin, 'ffmpeg'), '#!/bin/sh\n[ "$1" = -version ] && exit\n' +
      'echo "Could not write header: No space left on device" >&2\necho "Nothing was written" >&2\n' + `exit ${code}\n`, { mode: 0o755 });
    await drop('clip-short.mp4');
    vi.stubEnv('PATH', bin);
    try {
      await expect(intake()).rejects.toMatchObject({ name: 'IntakeError', message: expect.stringMatching(/disk.*full/) });
    } finally { vi.unstubAllEnvs(); }
    expect(await exists(project.config.reportPath)).toBe(false);
  });

  it('publishes nothing of a video when the disk is too full for its poster', async () => {
    await drop('clip-short.mp4');
    const { writeFileSync: write } = await vi.importActual('node:fs');
    writeFileSync.mockImplementation((to, data, ...rest) => {
      if (!String(to).endsWith('.jpg')) return write(to, data, ...rest);
      write(to, data.subarray(0, data.length / 2));
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    });
    try { await expect(intake()).rejects.toThrow(/disk is full/); } finally { writeFileSync.mockImplementation(write); }
    expect(await readdir(project.config.videoDir)).toEqual([]);
    expect(await intake()).toMatchObject({ videos: [{ file: 'clip-short.mp4' }] });
  }, 60000);

  it('refuses to start while another run holds the lock, and writes nothing', async () => {
    await drop('hero-2400.jpg');
    await writeFile(`${project.config.manifestPath}.lock`, 'someone else');
    await expect(intake()).rejects.toThrow(/media-manifest\.json\.lock/);
    expect(await exists(project.config.imageDir)).toBe(false);
    expect(await readFile(`${project.config.manifestPath}.lock`, 'utf8')).toBe('someone else');
  });

  it('records finished files and removes the unfinished one when stopped', async () => {
    await drop('hero-2400.jpg', 'a.jpg');
    await drop('clip-long.mp4', 'b.mp4');
    const controller = new AbortController();
    const run = intake({ signal: controller.signal });
    run.catch(() => {});
    await converting();
    controller.abort(new Error('stopped'));
    await expect(run).rejects.toThrow('stopped');
    expect((await items()).map((i) => i.file)).toEqual(['/images/a.jpg']);
    expect(await readdir(project.config.videoDir)).toEqual([]);
    expect(await exists(`${project.config.manifestPath}.lock`)).toBe(false);

    await rm(join(project.from, 'b.mp4'));
    expect((await intake()).skipped).toHaveLength(1);
    expect(await readdir(project.config.imageDir)).toEqual(['a.jpg']);
  }, 60000);

  it('writes nothing at all when it is stopped before it starts', async () => {
    project.configure({ manifestPath: 'state/manifest.json' });
    await expect(intake({ signal: AbortSignal.abort(new Error('stopped')) })).rejects.toThrow('stopped');
    expect(await readdir(project.root)).toEqual(['drop']);
  });

  it('still tells where a finished video is after a run that was stopped', async () => {
    await drop('clip-short.mp4', 'a.mp4');
    await intake();
    await rm(project.config.reportPath);
    await intake();
    expect(await readFile(project.config.reportPath, 'utf8')).toContain('`a.mp4`: already published as `a.mp4`');
  }, 60000);

  it('is stopped while it reads the last file, even if that file would be skipped', async () => {
    const path = join(project.from, 'a.jpg');
    await writeFile(path, '');
    await truncate(path, 512 * 1024 * 1024);
    await writeLedger(project.config.ledgerPath, { version: 1, entries: { [await hashFile(path)]: {} } });
    const controller = new AbortController();
    const run = intake({ signal: controller.signal });
    run.catch(() => {});
    await vi.waitFor(async () => expect(await exists(project.config.imageDir)).toBe(true), { interval: 1 });
    controller.abort(new Error('stopped'));
    await expect(run).rejects.toThrow('stopped');
    expect(await exists(project.config.reportPath)).toBe(false);
  }, 30000);

  it.skipIf(process.platform === 'win32')('does not blame ffmpeg when stopped while checking it', async () => {
    const bin = join(project.root, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'ffmpeg'), `#!/bin/sh\n: > "${bin}/started"\nexec /bin/sleep 30\n`, { mode: 0o755 });
    await drop('clip-short.mp4');
    vi.stubEnv('PATH', bin);
    try {
      const controller = new AbortController();
      const run = intake({ signal: controller.signal });
      run.catch(() => {});
      await vi.waitFor(async () => expect(await exists(join(bin, 'started'))).toBe(true), { timeout: 5000 });
      controller.abort(new Error('stopped'));
      await expect(run).rejects.toThrow(/^stopped$/);
    } finally { vi.unstubAllEnvs(); }
  }, 10000);

  // Root ignores permissions, and Windows handles them differently.
  describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('when a folder becomes read-only', () => {
    const locked = async (dir, fn) => {
      await chmod(dir, 0o500);
      try { return await fn(); } finally { await chmod(dir, 0o700); }
    };

    it('keeps a photo that is in the manifest even if the ledger cannot be saved', async () => {
      await mkdir(join(project.root, 'state'));
      project.configure({ ledgerPath: 'state/ledger.json' });
      await drop('hero-2400.jpg', 'a.jpg');
      await locked(join(project.root, 'state'), () => expect(intake()).rejects.toThrow(/ledger/i));
      expect(await items()).toHaveLength(1);
      expect(await readdir(project.config.imageDir)).toEqual(['a.jpg']);
      expect((await intake()).skipped).toHaveLength(1);
    });

    it('removes a video that could not be recorded', async () => {
      await mkdir(join(project.root, 'state'));
      project.configure({ ledgerPath: 'state/ledger.json' });
      await drop('clip-short.mp4');
      await locked(join(project.root, 'state'), () => expect(intake()).rejects.toThrow(/ledger/i));
      expect(await readdir(project.config.videoDir)).toEqual([]);
    }, 60000);

    it('removes a photo that could not be added to the manifest', async () => {
      await mkdir(join(project.root, 'state'));
      project.configure({ manifestPath: 'state/manifest.json' });
      await drop('clip-1080p.mp4', 'a.mp4');
      await drop('hero-2400.jpg', 'b.jpg');
      const run = intake();
      run.catch(() => {});
      await converting();
      await locked(join(project.root, 'state'), () => expect(run).rejects.toThrow(/manifest/i));
      expect(await readdir(project.config.imageDir)).toEqual([]);
    }, 60000);

    it('stops, instead of rejecting photos, when the manifest can no longer be reached', async () => {
      await mkdir(join(project.root, 'state'));
      project.configure({ manifestPath: 'state/manifest.json' });
      await drop('clip-1080p.mp4', 'a.mp4');
      await drop('hero-2400.jpg', 'b.jpg');
      const run = intake();
      run.catch(() => {});
      await converting();
      await chmod(join(project.root, 'state'), 0o000);
      try {
        await expect(run).rejects.toMatchObject({ name: 'IntakeError', message: expect.stringContaining('EACCES') });
      } finally { await chmod(join(project.root, 'state'), 0o700); }
      expect(await exists(project.config.reportPath)).toBe(false);
    }, 60000);

    it('goes on with the other files when one original can no longer be reached', async () => {
      const elsewhere = join(project.root, 'elsewhere');
      await mkdir(elsewhere);
      await drop('hero-2400.jpg', join('..', 'elsewhere', 'a.jpg'));
      await symlink(join(elsewhere, 'a.jpg'), join(project.from, 'a.jpg'));
      await drop('gallery-1600.jpg', 'b.jpg');
      let result;
      try {
        result = await intake({ signal: afterConverting(() => chmodSync(elsewhere, 0o000)) });
      } finally { await chmod(elsewhere, 0o700); }
      expect(result.rejected).toEqual([{ file: 'a.jpg', reason: expect.stringMatching(/run again/) }]);
      expect(result.accepted.map((a) => a.file)).toEqual(['b.jpg']);
    });

    it('stops, instead of rejecting good files, when an output folder can no longer be reached', async () => {
      const parent = join(project.root, 'public');
      await drop('hero-2400.jpg', 'a.jpg');
      try {
        await expect(intake({ signal: afterConverting(() => chmodSync(parent, 0o000)) })).rejects.toMatchObject({
          name: 'IntakeError', message: expect.stringContaining('Cannot write to "imageDir"'),
        });
      } finally { await chmod(parent, 0o700); }
      expect(await exists(project.config.reportPath)).toBe(false);
    });

    it('does not replace a manifest that is marked read-only', async () => {
      await drop('gallery-1600.jpg', 'a.jpg');
      await intake();
      await drop('hero-2400.jpg', 'b.jpg');
      const { manifestPath, imageDir } = project.config;
      const before = await readFile(manifestPath, 'utf8');
      await chmod(manifestPath, 0o444);
      await expect(intake()).rejects.toThrow(/Could not save the manifest/);
      expect(await readFile(manifestPath, 'utf8')).toBe(before);
      expect(await readdir(imageDir)).toEqual(['a.jpg']);
    });

    it.each(['hero-2400.jpg', 'clip-short.mp4'])('records %s even if its folder is lost right after publishing', async (fixture) => {
      const parent = join(project.root, 'public');
      const [a, b] = ['a', 'b'].map((n) => `${n}.${fixture.split('.')[1]}`);
      await drop(fixture, a);
      await drop(fixture, b);
      const { linkSync: link } = await vi.importActual('node:fs');
      linkSync.mockImplementation((from, to) => {
        link(from, to);
        if (basename(dirname(dirname(to))) === 'public' && to.endsWith('.jpg')) chmodSync(parent, 0o000);
      });
      let result;
      try { result = await intake(); } finally {
        linkSync.mockImplementation(link);
        await chmod(parent, 0o700);
      }
      expect(result.rejected).toEqual([]);
      expect(result.accepted.map((x) => x.file)).toEqual([a]);
      expect(result.skipped.map((x) => x.file)).toEqual([b]);
      expect(Object.values(readLedger(project.config.ledgerPath).entries).map((e) => e.source)).toEqual([a]);
    }, 60000);

    it.each(['imageDir', 'videoDir'])('stops before converting anything if "%s" is read-only', async (key) => {
      await drop('hero-2400.jpg');
      await mkdir(project.config[key], { recursive: true });
      await locked(project.config[key], () => expect(intake()).rejects.toMatchObject({
        name: 'IntakeError', message: expect.stringContaining(`"${key}"`),
      }));
      expect(await exists(project.config.manifestPath)).toBe(false);
    });

    it('keeps finished work when only the report cannot be saved', async () => {
      await mkdir(join(project.root, 'reports'));
      project.configure({ reportPath: 'reports/report.md' });
      await drop('hero-2400.jpg');
      await locked(join(project.root, 'reports'), () => expect(intake()).rejects.toThrow(/report/i));
      expect(await items()).toHaveLength(1);
    });
  });
});
