// A problem the person running the tool can fix: bad config, a missing folder,
// a missing program. The CLI prints the message without a stack trace.
export class IntakeError extends Error {
  name = 'IntakeError';
}
