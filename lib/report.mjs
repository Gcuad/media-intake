import { dirname, relative } from 'node:path';

function section(title, intro, entries) {
  if (entries.length === 0) return [`## ${title}`, '', 'None.', ''];
  return [`## ${title}`, '', ...(intro ? [intro, ''] : []), ...entries, ''];
}

export function renderReport({ accepted, rejected, skipped, small, videos, dryRun }, config) {
  // Relative, so a report that gets committed does not reveal local folder names.
  const manifest = relative(dirname(config.reportPath), config.manifestPath).replaceAll('\\', '/');
  const photos = accepted.filter((a) => a.slot !== 'video');

  const toFill = ['`alt`'];
  if (config.categories.length > 0) toFill.push(`\`category\` (one of: ${config.categories.join(', ')})`);
  if (config.customFields.length > 0) toFill.push('any `fields` you can confirm');

  return [
    '# Media intake report', '',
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
