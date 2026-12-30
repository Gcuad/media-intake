import { execFile } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { DISK_FULL, IntakeError } from './errors.mjs';

const execFileAsync = promisify(execFile);

// Large enough for one uncompressed photo on stdout.
const MAX_BUFFER = 1024 * 1024 * 1024;

// Returns { stdout, stderr }.
export async function runTool(tool, args, { encoding = 'utf8', signal } = {}) {
  signal?.throwIfAborted();
  const running = execFileAsync(tool, args, { encoding, maxBuffer: MAX_BUFFER });
  // Not execFile's own `signal` option: that one fails before the tool has
  // exited, and its half-written file could then not be removed on Windows.
  const stop = () => running.child.kill();
  signal?.addEventListener('abort', stop);
  try {
    const result = await running;
    // ffmpeg 4.4 can report success although it could not write everything.
    if (DISK_FULL.test(result.stderr)) throw Object.assign(new Error(), result);
    return result;
  } catch (err) {
    signal?.throwIfAborted();
    if (err.code === 'ENOENT') {
      throw new IntakeError(
        `${tool} was not found on your PATH. Videos and BMP images need ffmpeg and ffprobe. ` +
        'Install them from https://ffmpeg.org/download.html, or run with another folder that holds copies of the other files.',
      );
    }
    // The raw error repeats the whole command. The last line of stderr is the
    // actual cause, and the report may be shared, so local folders stay out of it.
    // Shorten the paths first, because a folder name can contain a line break.
    let output = String(err.stderr ?? '');
    for (const arg of args) {
      if (isAbsolute(arg)) output = output.replaceAll(arg, () => basename(arg));
    }
    const lines = output.trim().split(/\r?\n/);
    const reason = lines.find((line) => DISK_FULL.test(line)) || lines.at(-1) || `exit code ${err.code}`;
    throw new Error(`${tool} failed: ${reason}`);
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

export async function requireFfmpeg({ signal } = {}) {
  for (const tool of ['ffmpeg', 'ffprobe']) {
    await runTool(tool, ['-version'], { signal }).catch((err) => {
      signal?.throwIfAborted();
      throw err instanceof IntakeError ? err : new IntakeError(`${tool} is installed but does not run. ${err.message}`);
    });
  }
}
