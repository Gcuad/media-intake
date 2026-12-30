import { beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, resolveConfig } from '../lib/config.mjs';
import { IntakeError } from '../lib/errors.mjs';

let dir;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'config with space ')); });

describe('resolveConfig', () => {
  it('fills every setting with a default, relative to the base folder', () => {
    expect(resolveConfig({}, dir)).toEqual({
      imageDir: join(dir, 'public', 'images'),
      publicImagePath: '/images',
      videoDir: join(dir, 'public', 'videos'),
      publicVideoPath: '/videos',
      manifestPath: join(dir, 'media-manifest.json'),
      ledgerPath: join(dir, '.media-intake-ledger.json'),
      reportPath: join(dir, 'media-intake-report.md'),
      categories: [],
      customFields: [],
      thresholds: { minWidth: 900, smallWidth: 1400, heroWidth: 2000 },
      placeholderAlt: 'Image pending description',
      maxVideoMB: 25,
    });
  });

  it('merges a partial thresholds object with the defaults', () => {
    expect(resolveConfig({ thresholds: { minWidth: 600 } }, dir).thresholds)
      .toEqual({ minWidth: 600, smallWidth: 1400, heroWidth: 2000 });
  });

  it.each(['/', '/my images', '//cdn.example.com/a', 'https://example.com/images'])('accepts "%s" as a public path', (publicImagePath) => {
    expect(() => resolveConfig({ publicImagePath }, dir)).not.toThrow();
  });

  it('accepts a full URL as a public path and drops trailing slashes', () => {
    const c = resolveConfig({ publicImagePath: 'https://cdn.example.com/img/', publicVideoPath: '/' }, dir);
    expect(c.publicImagePath).toBe('https://cdn.example.com/img');
    expect(c.publicVideoPath).toBe('');
  });

  it.each([
    ['a non-object', [], /must export an object/],
    ['an unknown setting', { imagesDir: 'x' }, /unknown setting "imagesDir"/],
    ['an unknown threshold', { thresholds: { min: 1 } }, /unknown setting "thresholds\.min"/],
    ['an empty path', { imageDir: '' }, /"imageDir"/],
    ['a relative public path', { publicImagePath: 'images' }, /"publicImagePath".*"\/"/],
    ['categories that are not a list', { categories: 'a' }, /"categories"/],
    ['a blank category', { categories: ['a', ' '] }, /"categories"/],
    ['a repeated custom field', { customFields: ['a', 'a'] }, /"customFields"/],
    ['a blank placeholder', { placeholderAlt: ' ' }, /"placeholderAlt"/],
    ['a zero threshold', { thresholds: { minWidth: 0 } }, /"thresholds\.minWidth"/],
    ['thresholds in the wrong order', { thresholds: { minWidth: 1500 } }, /minWidth.*smallWidth/],
    ['a hero width below the minimum', { thresholds: { heroWidth: 500 } }, /minWidth.*heroWidth/],
    ['a negative video limit', { maxVideoMB: -1 }, /"maxVideoMB"/],
    ['a public path without a host', { publicImagePath: 'https://' }, /"publicImagePath"/],
    ['a public path with an empty host', { publicImagePath: 'https:///foo' }, /"publicImagePath"/],
    ['a public path that is no address', { publicImagePath: '//[' }, /"publicImagePath"/],
    ['a path with an invisible null character', { imageDir: 'a\0b' }, /"imageDir"/],
    ['a public path with a space after it', { publicImagePath: 'https://cdn.example.com ' }, /"publicImagePath".*spaces/],
    ['a public path that ends with a space', { publicVideoPath: '/videos ' }, /"publicVideoPath"/],
    ['a public path with a line break', { publicImagePath: '/a\nb' }, /"publicImagePath"/],
    ['a public path with a backslash', { publicImagePath: '/a\\b' }, /"publicImagePath".*"\\"/],
    ['a public path with a loose percent sign', { publicImagePath: '/100% stuff' }, /"publicImagePath".*%25/],
    ['a public path with an impossible character', { publicImagePath: '/%FF' }, /"publicImagePath"/],
    ['a public path of slashes only', { publicImagePath: '//' }, /"publicImagePath"/],
    ['a public path that starts with three slashes', { publicImagePath: '///images' }, /"publicImagePath".*extra slashes/],
    ['a list with an empty slot', { customFields: ['a', , 'b'] }, /"customFields"/],
    ['a public path with a query', { publicVideoPath: '/v?size=l' }, /"publicVideoPath"/],
    ['two names that differ only in case', { manifestPath: 'Data.json', ledgerPath: 'data.json' }, /same file/],
    ['two names that a Mac treats as one', { manifestPath: 'Stra\u00dfe.json', ledgerPath: 'STRASSE.json' }, /same file/],
    ['two files sharing one path', { manifestPath: 'a.json', ledgerPath: './a.json' }, /same file/],
  ])('rejects %s', (_label, raw, message) => {
    expect(() => resolveConfig(raw, dir)).toThrow(IntakeError);
    expect(() => resolveConfig(raw, dir)).toThrow(message);
  });
});

describe('loadConfig', () => {
  it('uses the defaults when there is no config file', async () => {
    const { config, configPath } = await loadConfig({ cwd: dir });
    expect(configPath).toBe(null);
    expect(config.imageDir).toBe(join(dir, 'public', 'images'));
  });

  it('finds media-intake.config.mjs in the working folder', async () => {
    await writeFile(join(dir, 'media-intake.config.mjs'), `export default { categories: ['food'] };`);
    const { config } = await loadConfig({ cwd: dir });
    expect(config.categories).toEqual(['food']);
  });

  it('resolves paths from the config file, not the working folder', async () => {
    await mkdir(join(dir, 'site'));
    await writeFile(join(dir, 'site', 'my.config.mjs'), `export default { imageDir: 'img' };`);
    const { config } = await loadConfig({ cwd: dir, configPath: join('site', 'my.config.mjs') });
    expect(config.imageDir).toBe(join(dir, 'site', 'img'));
  });

  it.skipIf(process.platform === 'win32')('does not use the defaults when the config file is a broken link', async () => {
    await symlink('gone', join(dir, 'media-intake.config.mjs'));
    await expect(loadConfig({ cwd: dir })).rejects.toThrow(/Could not load config file/);
  });

  it('fails when a config file named on the command line does not exist', async () => {
    await expect(loadConfig({ cwd: dir, configPath: 'nope.mjs' })).rejects.toThrow(/not found.*nope\.mjs/i);
  });

  it('fails when the file has no default export', async () => {
    await writeFile(join(dir, 'media-intake.config.mjs'), `export const x = 1;`);
    await expect(loadConfig({ cwd: dir })).rejects.toThrow(/export default/);
  });

  it('shows the reason when a config throws something other than an Error', async () => {
    await writeFile(join(dir, 'media-intake.config.mjs'), `throw 'boom';`);
    await expect(loadConfig({ cwd: dir })).rejects.toThrow(/boom/);
  });

  it('names the file when it cannot be loaded', async () => {
    await writeFile(join(dir, 'media-intake.config.mjs'), `export default {`);
    const err = await loadConfig({ cwd: dir }).catch((e) => e);
    expect(err).toBeInstanceOf(IntakeError);
    expect(err.message).toContain('media-intake.config.mjs');
  });
});
