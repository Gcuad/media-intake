import { readVersionedJson, writeJson } from './files.mjs';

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

const isItems = (v) =>
  Array.isArray(v) && v.every((item) => typeof item === 'object' && item !== null && !Array.isArray(item));

export function readManifest(path, { mustExist } = {}) {
  return readVersionedJson(path, { label: 'manifest', version: MANIFEST_VERSION, key: 'items', isValid: isItems, mustExist })
    ?? emptyManifest();
}

export function writeManifest(path, manifest, expected) {
  writeJson(path, manifest, expected);
}
