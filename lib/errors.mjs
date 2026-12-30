// A problem the person running the tool can fix: bad config, a missing folder,
// a missing program. The CLI prints the message without a stack trace.
// During a run it stops everything, instead of rejecting one file.
export class IntakeError extends Error {
  name = 'IntakeError';
}

// The person stopped the run, for example with Ctrl-C.
export class InterruptedError extends Error {
  name = 'InterruptedError';

  constructor(signal) {
    super(`Stopped by ${signal}`);
    this.signal = signal;
  }
}
