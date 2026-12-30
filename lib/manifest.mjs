import { readVersionedJson, writeJsonAtomic } from './json-file.mjs';

export const MANIFEST_VERSION = 1;

export function emptyManifest() {
  return { version: MANIFEST_VERSION, items: [] };
}

// The category and every custom field start as null. This tool has not looked at
// the photo, so it must never guess what is in it; a person fills these in.
export function createItem({ file, slot, alt, width, height, hash, addedAt, small, customFields = [] }) {
  return {
    file, slot, category: null, alt, width, height, hash, addedAt, small,
    fields: Object.fromEntries(customFields.map((name) => [name, null])),
  };
}

export async function readManifest(path) {
  return await readVersionedJson(path, { label: 'Manifest', version: MANIFEST_VERSION, key: 'items' })
    ?? emptyManifest();
}

export async function writeManifest(path, manifest) {
  await writeJsonAtomic(path, manifest);
}
