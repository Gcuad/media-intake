import { lstat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { IntakeError } from './errors.mjs';
import { pathKey, SITE } from './paths.mjs';

export const CONFIG_FILE = 'media-intake.config.mjs';

const DEFAULTS = {
  imageDir: 'public/images',
  publicImagePath: '/images',
  videoDir: 'public/videos',
  publicVideoPath: '/videos',
  manifestPath: 'media-manifest.json',
  ledgerPath: '.media-intake-ledger.json',
  reportPath: 'media-intake-report.md',
  categories: [],
  customFields: [],
  thresholds: { minWidth: 900, smallWidth: 1400, heroWidth: 2000 },
  placeholderAlt: 'Image pending description',
  maxVideoMB: 25,
};

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const withoutEndSlashes = (v) => v.replace(/\/+$/, '');
const canDecode = (v) => { try { return decodeURIComponent(v) !== ''; } catch { return false; } };
const isPublicPath = (v) =>
  isText(v) && v === v.trim() && !/[?#\\\p{Cc}]/u.test(v) && !/^\/\/(\/|$)/.test(v) && /^(\/|https?:\/\/[^/])/.test(v)
  && URL.canParse(`${withoutEndSlashes(v)}/`, SITE) && canDecode(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';

function check(ok, message) {
  if (!ok) throw new IntakeError(`Invalid config: ${message}`);
}

function checkKeys(value, allowed, prefix = '') {
  for (const key of Object.keys(value)) {
    check(Object.hasOwn(allowed, key),
      `unknown setting "${prefix}${key}"; expected one of: ${Object.keys(allowed).join(', ')}`);
  }
}

export function resolveConfig(raw, baseDir) {
  check(isObject(raw), 'the file must export an object');
  checkKeys(raw, DEFAULTS);
  check(raw.thresholds === undefined || isObject(raw.thresholds), '"thresholds" must be an object');
  checkKeys(raw.thresholds ?? {}, DEFAULTS.thresholds, 'thresholds.');

  const config = { ...DEFAULTS, ...raw, thresholds: { ...DEFAULTS.thresholds, ...raw.thresholds } };

  for (const key of ['imageDir', 'videoDir', 'manifestPath', 'ledgerPath', 'reportPath']) {
    check(isText(config[key]) && !config[key].includes('\0'), `"${key}" must be a non-empty path`);
    config[key] = resolve(baseDir, config[key]);
  }
  const files = [config.manifestPath, config.ledgerPath, config.reportPath];
  check(new Set(files.map(pathKey)).size === files.length,
    '"manifestPath", "ledgerPath" and "reportPath" must not point to the same file');

  for (const key of ['publicImagePath', 'publicVideoPath']) {
    check(isPublicPath(config[key]),
      `"${key}" must start with "/" or be a full "https://" address, without extra slashes at the start, "?", "#", "\\", line breaks or spaces around it. Write a percent sign as "%25"`);
    config[key] = withoutEndSlashes(config[key]);
  }

  for (const key of ['categories', 'customFields']) {
    check(Array.isArray(config[key]) && [...config[key]].every(isText) && new Set(config[key]).size === config[key].length,
      `"${key}" must be a list of different, non-empty names`);
  }

  check(isText(config.placeholderAlt), '"placeholderAlt" must be non-empty text');
  check(Number.isFinite(config.maxVideoMB) && config.maxVideoMB > 0, '"maxVideoMB" must be a number above 0');

  const { minWidth, smallWidth, heroWidth } = config.thresholds;
  for (const [key, value] of Object.entries(config.thresholds)) {
    check(Number.isInteger(value) && value > 0, `"thresholds.${key}" must be a whole number above 0`);
  }
  check(minWidth <= smallWidth, '"thresholds.minWidth" must not be larger than "thresholds.smallWidth"');
  check(minWidth <= heroWidth, '"thresholds.minWidth" must not be larger than "thresholds.heroWidth"');

  return config;
}

// Relative paths inside a config file are relative to that file, so the command
// gives the same result whichever folder it is run from.
export async function loadConfig({ configPath, cwd = process.cwd() } = {}) {
  const path = resolve(cwd, configPath ?? CONFIG_FILE);
  // Not "access": a link that leads nowhere must not mean the default settings.
  const found = await lstat(path).then(() => true, () => false);
  if (!found) {
    if (configPath) throw new IntakeError(`Config file not found: ${path}`);
    return { config: resolveConfig({}, cwd), configPath: null };
  }

  let module;
  try {
    module = await import(pathToFileURL(path).href);
  } catch (err) {
    throw new IntakeError(`Could not load config file ${path}: ${err?.message ?? err}`, { cause: err });
  }
  if (!('default' in module)) {
    throw new IntakeError(`Config file ${path} has no default export; start it with "export default {"`);
  }
  return { config: resolveConfig(module.default, dirname(path)), configPath: path };
}
