import { access, mkdir, readdir, realpath, writeFile, unlink } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { IntakeError } from './errors.mjs';
import { requireFfmpeg } from './ffmpeg.mjs';
import { routeByResolution } from './gate.mjs';
import { hashFile, hasSeen, readLedger, recordSeen, writeLedger } from './hash.mjs';
import { createItem, readManifest, writeManifest } from './manifest.mjs';
import { decodeBmp, normalizeImage, readDimensions } from './normalize.mjs';
import { renderReport } from './report.mjs';
import { extractPoster, transcodeVideo } from './video.mjs';

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.heic']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm']);

const today = () => new Date().toISOString().slice(0, 10);

async function listMedia(from) {
  try {
    return (await readdir(from)).sort()
      .map((name) => ({ name, ext: extname(name).toLowerCase() }))
      .filter(({ ext }) => IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext));
  } catch (err) {
    if (err.code === 'ENOENT') throw new IntakeError(`Intake folder not found: ${from}`);
    if (err.code === 'ENOTDIR') throw new IntakeError(`Not a folder: ${from}`);
    throw err;
  }
}

// Resolves symlinks in the part of the path that already exists.
async function realTarget(path) {
  try {
    return await realpath(path);
  } catch (err) {
    if (err.code !== 'ENOENT' || dirname(path) === path) throw err;
    return join(await realTarget(dirname(path)), basename(path));
  }
}

// Writing into the intake folder could overwrite an original, so refuse up front.
async function assertOutputsOutside(from, config) {
  const root = await realpath(from);
  for (const key of ['imageDir', 'videoDir', 'manifestPath', 'ledgerPath', 'reportPath']) {
    const rel = relative(root, await realTarget(config[key]));
    const outside = rel === '..' || /^\.\.[\\/]/.test(rel) || isAbsolute(rel);
    if (!outside) {
      throw new IntakeError(`"${key}" (${config[key]}) is inside the intake folder; originals must stay untouched`);
    }
  }
}

// Cameras reuse names like IMG_0001.jpg. If any output name is already taken, by
// this run or by a file on disk, part of the content hash is added to the name.
function createNamer() {
  const claimed = new Set();
  const isFree = async (path) =>
    !claimed.has(path.toLowerCase()) && !await access(path).then(() => true, () => false);

  return async function claim(dir, stem, hash, suffixes) {
    const pathsFor = (s) => suffixes.map((suffix) => join(dir, `${s}${suffix}`));
    const free = await Promise.all(pathsFor(stem).map(isFree));
    const chosen = free.every(Boolean) ? stem : `${stem}-${hash.slice('sha256:'.length, 'sha256:'.length + 8)}`;
    for (const path of pathsFor(chosen)) claimed.add(path.toLowerCase());
    return suffixes.map((suffix) => `${chosen}${suffix}`);
  };
}

export async function runIntake({ config, from: intakeFolder, dryRun = false, now = today() }) {
  const from = resolve(intakeFolder);
  const media = await listMedia(from);
  await assertOutputsOutside(from, config);
  if (media.some(({ ext }) => VIDEO_EXT.has(ext) || ext === '.bmp')) await requireFfmpeg();

  const ledger = await readLedger(config.ledgerPath);
  const manifest = await readManifest(config.manifestPath);
  // The ledger is a cache, not the source of truth: a manifest item already
  // records its own hash, so anything already published is recognized even
  // if the ledger write that should have recorded it never landed.
  const manifestHashes = new Set(manifest.items.map((item) => item.hash));

  if (!dryRun) {
    const files = [config.manifestPath, config.ledgerPath, config.reportPath];
    for (const dir of [config.imageDir, config.videoDir, ...files.map((f) => dirname(f))]) {
      await mkdir(dir, { recursive: true });
    }
  }

  const accepted = [], rejected = [], skipped = [], small = [], videos = [];
  const seenThisRun = new Set();
  const claim = createNamer();

  async function processVideo(name, srcPath, stem, hash) {
    const [target, poster] = await claim(config.videoDir, stem, hash, ['.mp4', '-poster.jpg']);
    if (!dryRun) {
      const dest = join(config.videoDir, target);
      await transcodeVideo(srcPath, dest, { maxBytes: config.maxVideoMB * 1024 * 1024 });
      try {
        await extractPoster(srcPath, join(config.videoDir, poster));
      } catch (err) {
        await unlink(dest).catch(() => {});
        throw err;
      }
    }
    accepted.push({ file: name, target, slot: 'video' });
    videos.push({
      file: name,
      destination: `${config.publicVideoPath}/${target}`,
      poster: `${config.publicVideoPath}/${poster}`,
    });
    return target;
  }

  async function processImage(name, srcPath, stem, ext, hash) {
    const input = ext === '.bmp' ? await decodeBmp(srcPath) : srcPath;
    const dims = await readDimensions(input);
    const route = routeByResolution(dims, config.thresholds);
    if (route.rejected) throw new Error(route.reason);

    const [target] = await claim(config.imageDir, stem, hash, ['.jpg']);
    if (!dryRun) {
      const out = await normalizeImage(input, join(config.imageDir, target));
      manifest.items.push(createItem({
        file: `${config.publicImagePath}/${target}`, slot: route.slot, alt: config.placeholderAlt,
        width: out.width, height: out.height, hash, addedAt: now, small: route.small,
        customFields: config.customFields,
      }));
    }
    accepted.push({ file: name, target, slot: route.slot });
    if (route.small) small.push({ file: name, width: dims.width });
    return target;
  }

  for (const { name, ext } of media) {
    const srcPath = join(from, name);
    try {
      const hash = await hashFile(srcPath);
      if (seenThisRun.has(hash)) {
        skipped.push({ file: name, reason: 'duplicate of another file in this folder' });
        continue;
      }
      seenThisRun.add(hash);
      if (hasSeen(ledger, hash) || manifestHashes.has(hash)) {
        skipped.push({ file: name, reason: 'already published' });
        continue;
      }

      const stem = basename(name, extname(name));
      const target = VIDEO_EXT.has(ext)
        ? await processVideo(name, srcPath, stem, hash)
        : await processImage(name, srcPath, stem, ext, hash);
      if (!dryRun) recordSeen(ledger, hash, { source: name, target, addedAt: now });
    } catch (err) {
      // The report may be shared, so full local paths stay out of it.
      let [reason] = err.message.split('\n');
      for (const dir of [from, config.imageDir, config.videoDir]) reason = reason.replaceAll(dir, basename(dir));
      rejected.push({ file: name, reason });
    }
  }

  const result = { accepted, rejected, skipped, small, videos, dryRun };
  if (!dryRun) {
    await writeManifest(config.manifestPath, manifest);
    await writeLedger(config.ledgerPath, ledger);
    await writeFile(config.reportPath, renderReport(result, config), 'utf8');
  }
  return result;
}
