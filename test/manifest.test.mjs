import { beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createItem, emptyManifest, readManifest, writeManifest, MANIFEST_VERSION } from '../lib/manifest.mjs';

let dir;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'manifest-')); });

const base = {
  file: '/images/blue-door.jpg', slot: 'gallery', alt: 'Image pending description',
  width: 1600, height: 1200, hash: 'sha256:abc', addedAt: '2026-01-15', small: false,
};

describe('createItem', () => {
  it('leaves the category and every custom field null for a person to fill in', () => {
    expect(createItem({ ...base, customFields: ['photographer', 'location'] })).toEqual({
      ...base, category: null, fields: { photographer: null, location: null },
    });
  });

  it('has no custom fields unless some are configured', () => {
    expect(createItem(base).fields).toEqual({});
  });
});

describe('manifest io', () => {
  it('returns an empty manifest when absent', async () => {
    expect(await readManifest(join(dir, 'nope.json'))).toEqual({ version: MANIFEST_VERSION, items: [] });
  });

  it('round-trips', async () => {
    const p = join(dir, 'manifest.json');
    const m = emptyManifest();
    m.items.push(createItem(base));
    await writeManifest(p, m);
    expect(await readManifest(p)).toEqual(m);
  });

  it.each([
    ['broken JSON', '{'],
    ['another tool\'s JSON', '{"name":"x"}'],
    ['a manifest without items', '{"version":1}'],
    ['items that are not a list', '{"version":1,"items":{}}'],
    ['an empty item', '{"version":1,"items":[null]}'],
  ])('names the file when it holds %s', async (_label, content) => {
    const p = join(dir, 'bad.json');
    await writeFile(p, content);
    await expect((async () => readManifest(p))()).rejects.toThrow(/bad\.json/);
  });
});
