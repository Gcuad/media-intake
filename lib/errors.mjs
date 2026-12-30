// A problem the person running the tool can fix: bad config, a missing folder,
// a missing program. The CLI prints the message without a stack trace.
// During a run it stops everything, instead of rejecting one file.
export class IntakeError extends Error {
  name = 'IntakeError';
}

// A problem with one file, with a message that already says what to do about it.
export class FileError extends Error {}

// How ffmpeg, sharp and the system say it, on every platform, but not as the name of a file.
export const DISK_FULL = /(no space left on device|not enough space on the disk)(?!\.\w)/i;

// The person stopped the run, for example with Ctrl-C.
export class InterruptedError extends Error {
  name = 'InterruptedError';

  constructor(signal) {
    super(`Stopped by ${signal}`);
    this.signal = signal;
  }
}
