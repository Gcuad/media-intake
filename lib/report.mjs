import { closeSync, openSync, readSync } from 'node:fs';
import nodePath from 'node:path';

const TITLE = '# Media intake report';

function section(title, intro, entries) {
  if (entries.length === 0) return [`## ${title}`, '', 'None.', ''];
  return [`## ${title}`, '', ...(intro ? [intro, ''] : []), ...entries, ''];
}

// Relative, so a report beside the manifest does not reveal local folder names.
// If they are far apart, the path still names the folders between them.
// Between two Windows drives there is no relative path, so use the name alone.
export function manifestName({ reportPath, manifestPath }, path = nodePath) {
  const rel = path.relative(path.dirname(reportPath), manifestPath);
  return path.isAbsolute(rel) ? path.basename(rel) : rel.replaceAll(path.sep, '/');
}

// The report is replaced on every run. Returns false if the path leads to a file
// that is not a report, such as a photo or someone's notes. With "mustExist", a
// file that is missing is an error.
export function isReplaceable(path, { mustExist = false } = {}) {
  let file;
  try {
    file = openSync(path);
  } catch (err) {
    if (err.code === 'ENOENT' && !mustExist) return true;
    throw err;
  }
  try {
    const start = Buffer.alloc(64);
    const text = new TextDecoder().decode(start.subarray(0, readSync(file, start)));
    return text === '' || text.split(/\r?\n/)[0] === TITLE;
  } finally {
    closeSync(file);
  }
}

export function renderReport({ accepted, rejected, skipped, small, videos, dryRun }, config) {
  const manifest = manifestName(config);
  const photos = accepted.filter((a) => a.slot !== 'video');

  const toFill = ['`alt`'];
  if (config.categories.length > 0) toFill.push(`\`category\` (one of: ${config.categories.join(', ')})`);
  if (config.customFields.length > 0) toFill.push('any `fields` you can confirm');

  return [
    TITLE, '',
    ...(dryRun ? ['**Dry run: nothing was written.**', ''] : []),
    `- Accepted: ${accepted.length}`,
    `- Rejected: ${rejected.length}`,
    `- Skipped: ${skipped.length}`, '',

    ...section('Photos that need a person',
      `Open each photo, then fill in its entry in \`${manifest}\`: ${toFill.join('; ')}. ` +
      'This tool never guesses what is in a picture.',
      photos.map((p) => `- \`${p.file}\` -> \`${p.target}\` (${p.slot})`)),

    ...section('Videos to place by hand',
      'These are not in the manifest, which lists photos only.',
      videos.map((v) => `- \`${v.file}\` -> \`${v.destination}\` (poster: \`${v.poster}\`)`)),

    ...section('Rejected', '', rejected.map((r) => `- \`${r.file}\`: ${r.reason}`)),

    ...section('Accepted, but small',
      `Narrower than ${config.thresholds.smallWidth}px, so these may look soft if stretched.`,
      small.map((s) => `- \`${s.file}\`: ${s.width}px wide`)),

    ...section('Skipped', '', skipped.map((s) => `- \`${s.file}\`: ${s.reason}`)),
  ].join('\n');
}
