import { execFile } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { IntakeError } from './errors.mjs';

const execFileAsync = promisify(execFile);

// Large enough for one uncompressed photo on stdout.
const MAX_BUFFER = 1024 * 1024 * 1024;

export async function runTool(tool, args, { encoding = 'utf8' } = {}) {
  try {
    const { stdout } = await execFileAsync(tool, args, { encoding, maxBuffer: MAX_BUFFER });
    return stdout;
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new IntakeError(
        `${tool} was not found on your PATH. Videos and BMP images need ffmpeg and ffprobe. ` +
        'Install them from https://ffmpeg.org/download.html, or move those files out of the intake folder.',
      );
    }
    // The raw error repeats the whole command. The last line of stderr is the
    // actual cause, and the report may be shared, so local folders stay out of it.
    let reason = String(err.stderr ?? '').trim().split(/\r?\n/).at(-1) || `exit code ${err.code}`;
    for (const arg of args) {
      if (isAbsolute(arg)) reason = reason.replaceAll(arg, basename(arg));
    }
    throw new Error(`${tool} failed: ${reason}`);
  }
}

export async function requireFfmpeg() {
  await runTool('ffmpeg', ['-version']);
  await runTool('ffprobe', ['-version']);
}
