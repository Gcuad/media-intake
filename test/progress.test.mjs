import { describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readManifest, writeManifest } from '../lib/manifest.mjs';
import { exists, useProject } from './project.mjs';

const project = useProject();
const { drop, intake, items } = project;

describe('saving progress', () => {
  // Resolves once a video is being converted, so a test can act in the middle of a run.
  const converting = () => vi.waitFor(async () => {
    expect((await readdir(project.config.videoDir)).length).toBeGreaterThan(0);
  }, { timeout: 20000, interval: 5 });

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

    it('keeps finished work when only the report cannot be saved', async () => {
      await mkdir(join(project.root, 'reports'));
      project.configure({ reportPath: 'reports/report.md' });
      await drop('hero-2400.jpg');
      await locked(join(project.root, 'reports'), () => expect(intake()).rejects.toThrow(/report/i));
      expect(await items()).toHaveLength(1);
    });
  });
});
