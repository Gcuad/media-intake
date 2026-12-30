import { lstatSync, mkdirSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { IntakeError } from './errors.mjs';
import { requireFfmpeg } from './ffmpeg.mjs';
import { acquireLock, publishAll, removeQuietly, revision, writeAtomic } from './files.mjs';
import { routeByResolution } from './gate.mjs';
import { hashFile, hasSeen, readLedger, recordSeen, writeLedger } from './hash.mjs';
import { createItem, readManifest, writeManifest } from './manifest.mjs';
import { decodeBmp, normalizeImage, readDimensions } from './normalize.mjs';
import { address, fileKey, IMAGE_EXT, pathKey, resolveOutputs, VIDEO_EXT } from './paths.mjs';
import { isReplaceable, renderReport } from './report.mjs';
import { extractPoster, transcodeVideo } from './video.mjs';

const today = () => new Date().toISOString().slice(0, 10);

async function listMedia(from) {
  try {
    return (await readdir(from, { withFileTypes: true }))
      // On some drives macOS adds a "._" file with extra details beside each file.
      .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && !entry.name.startsWith('._'))
      .map(({ name }) => ({ name, ext: extname(name).toLowerCase() }))
      .filter(({ ext }) => IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch (err) {
    if (err.code === 'ENOENT') throw new IntakeError(`Intake folder not found: ${from}`);
    if (err.code === 'ENOTDIR') throw new IntakeError(`Not a folder: ${from}`);
    throw err;
  }
}

// Cameras reuse names like IMG_0001.jpg, so a taken name gets part of the
// content hash added, and then a number.
function* candidateNames(stem, hash) {
  const hashed = `${stem}-${hash.slice('sha256:'.length, 'sha256:'.length + 8)}`;
  yield stem;
  yield hashed;
  for (let n = 2; ; n++) yield `${hashed}-${n}`;
}

const CHANGED = 'this file changed or went missing while it was being read; run again once it has finished copying';

// Returns null for an original that is missing or out of reach. Unlike the
// manifest, one such file must not stop the run.
function sourceRevision(path) {
  try { return revision(path); } catch { return null; }
}

// The report may be shared, so full local paths stay out of it.
function shortReason(err, dirs) {
  let reason = err.message;
  for (const path of [err.path, err.dest]) if (path) reason = reason.replaceAll(path, () => basename(path));
  for (const dir of dirs) reason = reason.replaceAll(join(dir, sep), '');
  return reason.split(/\r?\n/)[0];
}

const publicUrl = (publicPath, target) => `${publicPath}/${encodeURIComponent(target)}`;

function save(label, write, undo = () => {}) {
  try {
    write();
  } catch (err) {
    undo();
    throw new IntakeError(`Could not save the ${label}, so the run stopped: ${err.message}`);
  }
}

function checkReport(path, options) {
  if (!isReplaceable(path, options)) {
    throw new IntakeError(`"reportPath" (${path}) is not a report from this tool, so it is not replaced`);
  }
}

export async function runIntake({ config: settings, from: intakeFolder, dryRun = false, now = today(), signal }) {
  const from = resolve(intakeFolder);
  const media = await listMedia(from);
  const config = await resolveOutputs(from, settings);
  checkReport(config.reportPath);
  if (media.some(({ ext }) => VIDEO_EXT.has(ext) || ext === '.bmp')) await requireFfmpeg({ signal });

  const temps = new Set();
  let releaseLock = () => {};
  try {
    if (!dryRun) {
      signal?.throwIfAborted();
      mkdirSync(dirname(config.manifestPath), { recursive: true });
      releaseLock = acquireLock(config.lockPath);
    }
    return await processAll({ config, settings, from, media, dryRun, now, signal, temps });
  } finally {
    temps.forEach(removeQuietly);
    releaseLock();
  }
}

async function processAll({ config, settings, from, media, dryRun, now, signal, temps }) {
  const ledger = readLedger(config.ledgerPath);
  // Once this run has seen a manifest, a missing one is an error. A new one would
  // hold only the current photo and none of the descriptions people wrote.
  let manifestExists = revision(config.manifestPath) !== null;
  const existing = readManifest(config.manifestPath, { mustExist: manifestExists });
  // The ledger is a cache, not the source of truth: a manifest item already
  // records its own hash, so anything already published is recognized even
  // if the ledger write that should have recorded it never landed.
  const manifestHashes = new Set(existing.items.map((item) => item.hash));

  if (!dryRun) {
    for (const dir of [config.imageDir, config.videoDir, dirname(config.ledgerPath), dirname(config.reportPath)]) {
      mkdirSync(dir, { recursive: true });
    }
  }

  const accepted = [], rejected = [], skipped = [], small = [], videos = [];
  const seenThisRun = new Set();
  const claimed = new Set();

  // Work happens in a temp file next to the destination. Only a finished file
  // ever gets a public name, and cleaning up can only ever touch temp files.
  const tempFile = (dir, ext) => {
    const path = join(dir, `.media-intake-${randomUUID()}.tmp${ext}`);
    temps.add(path);
    return path;
  };

  // Gives the files (one photo, or a video and its poster) the first free name.
  // The checks predict the result for a dry run and avoid needless attempts;
  // publishAll itself is what guarantees that nothing is replaced.
  function publish({ dir, publicPath, stem, hash, files, manifest }) {
    const urls = new Set(manifest.items.filter(({ file }) => typeof file === 'string').map(({ file }) => pathKey(address(file))));
    for (const name of candidateNames(stem, hash)) {
      const targets = files.map(({ suffix }) => `${name}${suffix}`);
      const paths = targets.map((target) => join(dir, target));
      // Before publishing: afterwards nothing may fail, or a published file would not be recorded.
      const keys = paths.map((path) => fileKey(path));
      const taken = targets.some((target, i) =>
        claimed.has(keys[i]) || urls.has(pathKey(address(publicUrl(publicPath, target))))
        || lstatSync(paths[i], { throwIfNoEntry: false }));
      if (taken) continue;
      const pairs = files.map(({ temp }, i) => ({ from: temp, to: paths[i] }));
      const undo = dryRun ? () => {} : publishAll(pairs);
      if (!undo) continue;
      for (const key of keys) claimed.add(key);
      return { targets, undo };
    }
  }

  function record(hash, entry, undo) {
    if (dryRun) return;
    save('ledger', () => {
      // Read again, so that a file that arrived during the run is not replaced unseen.
      const before = revision(config.ledgerPath);
      Object.assign(ledger.entries, readLedger(config.ledgerPath, { mustExist: before !== null }).entries);
      recordSeen(ledger, hash, { ...entry, addedAt: now });
      writeLedger(config.ledgerPath, ledger, before);
    }, undo);
  }

  async function processVideo({ name, srcPath, stem, hash, hasChanged }) {
    const files = [{ suffix: '.mp4' }, { suffix: '-poster.jpg' }];
    if (!dryRun) {
      files[0].temp = tempFile(config.videoDir, '.mp4');
      files[1].temp = tempFile(config.videoDir, '.jpg');
      await transcodeVideo(srcPath, files[0].temp, { maxBytes: config.maxVideoMB * 1024 * 1024, signal });
      await extractPoster(srcPath, files[1].temp, { signal });
      signal?.throwIfAborted();
    }

    if (hasChanged()) throw new Error(CHANGED);
    const { targets: [target, poster], undo } = publish({
      dir: config.videoDir, publicPath: config.publicVideoPath, stem, hash, files, manifest: existing,
    });
    // The ledger is the only record of a video, so without it the video goes.
    record(hash, { source: name, target }, undo);
    accepted.push({ file: name, target, slot: 'video' });
    videos.push({
      file: name,
      destination: publicUrl(config.publicVideoPath, target),
      poster: publicUrl(config.publicVideoPath, poster),
    });
  }

  async function processImage({ name, srcPath, stem, ext, hash, hasChanged }) {
    const input = ext === '.bmp' ? await decodeBmp(srcPath, { signal }) : srcPath;
    let dims = await readDimensions(input);
    const route = routeByResolution(dims, config.thresholds);
    if (route.rejected) throw new Error(route.reason);

    const file = { suffix: '.jpg' };
    if (!dryRun) {
      file.temp = tempFile(config.imageDir, '.jpg');
      dims = await normalizeImage(input, file.temp);
      signal?.throwIfAborted();
    }

    if (hasChanged()) throw new Error(CHANGED);
    // Read again now, so edits made while files were converting are kept.
    const before = revision(config.manifestPath);
    const manifest = readManifest(config.manifestPath, { mustExist: manifestExists || before !== null });
    const { targets: [target], undo } = publish({
      dir: config.imageDir, publicPath: config.publicImagePath, stem, hash, files: [file], manifest,
    });
    if (!dryRun) {
      manifest.items.push(createItem({
        file: publicUrl(config.publicImagePath, target), slot: route.slot, alt: config.placeholderAlt,
        width: dims.width, height: dims.height, hash, addedAt: now, small: route.small,
        customFields: config.customFields,
      }));
      save('manifest', () => writeManifest(config.manifestPath, manifest, before), undo);
      manifestExists = true;
    }
    // No undo from here on: the manifest already points to this photo, and its
    // hash there is enough to recognize the photo next time.
    record(hash, { source: name, target });
    accepted.push({ file: name, target, slot: route.slot });
    if (route.small) small.push({ file: name, width: dims.width });
  }

  for (const { name, ext } of media) {
    signal?.throwIfAborted();
    const srcPath = join(from, name);
    const before = sourceRevision(srcPath);
    const hasChanged = () => sourceRevision(srcPath) !== before;
    try {
      if (!statSync(srcPath).isFile()) throw new Error('this is not a regular file');
      // Without a revision, a change during the run could not be noticed.
      if (before === null) throw new Error(CHANGED);
      const hash = await hashFile(srcPath, { signal });
      if (seenThisRun.has(hash)) {
        skipped.push({ file: name, reason: 'duplicate of another file in this folder' });
        continue;
      }
      if (hasSeen(ledger, hash) || manifestHashes.has(hash)) {
        // Videos are not in the manifest, so this is where to find an earlier one.
        const target = ledger.entries[hash]?.target;
        skipped.push({ file: name, reason: typeof target === 'string' ? `already published as \`${target}\`` : 'already published' });
        continue;
      }

      // One form for accented letters: git on a Mac changes the other one, and
      // then the URL in the manifest would no longer match the file name.
      const stem = basename(name, extname(name)).normalize('NFC');
      const source = { name, srcPath, stem, ext, hash, hasChanged };
      if (VIDEO_EXT.has(ext)) await processVideo(source);
      else await processImage(source);
      // Only now: if this file had failed, an identical one could still be fine.
      seenThisRun.add(hash);
    } catch (err) {
      signal?.throwIfAborted();
      if (err instanceof IntakeError) throw err;
      // A half-copied file often looks damaged, so check for that first.
      const reason = hasChanged() ? CHANGED : shortReason(err, [from, config.imageDir, config.videoDir]);
      rejected.push({ file: name, reason });
    } finally {
      temps.forEach(removeQuietly);
      temps.clear();
    }
  }

  const result = { accepted, rejected, skipped, small, videos, dryRun };
  if (!dryRun) {
    save('report (all files are done and recorded)', () => {
      const before = revision(config.reportPath);
      checkReport(config.reportPath, { mustExist: before !== null });
      writeAtomic(config.reportPath, renderReport(result, settings), before);
    });
  }
  return result;
}
