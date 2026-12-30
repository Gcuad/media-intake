import { randomUUID } from 'node:crypto';
import {
  accessSync, chmodSync, closeSync, constants, copyFileSync, linkSync, lstatSync, openSync, readFileSync, renameSync,
  statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { IntakeError } from './errors.mjs';

// These calls are synchronous on purpose. Publishing a file and recording it
// must not be split by a Ctrl-C, and signal handlers cannot run in between.

export function removeQuietly(path) {
  try { unlinkSync(path); } catch { /* best effort: never hide the real cause */ }
}

// Keeps numbers that would come back different, such as long ids, as they were typed.
const exactNumbers = (_key, value, { source }) =>
  (typeof value === 'number' && String(value) !== source ? JSON.rawJSON(source) : value);

// JSON.parse keeps only the last of two equal names in one entry, so the other text
// would be lost at the next save. Expects valid JSON.
function checkNames(raw, describe) {
  const open = [];
  for (const { 0: token, 1: name, 2: isName, index } of raw.matchAll(/("[^"\\]*(?:\\.[^"\\]*)*")(\s*:)?|[{}]/g)) {
    if (token === '{') open.push(new Set());
    else if (token === '}') open.pop();
    else if (isName) {
      const key = JSON.parse(name);
      if (open.at(-1).has(key)) {
        throw new IntakeError(`${describe} has "${key}" twice in one entry, at line ${raw.slice(0, index).split('\n').length}. Save a copy with a name that no other file has. Then join what both hold, or split them if two entries ran together`);
      }
      open.at(-1).add(key);
    }
  }
}

// Reads a JSON file of the form { version, [key]: ... }. Returns null if absent.
// With "mustExist", for a file that was there a moment ago, that is an error: a
// network drive can lose a file briefly, and its content must not count as empty.
export function readVersionedJson(path, { label, version, key, isValid, mustExist = false }) {
  let bytes, raw;
  try {
    bytes = readFileSync(path);
  } catch (err) {
    if (err.code === 'ENOENT' && !mustExist) return null;
    throw new IntakeError(`Could not read the ${label} at ${path}: ${err.message}`);
  }
  try {
    // Strict: otherwise letters in another encoding would be lost at the next save.
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new IntakeError(`The ${label} at ${path} is not saved as UTF-8 text. Save a copy with a name that no other file has. Then save it as UTF-8 in your editor, check the accented letters and try again`);
  }
  let parsed, exact;
  try {
    parsed = JSON.parse(raw);
    exact = JSON.parse(raw, exactNumbers);
  } catch (err) {
    throw new IntakeError(`The ${label} at ${path} is not valid JSON: ${err.message}`);
  }
  if (parsed?.version !== version) {
    throw new IntakeError(`The ${label} at ${path} is version ${JSON.stringify(parsed?.version)}, expected ${version}`);
  }
  if (!isValid(parsed[key])) {
    throw new IntakeError(`The ${label} at ${path} has a missing or malformed "${key}"`);
  }
  checkNames(raw, `The ${label} at ${path}`);
  return exact;
}

// Changes whenever a file is saved. Returns null if there is no file.
export function revision(path) {
  let found;
  try {
    found = statSync(path, { bigint: true, throwIfNoEntry: false });
  } catch (err) {
    throw new IntakeError(`Could not check a file: ${err.message}`);
  }
  return found ? `${found.size}:${found.mtimeNs}` : null;
}

const CHANGED = 'another program changed it at the same moment';

// Writes a new file beside the destination, then puts it into place. A crash never
// leaves half a file, except for a first save on a drive without hard links, and
// a hard link to another file is never written through.
// Keeps the permissions, so a private file stays private. With "expected", the
// revision that the text is based on, a file saved since then is not replaced.
export function writeAtomic(path, text, expected) {
  const tmp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    const mode = statSync(path, { throwIfNoEntry: false })?.mode;
    // Renaming would replace even a file that someone marked as read-only.
    if (mode) accessSync(path, constants.W_OK);
    writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx', ...(mode && { mode: mode & 0o777 }) });
    // Again, because the system can leave out some permissions of a new file.
    // Some drives have none to set, and that must not stop the run.
    if (mode) try { chmodSync(tmp, mode & 0o777); } catch { /* best effort */ }
    if (expected === null) {
      // There was no file, so anything that has the name now is someone else's.
      if (!publishAll([{ from: tmp, to: path }])) throw new Error(CHANGED);
      removeQuietly(tmp);
      return;
    }
    if (expected !== undefined && revision(path) !== expected) throw new Error(CHANGED);
    renameSync(tmp, path);
  } catch (err) {
    removeQuietly(tmp);
    throw err;
  }
}

export function writeJson(path, value, expected) {
  writeAtomic(path, JSON.stringify(value, null, 2) + '\n', expected);
}

// Both calls fail if anything already has that name, including a broken link.
// Some file systems have no hard links, so an exclusive copy is the fallback.
function publishOne(from, to) {
  try {
    linkSync(from, to);
  } catch (err) {
    if (err.code === 'EEXIST') throw err;
    copyFileSync(from, to, constants.COPYFILE_EXCL);
  }
}

// Tells whether a path still has the same, unchanged file. Comparing the content
// with the temp file would not: with hard links, the two are one file.
function identity(path) {
  const { dev, ino, size, mtimeNs } = lstatSync(path, { bigint: true });
  return [dev, ino, size, mtimeNs].join(':');
}

// Publishes every file or none. Returns false if one of the names is taken, and
// otherwise a function that takes the files back. A file that was replaced or
// changed since then belongs to someone else, so that one stays.
export function publishAll(pairs) {
  const published = [];
  const undo = () => {
    for (const { path, id } of published) {
      try { if (identity(path) === id) unlinkSync(path); } catch { /* best effort: never hide the real cause */ }
    }
  };
  try {
    for (const { from, to } of pairs) {
      publishOne(from, to);
      // It is published now, so not being able to check it must not stop the run.
      let id;
      try { id = identity(to); } catch { /* then it cannot be taken back */ }
      published.push({ path: to, id });
    }
    return undo;
  } catch (err) {
    undo();
    if (err.code === 'EEXIST') return false;
    throw err;
  }
}

// Returns a function that releases the lock. A lock left behind by a crash is
// never taken over: two runs could both decide that it is stale.
export function acquireLock(path) {
  const owner = `media-intake, process ${process.pid}, started ${new Date().toISOString()}, ${randomUUID()}\n`;
  let created = false;
  try {
    const file = openSync(path, 'wx');
    created = true;
    try { writeFileSync(file, owner); } finally { closeSync(file); }
  } catch (err) {
    if (created) removeQuietly(path);
    if (err.code !== 'EEXIST') throw err;
    throw new IntakeError(
      `Another run is using this manifest, or an earlier one was cut off.\n` +
      `If no other media-intake is running, delete this file and try again:\n${path}`,
    );
  }
  return () => {
    try {
      if (readFileSync(path, 'utf8') === owner) unlinkSync(path);
    } catch { /* already gone, or the folder became read-only */ }
  };
}
