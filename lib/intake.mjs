import { accessSync, constants, lstatSync, mkdirSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { DISK_FULL, FileError, IntakeError } from './errors.mjs';
import { requireFfmpeg } from './ffmpeg.mjs';
import { acquireLock, publishAll, removeQuietly, revision, writeAtomic } from './files.mjs';
import { routeByResolution } from './gate.mjs';
import { hashFile, hasSeen, readLedger, recordSeen, writeLedger } from './hash.mjs';
import { createItem, readManifest, writeManifest } from './manifest.mjs';
import { decodeBmp, normalizeImage, readDimensions } from './normalize.mjs';
import { address, fileKey, IMAGE_EXT, pathKey, resolveOutputs, VIDEO_EXT } from './paths.mjs';
import { isReplaceable, renderReport } from './report.mjs';
import { extractPoster, transcodeVideo } from './video.mjs';

// The local date, as YYYY-MM-DD.
const today = () => new Date().toLocaleDateString('sv-SE');

// Files that the system adds by itself. On some drives macOS also adds a "._" file
// with extra details beside each file, so those are not photos either.
const isClutter = (name) => name.startsWith('.') || /^(thumbs\.db|desktop\.ini)$/i.test(name);

async function listMedia(from) {
  const media = [], ignored = [];
  try {
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const { name } = entry;
      const ext = extname(name).toLowerCase();
      const isMedia = IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext);
      if (isMedia && (entry.isFile() || entry.isSymbolicLink()) && !name.startsWith('._')) media.push({ name, ext });
      else if (!isClutter(name)) ignored.push(entry.isDirectory() ? `${name}/` : name);
    }
    return { media: media.sort((a, b) => (a.name < b.name ? -1 : 1)), ignored: ignored.sort() };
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

// Messages from sharp and ffmpeg say what is wrong, but not what to do about it.
// Those of this tool and of the system already make sense by themselves.
function advice(err, ext) {
  if (err instanceof FileError || err.syscall) return '';
  return `. If it opens normally, export it as ${VIDEO_EXT.has(ext) ? 'an MP4' : 'a JPEG'} with a name that no other file has and add that file`;
}

const posterOf = (target) => target.replace(/\.mp4$/, '-poster.jpg');

const publicUrl = (publicPath, target) => `${publicPath}/${encodeURIComponent(target)}`;

function save(label, write, undo = () => {}) {
  try {
    write();
  } catch (err) {
    undo();
    throw new IntakeError(`Could not save the ${label}, so the run stopped: ${err.message}`);
  }
}

// Otherwise every file would be rejected, as if something was wrong with it.
function checkFolders(config) {
  for (const key of ['imageDir', 'videoDir']) {
    try { accessSync(config[key], constants.W_OK); } catch (err) {
      throw new IntakeError(`Cannot write to "${key}": ${err.message}`);
    }
  }
}

function checkReport(path, options) {
  if (!isReplaceable(path, options)) {
    throw new IntakeError(`"reportPath" (${path}) is not a report from this tool, so it is not replaced`);
  }
}

export async function runIntake({ config: settings, from: intakeFolder, dryRun = false, now = today(), signal, onFile = () => {} }) {
  const from = resolve(intakeFolder);
  const { media, ignored } = await listMedia(from);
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
    return await processAll({ config, settings, from, media, ignored, dryRun, now, signal, onFile, temps });
  } finally {
    temps.forEach(removeQuietly);
    releaseLock();
  }
}

async function processAll({ config, settings, from, media, ignored, dryRun, now, signal, onFile, temps }) {
  const ledger = readLedger(config.ledgerPath);
  // Once this run has seen a manifest, a missing one is an error. A new one would
  // hold only the current photo and none of the descriptions people wrote.
  let manifestExists = revision(config.manifestPath) !== null;
  const existing = readManifest(config.manifestPath, { mustExist: manifestExists });
  // The ledger is a cache, not the source of truth: a manifest item already
  // records its own hash, so anything already published is recognized even
  // if the ledger write that should have recorded it never landed.
  const itemsByHash = new Map(existing.items.map((item) => [item.hash, item]));

  if (!dryRun) {
    for (const dir of [config.imageDir, config.videoDir, dirname(config.ledgerPath), dirname(config.reportPath)]) {
      mkdirSync(dir, { recursive: true });
    }
    checkFolders(config);
  }

  const accepted = [], rejected = [], skipped = [], missing = [], small = [], videos = [];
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
  // Looks up a file that was processed before. A record of it is not enough to say
  // that it is published: people also move, replace and delete things.
  function findEarlier(hash, ext) {
    const recorded = ledger.entries[hash]?.target;
    const target = typeof recorded === 'string' ? recorded : null;
    const item = itemsByHash.get(hash);
    const inFolder = (key, name) => (statSync(join(config[key], name), { throwIfNoEntry: false })?.isFile()
      ? { reason: `already published as \`${name}\`` }
      : { missing: true, reason: `published before, but \`${name}\` is not in the current "${key}"` });

    if (typeof item?.file === 'string') {
      // The manifest knows best, because a person may have renamed the photo.
      const base = address(`${config.publicImagePath}/`);
      const at = address(item.file);
      return at.startsWith(base)
        ? inFolder('imageDir', at.slice(base.length))
        : { reason: `already published as \`${item.file}\`` };
    }
    if (item || !target && VIDEO_EXT.has(ext)) return { reason: 'already published' };
    if (target?.endsWith('.mp4')) {
      const video = inFolder('videoDir', target);
      const poster = inFolder('videoDir', posterOf(target));
      return !video.missing && poster.missing ? poster : video;
    }
    return { missing: true, reason: `published before${target ? ` as \`${target}\`` : ''}, but no longer in the manifest` };
  }

  function publish({ dir, publicPath, stem, hash, files, manifest, reserved = new Set() }) {
    const urls = new Set(manifest.items.filter(({ file }) => typeof file === 'string').map(({ file }) => pathKey(address(file))));
    for (const name of candidateNames(stem, hash)) {
      const targets = files.map(({ suffix }) => `${name}${suffix}`);
      const paths = targets.map((target) => join(dir, target));
      // Before publishing: afterwards nothing may fail, or a published file would not be recorded.
      const keys = paths.map((path) => fileKey(path));
      const taken = targets.some((target, i) =>
        claimed.has(keys[i]) || reserved.has(pathKey(target)) || urls.has(pathKey(address(publicUrl(publicPath, target))))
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
    let hdr = false;
    // Two videos under one name in the ledger could not be told apart later.
    const reserved = new Set(Object.values(ledger.entries)
      .flatMap((entry) => (typeof entry?.target === 'string' ? [entry.target, posterOf(entry.target)] : [])).map(pathKey));
    if (!dryRun) {
      files[0].temp = tempFile(config.videoDir, '.mp4');
      files[1].temp = tempFile(config.videoDir, '.jpg');
      ({ hdr } = await transcodeVideo(srcPath, files[0].temp, { maxBytes: config.maxVideoMB * 1024 * 1024, signal }));
      await extractPoster(srcPath, files[1].temp, { signal });
      signal?.throwIfAborted();
    }

    if (hasChanged()) throw new FileError(CHANGED);
    const { targets: [target, poster], undo } = publish({
      dir: config.videoDir, publicPath: config.publicVideoPath, stem, hash, files, manifest: existing, reserved,
    });
    // The ledger is the only record of a video, so without it the video goes.
    record(hash, { source: name, target }, undo);
    accepted.push({ file: name, target, slot: 'video' });
    videos.push({
      file: name,
      destination: publicUrl(config.publicVideoPath, target),
      poster: publicUrl(config.publicVideoPath, poster),
      ...(hdr && { hdr }),
    });
  }

  async function processImage({ name, srcPath, stem, ext, hash, hasChanged }) {
    const input = ext === '.bmp' ? await decodeBmp(srcPath, { signal }) : srcPath;
    let dims = await readDimensions(input);
    const route = routeByResolution(dims, config.thresholds);
    if (route.rejected) throw new FileError(route.reason);

    const file = { suffix: '.jpg' };
    if (!dryRun) {
      file.temp = tempFile(config.imageDir, '.jpg');
      dims = await normalizeImage(input, file.temp);
      signal?.throwIfAborted();
    }

    if (hasChanged()) throw new FileError(CHANGED);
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
    accepted.push({ file: name, target, slot: route.slot, ...(dims.lenient && { lenient: true }) });
    if (route.small) small.push({ file: name, width: dims.width });
  }

  for (const [i, { name, ext }] of media.entries()) {
    signal?.throwIfAborted();
    onFile(name, i + 1, media.length);
    const srcPath = join(from, name);
    const before = sourceRevision(srcPath);
    const hasChanged = () => sourceRevision(srcPath) !== before;
    try {
      if (!statSync(srcPath).isFile()) throw new FileError('this is not a regular file');
      // Without a revision, a change during the run could not be noticed.
      if (before === null) throw new FileError(CHANGED);
      const hash = await hashFile(srcPath, { signal });
      if (hasChanged()) throw new FileError(CHANGED);
      if (seenThisRun.has(hash)) {
        skipped.push({ file: name, reason: 'duplicate of another file in this folder' });
        continue;
      }
      if (hasSeen(ledger, hash) || itemsByHash.has(hash)) {
        const { missing: isMissing, reason } = findEarlier(hash, ext);
        if (isMissing) missing.push({ file: name, reason, hash });
        else skipped.push({ file: name, reason });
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
      if (hasChanged()) {
        rejected.push({ file: name, reason: CHANGED });
        continue;
      }
      if (!dryRun && !(err instanceof FileError)) {
        if (DISK_FULL.test(err.message)) throw new IntakeError(`The disk is full, so the run stopped at ${name}. Free some space and run again`);
        checkFolders(config);
      }
      rejected.push({ file: name, reason: shortReason(err, [from, config.imageDir, config.videoDir]) + advice(err, ext) });
    } finally {
      temps.forEach(removeQuietly);
      temps.clear();
    }
  }

  const pending = existing.items.filter((item) => item.alt === config.placeholderAlt).length;
  const result = { accepted, rejected, skipped, missing, ignored, pending, small, videos, dryRun };
  if (!dryRun) {
    save('report (all files are done and recorded)', () => {
      const before = revision(config.reportPath);
      checkReport(config.reportPath, { mustExist: before !== null });
      writeAtomic(config.reportPath, renderReport(result, settings), before);
    });
  }
  return result;
}
