import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync,
  truncateSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock, publishAll, writeAtomic } from '../lib/files.mjs';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, linkSync: vi.fn(actual.linkSync) };
});

let dir;
const at = (name) => join(dir, name);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'files-'));
  writeFileSync(at('new1'), 'new 1');
  writeFileSync(at('new2'), 'new 2');
});

const both = () => [{ from: at('new1'), to: at('a') }, { from: at('new2'), to: at('b') }];

// Does something after "a" is published and before "b" is.
const betweenFiles = (act) => {
  const link = linkSync.getMockImplementation();
  linkSync.mockImplementation((from, to) => {
    if (to === at('b')) act();
    return link(from, to);
  });
};

// exFAT drives and some network folders have no hard links.
const noHardLinks = () => linkSync.mockImplementation(() => {
  throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' });
});

describe.each([['with hard links', () => {}], ['without hard links', noHardLinks]])('publishAll %s', (_label, prepare) => {
  beforeEach(async () => {
    linkSync.mockImplementation((await vi.importActual('node:fs')).linkSync);
    prepare();
  });

  it('publishes every file', () => {
    const undo = publishAll(both());
    expect([readFileSync(at('a'), 'utf8'), readFileSync(at('b'), 'utf8')]).toEqual(['new 1', 'new 2']);
    undo();
    expect(readdirSync(dir).sort()).toEqual(['new1', 'new2']);
  });

  it('publishes none when a later name is taken, and leaves the taken file alone', () => {
    writeFileSync(at('b'), 'published');
    expect(publishAll(both())).toBe(false);
    expect(existsSync(at('a'))).toBe(false);
    expect(readFileSync(at('b'), 'utf8')).toBe('published');
  });

  // With hard links, writing into the published file also changes the temp file.
  it.each([
    ['replaced', 'someone else', () => unlinkSync(at('a'))],
    ['overwritten', 'someone else', () => {}],
    ['overwritten with the same size', 'other', () => {}],
  ])('leaves a file alone that was %s right after publishing', (_how, text, prepareFile) => {
    writeFileSync(at('b'), 'published');
    betweenFiles(() => {
      prepareFile();
      writeFileSync(at('a'), text);
      utimesSync(at('a'), 1, 1); // some drives keep the time in steps of seconds
    });
    expect(publishAll(both())).toBe(false);
    expect(readFileSync(at('a'), 'utf8')).toBe(text);
  });

  it.skipIf(process.platform === 'win32')('leaves a link alone that took the place of a published file', () => {
    writeFileSync(at('b'), 'published');
    betweenFiles(() => {
      renameSync(at('a'), at('moved'));
      symlinkSync(at('moved'), at('a'));
    });
    expect(publishAll(both())).toBe(false);
    expect(readdirSync(dir)).toContain('a');
  });

  it('writeAtomic creates a file that was not there, but only if it still is not', () => {
    writeAtomic(at('a'), 'first', null);
    expect(() => writeAtomic(at('a'), 'second', null)).toThrow(/changed/);
    expect(readFileSync(at('a'), 'utf8')).toBe('first');
    expect(readdirSync(dir).sort()).toEqual(['a', 'new1', 'new2']);
  });

  it.skipIf(process.platform === 'win32')('counts a broken link as taken instead of writing through it', () => {
    symlinkSync(at('elsewhere'), at('a'));
    expect(publishAll([{ from: at('new1'), to: at('a') }])).toBe(false);
    expect(existsSync(at('elsewhere'))).toBe(false);
  });
});

describe('taking back a published file', () => {
  beforeEach(async () => { linkSync.mockImplementation((await vi.importActual('node:fs')).linkSync); });

  it('leaves another file alone even if it has the same size and time', () => {
    utimesSync(at('new1'), 1, 1);
    const undo = publishAll([{ from: at('new1'), to: at('a') }]);
    writeFileSync(at('other'), 'other');
    utimesSync(at('other'), 1, 1);
    renameSync(at('other'), at('a'));
    undo();
    expect(readFileSync(at('a'), 'utf8')).toBe('other');
  });

  it('leaves a file alone that has another size, even with the same time', () => {
    utimesSync(at('new1'), 1, 1);
    const undo = publishAll([{ from: at('new1'), to: at('a') }]);
    writeFileSync(at('a'), 'someone else');
    utimesSync(at('a'), 1, 1);
    undo();
    expect(readFileSync(at('a'), 'utf8')).toBe('someone else');
  });

  it.skipIf(process.platform === 'win32')('works for a file over 2 GiB', () => {
    truncateSync(at('new1'), 2 ** 31 + 1);
    publishAll([{ from: at('new1'), to: at('a') }])();
    expect(existsSync(at('a'))).toBe(false);
  });
});

describe('acquireLock', () => {
  it('allows one owner at a time', () => {
    const release = acquireLock(at('lock'));
    expect(() => acquireLock(at('lock'))).toThrow(/delete this file/);
    release();
    expect(readdirSync(dir)).not.toContain('lock');
  });

  it('does not remove a lock that now belongs to another run', () => {
    const release = acquireLock(at('lock'));
    writeFileSync(at('lock'), 'another run');
    release();
    expect(readFileSync(at('lock'), 'utf8')).toBe('another run');
  });
});

it.skipIf(process.platform === 'win32').each([0o600, 0o666])('writeAtomic keeps the permissions of a file (%i)', (mode) => {
  chmodSync(at('new1'), mode);
  writeAtomic(at('new1'), 'changed');
  expect(readFileSync(at('new1'), 'utf8')).toBe('changed');
  expect(statSync(at('new1')).mode & 0o777).toBe(mode);
});
