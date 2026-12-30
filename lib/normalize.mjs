import sharp from 'sharp';
import { FileError } from './errors.mjs';
import { runTool } from './ffmpeg.mjs';

// The cache keeps photos open after use, and Windows does not let anyone change
// or delete an open file. No photo is needed again later, so nothing is lost.
sharp.cache(false);

// sharp().metadata() reports stored dimensions. EXIF orientation values 5-8
// mean the image is stored rotated 90 degrees, so width and height swap once
// the rotation is applied.
function isTransposed(orientation) {
  return orientation !== undefined && orientation >= 5 && orientation <= 8;
}

// sharp cannot read BMP, so ffmpeg turns it into a lossless PNG in memory.
// Naming the bmp_pipe format stops ffmpeg from treating "%" in a file name as a pattern.
export async function decodeBmp(srcPath, { signal } = {}) {
  const { stdout } = await runTool('ffmpeg', [
    '-v', 'error', '-f', 'bmp_pipe', '-i', srcPath,
    '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', '-',
  ], { encoding: 'buffer', signal });
  return stdout;
}

// `input` is a file path or a Buffer.
export async function readDimensions(input) {
  const m = await sharp(input).metadata();
  if (!m.width || !m.height) {
    throw new Error('could not read the image dimensions');
  }
  if (m.format === 'heif') {
    // sharp's prebuilt binaries read the header of an iPhone HEIC but cannot
    // decode the picture, so check now rather than after a dry run said yes.
    await sharp(input).resize(16).toBuffer().catch(() => {
      throw new FileError('this HEIC photo cannot be decoded here; export it as JPEG with a name that no other file has and add that file');
    });
  }
  return isTransposed(m.orientation)
    ? { width: m.height, height: m.width }
    : { width: m.width, height: m.height };
}

export async function normalizeImage(input, destPath, { quality = 85 } = {}) {
  // .rotate() with no argument applies the EXIF orientation and clears the tag.
  // sharp drops all metadata unless asked to keep it, so EXIF, XMP and GPS are
  // removed here by omission rather than by an explicit strip.
  // Transparent areas would turn black, so give them the colour of paper.
  const convert = (failOn) => sharp(input, { failOn }).rotate().flatten({ background: '#fff' })
    .jpeg({ quality, mozjpeg: true }).toFile(destPath);
  // Some phones write this odd but harmless value into good photos. Only then be
  // less strict, because that also lets through some damage inside a photo.
  let lenient = false;
  const info = await convert('warning').catch((err) => {
    if (!/Invalid SOS parameters/.test(err.message)) throw err;
    lenient = true;
    return convert('error');
  });
  return { width: info.width, height: info.height, bytes: info.size, lenient };
}
