import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { link, lstat, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emptyManifest, readManifest, writeManifest } from '../lib/manifest.mjs';
import { useProject } from './project.mjs';

const project = useProject();
const { drop, intake } = project;

describe('protecting the originals', () => {
  it('refuses an output folder that is the intake folder', async () => {
    project.configure({ imageDir: 'drop' });
    await drop('hero-2400.jpg');
    await expect(intake()).rejects.toThrow(/"imageDir".*intake folder/);
  });

  it('refuses a report, manifest or video folder inside the intake folder', async () => {
    for (const key of ['reportPath', 'manifestPath', 'ledgerPath', 'videoDir']) {
      project.configure({ [key]: 'drop/x' });
      await expect(intake()).rejects.toThrow(new RegExp(`"${key}".*intake folder`));
    }
  });

  it.skipIf(process.platform === 'win32')('sees through a symlink to the intake folder', async () => {
    await symlink(project.from, join(project.root, 'link'));
    project.configure({ imageDir: 'link/out' });
    await expect(intake()).rejects.toThrow(/"imageDir".*intake folder/);
  });

  describe.skipIf(process.platform === 'win32')('links and unusual names', () => {
    it.each(['reportPath', 'manifestPath', 'ledgerPath', 'imageDir'])('refuses a broken link at "%s"', async (key) => {
      await symlink(join(project.from, 'escaped'), join(project.root, 'link'));
      project.configure({ [key]: 'link' });
      await drop('hero-2400.jpg');
      await expect(intake()).rejects.toThrow(new RegExp(`"${key}".*link`));
      expect(await readdir(project.from)).toEqual(['hero-2400.jpg']);
    });

    it('refuses a link that points to itself', async () => {
      await symlink('loop', join(project.root, 'loop'));
      project.configure({ imageDir: 'loop' });
      await expect(intake()).rejects.toMatchObject({ name: 'IntakeError' });
    });

    it('does not follow a broken link that sits at an output name', async () => {
      await mkdir(project.config.imageDir, { recursive: true });
      await symlink(join(project.from, 'escaped.jpg'), join(project.config.imageDir, 'a.jpg'));
      await drop('hero-2400.jpg', 'a.jpg');
      expect((await intake()).accepted[0].target).toMatch(/^a-/);
      expect(await readdir(project.from)).toEqual(['a.jpg']);
    });

    it('treats a backslash as part of a name, not as a way out of the folder', async () => {
      project.configure({ reportPath: 'drop/..\\report.md' });
      await expect(intake()).rejects.toThrow(/"reportPath".*intake folder/);
    });

    it('updates a manifest through a link and keeps the link', async () => {
      await mkdir(join(project.root, 'content'));
      await writeManifest(join(project.root, 'content', 'real.json'), emptyManifest());
      await symlink(join('content', 'real.json'), project.config.manifestPath);
      await drop('hero-2400.jpg');
      await intake();
      expect((await lstat(project.config.manifestPath)).isSymbolicLink()).toBe(true);
      expect((await readManifest(join(project.root, 'content', 'real.json'))).items).toHaveLength(1);
    });

    it('refuses two settings that reach the same file through a link', async () => {
      await writeManifest(project.config.manifestPath, emptyManifest());
      await symlink(project.config.manifestPath, join(project.root, 'alias.md'));
      project.configure({ reportPath: 'alias.md' });
      await expect(intake()).rejects.toThrow(/same file/);
    });
  });

  // macOS shows every folder under a second path that is not a link.
  describe.skipIf(!existsSync('/System/Volumes/Data/private'))('one folder with two paths', () => {
    const alias = async (...names) => join('/System/Volumes/Data', await realpath(project.root), ...names);

    it('refuses to write into the originals through the other path', async () => {
      await drop('hero-2400.jpg');
      for (const key of ['imageDir', 'videoDir', 'manifestPath', 'ledgerPath', 'reportPath']) {
        project.configure({ [key]: await alias('drop', 'new', 'x') });
        await expect(intake()).rejects.toThrow(new RegExp(`"${key}".*intake folder`));
      }
      project.configure({});
      await expect(intake({ from: await alias() })).rejects.toThrow(/intake folder/);
      expect(await readdir(project.from)).toEqual(['hero-2400.jpg']);
      expect(await readdir(project.root)).toEqual(['drop']);
    });

    it('refuses two settings that reach the same file, whether or not it exists yet', async () => {
      project.configure({ reportPath: await alias('media-manifest.json') });
      await expect(intake()).rejects.toThrow(/same file/);
      await writeManifest(project.config.manifestPath, emptyManifest());
      await expect(intake()).rejects.toThrow(/same file/);
      expect(await readManifest(project.config.manifestPath)).toEqual(emptyManifest());
    });

    it('gives two files different names in a folder that both settings share', async () => {
      project.configure({ videoDir: await alias('public', 'images'), publicVideoPath: '/images' });
      await drop('clip-short.mp4', 'a.mp4');
      await drop('hero-2400.jpg', 'a-poster.jpg');
      const dry = await intake({ dryRun: true });
      expect((await intake()).accepted).toEqual(dry.accepted);
      expect(await readdir(project.config.imageDir)).toHaveLength(3);
    }, 60000);

    it('accepts one folder that two settings name differently', async () => {
      project.configure({ imageDir: '/private', videoDir: '/System/Volumes/Data/private', publicVideoPath: '/images' });
      await expect(intake({ dryRun: true })).resolves.toBeTruthy();
    });
  });

  it.skipIf(process.platform === 'win32').each(['reportPath', 'manifestPath', 'ledgerPath'])('refuses a device as "%s"', async (key) => {
    project.configure({ [key]: '/dev/null' });
    await expect(intake({ dryRun: true })).rejects.toThrow(new RegExp(`"${key}".*not a regular file`));
  });

  it.skipIf(process.platform === 'win32')('refuses a report that is a link to a photo or video', async () => {
    const photo = join(project.root, 'portrait.JPG');
    await writeFile(photo, 'a photo');
    await symlink(photo, project.config.reportPath);
    await expect(intake()).rejects.toThrow(/"reportPath".*photo or video/);
    expect(await readFile(photo, 'utf8')).toBe('a photo');
  });

  it('replaces an earlier report, but no other file, whatever its type', async () => {
    await drop('hero-2400.jpg');
    const path = project.config.reportPath;
    for (const content of [Buffer.from('II*\0 a TIFF photo'), Buffer.from('# My own notes\n'), Buffer.from('# Media intake report for May\nnotes')]) {
      await writeFile(path, content);
      for (const dryRun of [true, false]) await expect(intake({ dryRun })).rejects.toThrow(/"reportPath".*not a report/);
      expect(await readFile(path)).toEqual(content);
      expect(existsSync(project.config.imageDir)).toBe(false);
    }
    for (const content of ['', '# Media intake report', '\ufeff# Media intake report\r\n\r\nedited']) {
      await writeFile(path, content);
      await intake();
      expect(await readFile(path, 'utf8')).toMatch(/^# Media intake report\n/);
    }
  });

  it('does not write through a report that is a hard link', async () => {
    await writeFile(join(project.from, 'notes.txt'), '# Media intake report\nan original');
    await link(join(project.from, 'notes.txt'), project.config.reportPath);
    await intake();
    expect(await readFile(join(project.from, 'notes.txt'), 'utf8')).toBe('# Media intake report\nan original');
    expect(await readFile(project.config.reportPath, 'utf8')).toContain('Accepted: 0');
  });
});
