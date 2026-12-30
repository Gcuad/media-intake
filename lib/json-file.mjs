import { readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { IntakeError } from './errors.mjs';

// Reads a JSON file of the form { version, [key]: ... }. Returns null if absent.
export async function readVersionedJson(path, { label, version, key }) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new IntakeError(`${label} at ${path} is not valid JSON: ${err.message}`);
  }
  if (parsed?.version !== version) {
    throw new IntakeError(`${label} at ${path} is version ${parsed?.version}, expected ${version}`);
  }
  if (typeof parsed[key] !== 'object' || parsed[key] === null) {
    throw new IntakeError(`${label} at ${path} has no "${key}"`);
  }
  return parsed;
}

// Writes beside the destination, then renames, so a crash never leaves half a file.
export async function writeJsonAtomic(path, value) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  await rename(tmp, path);
}
