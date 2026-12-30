import { describe, expect, it } from 'vitest';
import { win32 } from 'node:path';
import { resolveConfig } from '../lib/config.mjs';
import { manifestName, renderReport } from '../lib/report.mjs';

const config = resolveConfig({
  manifestPath: 'content/media.json', reportPath: 'report.md', categories: ['food', 'interior'],
}, process.cwd());
const empty = { accepted: [], rejected: [], skipped: [], small: [], videos: [], dryRun: false };
const report = (result, cfg = config) => renderReport({ ...empty, ...result }, cfg);

describe('renderReport', () => {
  it('lists every accepted photo as needing a description, and says where to write it', () => {
    const out = report({ accepted: [{ file: 'a.png', target: 'a.jpg', slot: 'hero' }] });
    expect(out).toContain('`a.png`');
    expect(out).toContain('content/media.json');
    expect(out).toMatch(/alt/);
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
