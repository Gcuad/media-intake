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
  return nameFrom(reportPath, manifestPath, path);
}

function nameFrom(reportPath, target, path = nodePath) {
  const rel = path.relative(path.dirname(reportPath), target);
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

export function renderReport({ accepted, rejected, skipped, missing, ignored, pending, small, videos, dryRun }, config) {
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
    `- Skipped: ${skipped.length}`,
    ...(missing.length > 0 ? [`- Missing: ${missing.length}`] : []),
    ...(ignored.length > 0 ? [`- Ignored: ${ignored.length}`] : []), '',

    ...section('Photos that need a person',
      `Open each photo, then fill in its entry in \`${manifest}\`: ${toFill.join('; ')}. ` +
      'This tool never guesses what is in a picture.',
      photos.map((p) => `- \`${p.file}\` -> \`${p.target}\` (${p.slot})` +
        (p.lenient ? '. This file is unusual, so also check the whole picture for damage' : ''))),

    ...(pending > 0 ? [
      `${pending === 1 ? '1 photo from an earlier run' : `${pending} photos from earlier runs`} in \`${manifest}\` ` +
      `still ${pending === 1 ? 'has' : 'have'} the placeholder \`${config.placeholderAlt}\` as \`alt\`.`, '',
    ] : []),

    ...section('Videos to place by hand',
      'These are not in the manifest, which lists photos only.',
      videos.map((v) => `- \`${v.file}\` -> \`${v.destination}\` (poster: \`${v.poster}\`)` +
        (v.hdr ? '. This is an HDR video, so check the poster: its colours can look grey' : ''))),

    ...(missing.length > 0 ? section('Processed before, but missing now',
      'These were not published again, because someone may have removed them on purpose. If you changed a folder setting, ' +
      'they can still be in the old folder. To publish one again, keep the original and follow these steps. ' +
      'Search for the code, not for the name, because another file can have the same name.\n\n' +
      `1. If the code is in \`${manifest}\`, save a copy of that entry, because it holds the text that you wrote. Then delete the entry.\n` +
      `2. Delete the entry with the code in \`${nameFrom(config.reportPath, config.ledgerPath)}\`, if there is one.\n` +
      '3. Move aside what is left of its published files, such as a video without its poster, unless another photo or video uses them now.\n' +
      '4. Run the same command again. Then put your text back in the new entry, and any poster that you made by hand. ' +
      'If the file is rejected instead, put back the files that you moved aside and the entry that you saved.',
      missing.map((m) => `- \`${m.file}\` (code \`${m.hash.replace('sha256:', '').slice(0, 12)}\`): ${m.reason}`)) : []),

    ...section('Rejected', '', rejected.map((r) => `- \`${r.file}\`: ${r.reason}`)),

    ...section('Accepted, but small',
      `Narrower than ${config.thresholds.smallWidth}px, so these may look soft if stretched.`,
      small.map((s) => `- \`${s.file}\`: ${s.width}px wide`)),

    ...section('Skipped', '', skipped.map((s) => `- \`${s.file}\`: ${s.reason}`)),

    ...(ignored.length > 0 ? section('Ignored',
      'This tool does not look inside subfolders or at other types of file. For a subfolder, run again with `--from` set to it. ' +
      'For another type of photo or video, export a copy as JPEG or MP4 with a new name and add that.',
      ignored.map((name) => `- \`${name}\``)) : []),
  ].join('\n');
}
