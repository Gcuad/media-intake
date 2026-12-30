import { statSync } from 'node:fs';
import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { IntakeError } from './errors.mjs';

export const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.heic']);
export const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm']);

const DIRS = ['imageDir', 'videoDir'];
const FILES = ['manifestPath', 'ledgerPath', 'reportPath', 'lockPath'];

// macOS and Windows treat names that differ only in case, and on macOS in how
// accents are encoded, as the same file. Assume that everywhere. Going through
// upper case also matches letters such as "ß" and "SS".
export const pathKey = (path) =>
  path.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC');

// One folder can have several paths without any link: macOS has a second path
// for every folder, and Linux has bind mounts. Only this number tells for sure.
// Returns null if there is nothing at the path, or if the drive has no such
// numbers, as on some network drives. Then only the paths can be compared.
function identity(path) {
  const found = statSync(path, { bigint: true, throwIfNoEntry: false });
  return found?.ino ? `${found.dev}:${found.ino}` : null;
}

// Equal for two paths that lead, or would lead, to the same file: the identity
// of the closest folder that exists, and the names below it. With "exact",
// names that are merely similar count as different.
export function fileKey(path, { exact = false } = {}) {
  const nameKey = exact ? (name) => name : pathKey;
  let dir = dirname(path);
  while (!identity(dir) && dirname(dir) !== dir) dir = dirname(dir);
  // The first part keeps every key relative, so that isWithin can compare them.
  return join('key', identity(dir) ?? nameKey(dir), nameKey(relative(dir, path)));
}

export const isWithin = (dir, path) => {
  const rel = relative(dir, path);
  return !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
};

function isInsideFolder(folder, path) {
  const id = identity(folder);
  for (let at = path; ; at = dirname(at)) {
    if (id && identity(at) === id) return true;
    if (dirname(at) === at) return isWithin(folder, path);
  }
}

// Stands for the site itself in an address such as "/images".
export const SITE = 'https://this-site.invalid';

// Equal for two addresses that a browser treats as one, such as "/a b" and "/./a%20b".
export function address(url) {
  if (!URL.canParse(url, SITE)) return url;
  const { origin, pathname } = new URL(url, SITE);
  try { return origin + decodeURIComponent(pathname); } catch { return origin + pathname; }
}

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
    if (isInsideFolder(root, config[key])) {
      throw new IntakeError(`"${key}" (${settings[key]}) is inside the intake folder; originals must stay untouched`);
    }
    const found = await stat(config[key]).catch(() => null);
    const isDir = DIRS.includes(key);
    if (found && !(isDir ? found.isDirectory() : found.isFile())) {
      throw new IntakeError(`"${key}" (${settings[key]}) is not a ${isDir ? 'folder' : 'regular file'}`);
    }
    // Unlike photos and videos, these three files are replaced on every run.
    const ext = extname(config[key]).toLowerCase();
    if (!isDir && (IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext))) {
      throw new IntakeError(`"${key}" (${settings[key]}) leads to a photo or video, which it would replace`);
    }
  }
  config.lockPath = `${config.manifestPath}.lock`;
  if ((await stat(config.lockPath).catch(() => null))?.isDirectory()) {
    throw new IntakeError(`${config.lockPath} is a folder, but a run needs to create a file with that name`);
  }

  const keys = FILES.map((key) => fileKey(config[key]));
  if (new Set(keys).size < FILES.length) {
    throw new IntakeError('"manifestPath", "ledgerPath" and "reportPath" must not lead to the same file');
  }
  const folders = [...DIRS.map((dir) => config[dir]), ...FILES.map((file) => dirname(config[file]))].map(fileKey);
  FILES.forEach((key, i) => {
    if (folders.some((dir) => isWithin(keys[i], dir))) {
      throw new IntakeError(`"${key}" (${config[key]}) is also needed as a folder`);
    }
  });
  // Compares a name inside each folder, because the folder itself can have two
  // names. Similar names are not enough here: they can still be two folders.
  const [images, videos] = DIRS.map((dir) => fileKey(join(config[dir], 'x'), { exact: true }));
  if (images !== videos && address(`${config.publicImagePath}/`) === address(`${config.publicVideoPath}/`)) {
    throw new IntakeError(
      '"publicImagePath" and "publicVideoPath" are the same, but "imageDir" and "videoDir" are not. ' +
      'A photo and a video poster could then get the same address',
    );
  }
  return config;
}
