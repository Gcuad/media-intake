import { stat, unlink } from 'node:fs/promises';
import { runTool } from './ffmpeg.mjs';

const toMB = (bytes) => bytes / 1024 / 1024;

export class VideoTooLargeError extends Error {
  constructor(bytes, limit) {
    super(
      `transcoded video is ${toMB(bytes).toFixed(1)}MB, over the ${Number(toMB(limit).toFixed(3))}MB limit; ` +
      'shorten or re-export the clip and add it again',
    );
    this.name = 'VideoTooLargeError';
    this.bytes = bytes;
    this.limit = limit;
  }
}

export async function probeVideo(srcPath) {
  const parsed = JSON.parse(await runTool('ffprobe', [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:format=duration',
    '-of', 'json', srcPath,
  ]));
  const stream = parsed.streams?.[0];
  if (!stream) throw new Error('no video stream found');
  return {
    width: stream.width,
    height: stream.height,
    durationSeconds: Number(parsed.format?.duration ?? 0),
  };
}

export async function transcodeVideo(srcPath, destPath, { maxBytes = Infinity, height = 1080 } = {}) {
  try {
    await runTool('ffmpeg', [
      '-y', '-v', 'error', '-i', srcPath,
      // -2 keeps width even, which H.264 requires
      '-vf', `scale=-2:'min(${height},ih)'`,
      '-c:v', 'libx264', '-crf', '23', '-preset', 'medium', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-map_metadata', '-1',
      '-movflags', '+faststart',
      destPath,
    ]);

    const { size } = await stat(destPath);
    if (size > maxBytes) throw new VideoTooLargeError(size, maxBytes);

    const probed = await probeVideo(destPath);
    return { width: probed.width, height: probed.height, bytes: size };
  } catch (err) {
    // Best-effort cleanup: a partial or stale output must not survive a failed
    // transcode, but a failure to remove it must never displace the real cause.
    await unlink(destPath).catch(() => {});
    throw err;
  }
}

export async function extractPoster(srcPath, destPath, { atSeconds = 1 } = {}) {
  const grab = (seconds) => runTool('ffmpeg', [
    '-y', '-v', 'error', '-ss', String(seconds), '-i', srcPath,
    '-frames:v', '1', '-q:v', '2', '-map_metadata', '-1',
    // -update writes one file under this exact name, even if it contains "%"
    '-update', '1', destPath,
  ]);
  try {
    // For a clip shorter than atSeconds, ffmpeg writes nothing or fails, by version.
    await grab(atSeconds).catch(() => {});
    if (!await stat(destPath).catch(() => null)) {
      await grab(0);
      await stat(destPath);
    }
  } catch (err) {
    await unlink(destPath).catch(() => {});
    throw err;
  }
}
