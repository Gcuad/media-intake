import { writeFileSync } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import { FileError } from './errors.mjs';
import { runTool } from './ffmpeg.mjs';

const MB = 1024 * 1024;

// "V" leaves out cover pictures. If a file has several videos, ffmpeg chooses one, so
// their length is unknown here. It is also missing from some formats, such as WebM.
export async function probeVideo(srcPath, { signal } = {}) {
  const { stdout } = await runTool('ffprobe', [
    '-v', 'error',
    '-select_streams', 'V',
    '-show_entries', 'stream=width,height,duration,color_transfer:format=format_name,duration',
    '-of', 'json', srcPath,
  ], { signal });
  const parsed = JSON.parse(stdout);
  const [stream, ...others] = parsed.streams ?? [];
  if (!stream) throw new Error('no video stream found');
  return {
    width: stream.width,
    height: stream.height,
    format: parsed.format.format_name,
    durationSeconds: Number(parsed.format.duration ?? 0),
    several: others.length > 0,
    pictureSeconds: stream.duration && Number(stream.duration),
    hdr: [stream, ...others].some((s) => ['arib-std-b67', 'smpte2084'].includes(s.color_transfer)),
  };
}

// ffmpeg reports success for a file that was cut off, and converts what is there.
// Its strict mode is no answer: that also refuses a whole video with one bad spot.
// The length alone is not enough either: it can be that of another track, and the
// pictures can end early. So this only counts if ffmpeg says that the file is cut off.
const CUT_OFF = /: partial file$|File ended prematurely/m;

function checkLength(source, result) {
  const key = source.pictureSeconds && result.pictureSeconds ? 'pictureSeconds' : 'durationSeconds';
  const [expected, found] = [source[key], result[key]];
  if (expected - found > Math.max(1, expected * 0.05)) {
    throw new FileError(
      `this video should be ${expected.toFixed(1)} seconds long, but only ${found.toFixed(1)} could be read; ` +
      'it is probably incomplete, so copy or download it again with a name that no other file has',
    );
  }
}

// Limits the shorter side, so that an upright phone video keeps its full size too.
// H.264 needs even numbers of at least 2.
const side = (name) => `'max(2,trunc(${name}*min(1,1080/min(iw,ih))/2)*2)'`;
const SCALE = `scale=${side('iw')}:${side('ih')}`;
const EXACT = 'bicubic+accurate_rnd+full_chroma_int+full_chroma_inp';

export async function transcodeVideo(srcPath, destPath, { maxBytes = Infinity, signal } = {}) {
  try {
    const source = await probeVideo(srcPath, { signal });
    if (source.format.endsWith('_pipe')) {
      throw new FileError('this is a picture with the name of a video; add a copy with a picture name, ending in .jpg for example, that no other file has');
    }
    const { stderr } = await runTool('ffmpeg', [
      '-y', '-v', 'error', '-i', srcPath,
      '-vf', SCALE,
      '-c:v', 'libx264', '-crf', '23', '-preset', 'medium', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-map_metadata', '-1', '-map_chapters', '-1',
      '-movflags', '+faststart',
      // Stops soon after the limit, instead of converting a long clip for nothing.
      ...(Number.isFinite(maxBytes) ? ['-fs', String(Math.min(Math.ceil(maxBytes + MB), Number.MAX_SAFE_INTEGER))] : []),
      destPath,
    ], { signal });

    const { size } = await stat(destPath);
    if (size > maxBytes) {
      throw new FileError(
        `the converted video is over the ${Number((maxBytes / MB).toFixed(3))}MB limit; ` +
        'add a shorter copy with a name that no other file has, or raise "maxVideoMB" in the config file',
      );
    }

    const { width, height, ...result } = await probeVideo(destPath, { signal });
    if (CUT_OFF.test(stderr) && !source.several) checkLength(source, result);
    return { width, height, bytes: size, hdr: source.hdr };
  } catch (err) {
    // Best-effort cleanup: a partial or stale output must not survive a failed
    // transcode, but a failure to remove it must never displace the real cause.
    await unlink(destPath).catch(() => {});
    throw err;
  }
}

// Takes the picture from ffmpeg in memory, because ffmpeg 4.4 reports success for a
// picture that it could only write in part, on a full disk.
export async function extractPoster(srcPath, destPath, { atSeconds = 1, signal } = {}) {
  const grab = async (seconds) => (await runTool('ffmpeg', [
    '-v', 'error', '-ss', String(seconds), '-i', srcPath,
    '-frames:v', '1', '-q:v', '2', '-map_metadata', '-1',
    // JPEG stores colours in another way than HD video, so convert them. In two
    // steps, because ffmpeg 4.4 gets the brightness wrong if it does both at once.
    '-vf', `${SCALE}:out_color_matrix=bt601:flags=${EXACT},scale=out_range=full:flags=${EXACT}`,
    '-c:v', 'mjpeg', '-f', 'image2pipe', '-',
  ], { encoding: 'buffer', signal })).stdout;
  // For a clip shorter than atSeconds, ffmpeg writes nothing or fails, by version.
  let poster = await grab(atSeconds).catch(() => '');
  if (poster.length === 0) poster = await grab(0);
  if (poster.length === 0) throw new FileError('could not take a poster image from this video');
  try {
    writeFileSync(destPath, poster);
  } catch (err) {
    await unlink(destPath).catch(() => {});
    throw err;
  }
}
