import { describe, expect, it } from 'vitest';
import { win32 } from 'node:path';
import { resolveConfig } from '../lib/config.mjs';
import { manifestName, renderReport } from '../lib/report.mjs';

const config = resolveConfig({
  manifestPath: 'content/media.json', reportPath: 'report.md', categories: ['food', 'interior'],
}, process.cwd());
const empty = { accepted: [], rejected: [], skipped: [], small: [], videos: [], missing: [], ignored: [], pending: 0, dryRun: false };
const report = (result, cfg = config) => renderReport({ ...empty, ...result }, cfg);

describe('renderReport', () => {
  it('lists every accepted photo as needing a description, and says where to write it', () => {
    const out = report({ accepted: [{ file: 'a.png', target: 'a.jpg', slot: 'hero' }] });
    expect(out).toContain('`a.png`');
    expect(out).toContain('content/media.json');
    expect(out).toMatch(/alt/);
  });

  it('asks to check a photo for damage only if the tool could not do so', () => {
    const photo = { file: 'a.jpg', target: 'a.jpg', slot: 'hero' };
    expect(report({ accepted: [{ ...photo, lenient: true }] })).toMatch(/`a\.jpg` \(hero\)\..*damage/);
    expect(report({ accepted: [photo] })).not.toMatch(/damage/);
  });

  it('lists the allowed categories only when some are configured', () => {
    const result = { accepted: [{ file: 'a.png', target: 'a.jpg', slot: 'hero' }] };
    expect(report(result)).toContain('food, interior');
    expect(report(result, { ...config, categories: [] })).not.toMatch(/category/i);
  });

  it('lists rejections, skips and small photos with their reasons', () => {
    const out = report({
      rejected: [{ file: 'tiny.jpg', reason: 'width 320px is below the 900px minimum' }],
      skipped: [{ file: 'dupe.jpg', reason: 'already published' }],
      small: [{ file: 'mid.jpg', width: 1000 }],
    });
    expect(out).toContain('`tiny.jpg`: width 320px');
    expect(out).toContain('`dupe.jpg`: already published');
    expect(out).toContain('`mid.jpg`: 1000px wide');
  });

  it('lists each video with its paths and says it is not in the manifest', () => {
    const out = report({
      accepted: [{ file: 'clip.mov', target: 'clip.mp4', slot: 'video' }],
      videos: [{ file: 'clip.mov', destination: '/videos/clip.mp4', poster: '/videos/clip-poster.jpg' }],
    });
    expect(out).toContain('/videos/clip.mp4');
    expect(out).toContain('/videos/clip-poster.jpg');
    expect(out).toMatch(/not in the manifest/i);
  });

  it('counts every group', () => {
    const files = (n) => Array.from({ length: n }, (_, i) => ({ file: `${i}.jpg`, target: `${i}.jpg`, reason: 'x', slot: 'hero' }));
    const out = report({ accepted: files(1), rejected: files(2), skipped: files(3), missing: files(4), ignored: ['a', 'b', 'c', 'd', 'e'] });
    expect(out).toMatch(/Accepted: 1\n- Rejected: 2\n- Skipped: 3\n- Missing: 4\n- Ignored: 5\n/);
  });

  // Deleting the entry of a photo also deletes the text that a person wrote in it.
  it('says to save the text of an entry before it says to delete the entry', () => {
    const out = report({ missing: [{ file: 'a.jpg', reason: 'gone' }] });
    const [save, remove, restore] = [/save a copy of the text/i, /delete the entry/i, /put (the|your) text back/i].map((r) => out.search(r));
    expect(save).toBeGreaterThan(-1);
    expect(remove).toBeGreaterThan(save);
    expect(restore).toBeGreaterThan(remove);
    expect(out).toMatch(/keep the original/i);
  });

  it('says how many earlier photos still have the placeholder', () => {
    expect(report({ pending: 2 })).toMatch(/2 photos from earlier runs.*Image pending description/);
    expect(report({ pending: 1 })).toMatch(/1 photo from an earlier run/);
    expect(report({})).not.toMatch(/earlier/);
  });

  it('says so when a section is empty', () => {
    expect(report({})).toMatch(/none/i);
  });

  it('makes a dry run obvious', () => {
    expect(report({ dryRun: true })).toMatch(/dry run.*nothing was written/is);
    expect(report({})).not.toMatch(/dry run/i);
  });

  it('shows only the file name when the manifest is on another Windows drive', () => {
    const paths = { reportPath: 'D:\\out\\report.md', manifestPath: 'C:\\Users\\someone\\media.json' };
    expect(manifestName(paths, win32)).toBe('media.json');
  });
});
