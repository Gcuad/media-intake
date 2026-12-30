import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { IntakeError } from './errors.mjs';

const DIRS = ['imageDir', 'videoDir'];
const FILES = ['manifestPath', 'ledgerPath', 'reportPath', 'lockPath'];

// macOS and Windows treat names that differ only in case, and on macOS in how
// accents are encoded, as the same file. Assume that everywhere.
export const pathKey = (path) => path.normalize('NFC').toLowerCase();

const isWithin = (dir, path) => {
  const rel = relative(dir, path);
  return !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
};

// Resolves links in the part of the path that already exists.
async function canonical(path, key) {
  try {
    return await realpath(path);
  } catch (err) {
    if (err.code === 'ELOOP') throw new IntakeError(`"${key}" goes through a link that points to itself: ${path}`);
    if (err.code !== 'ENOENT' || dirname(path) === path) throw err;
  }
  if (await lstat(path).catch(() => null)) {
    throw new IntakeError(`"${key}" goes through a broken link: ${path}`);
  }
  return join(await canonical(dirname(path), key), basename(path));
}

// Checks every place the tool writes to, before anything is written, and returns
// the config with links resolved.
export async function resolveOutputs(from, settings) {
  const root = await realpath(from);
  const config = { ...settings };

  for (const key of [...DIRS, ...FILES.slice(0, 3)]) {
    config[key] = await canonical(settings[key], key);
    if (isWithin(root, config[key])) {
      throw new IntakeError(`"${key}" (${settings[key]}) is inside the intake folder; originals must stay untouched`);
    }
    const found = await stat(config[key]).catch(() => null);
    if (found && found.isDirectory() !== DIRS.includes(key)) {
      throw new IntakeError(`"${key}" (${settings[key]}) is a ${found.isDirectory() ? 'folder' : 'file'}, not a ${found.isDirectory() ? 'file' : 'folder'}`);
    }
  }
  config.lockPath = `${config.manifestPath}.lock`;

  if (new Set(FILES.map((key) => pathKey(config[key]))).size < FILES.length) {
    throw new IntakeError('"manifestPath", "ledgerPath" and "reportPath" must not lead to the same file');
  }
  for (const key of FILES) {
    const clash = [...DIRS.map((dir) => config[dir]), ...FILES.map((file) => dirname(config[file]))]
      .find((dir) => isWithin(pathKey(config[key]), pathKey(dir)));
    if (clash) throw new IntakeError(`"${key}" (${config[key]}) is also needed as a folder`);
  }
  return config;
}
