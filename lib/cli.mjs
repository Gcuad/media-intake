import './env.mjs';
import { constants, homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIG_FILE, loadConfig } from './config.mjs';
import { InterruptedError, IntakeError } from './errors.mjs';
import { runIntake } from './intake.mjs';
import { renderReport } from './report.mjs';

const HELP = `Usage: media-intake --from=<folder> [--config=<file>] [--dry-run]

Turns a folder of photos and videos into web-ready files, a JSON manifest and a
report. The originals are never changed.

  --from      Folder with the original photos and videos
  --config    Config file (default: ${CONFIG_FILE} in the current folder)
  --dry-run   Show what would happen without writing anything
  --help      Show this help

Exit codes: 0 all good, 1 some files were rejected, 2 the run could
not start or had to stop.
`;

function parse(args) {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        from: { type: 'string' },
        config: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    });
    if (positionals.length > 0) {
      // Also what is left of a folder name with spaces but without quotes.
      const folder = [values.from, ...positionals].filter(Boolean).join(' ');
      throw new Error(`Write the folder as --from="${folder}"`);
    }
    // Most shells leave the "~" in "--from=~/photos" as it is.
    for (const key of ['from', 'config']) {
      if (/^~[\\/]/.test(values[key])) values[key] = join(homedir(), values[key].slice(2));
    }
    return values;
  } catch (err) {
    throw new IntakeError(`${err.message}\n\n${HELP}`);
  }
}

export async function main(args) {
  const controller = new AbortController();
  const interrupt = (signal) => controller.abort(new InterruptedError(signal));
  // Once: a second Ctrl-C ends the process immediately.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, interrupt);

  try {
    const options = parse(args);
    if (options.help) {
      console.log(HELP);
      return 0;
    }
    if (!options.from) throw new IntakeError(`--from is required\n\n${HELP}`);

    const { config, configPath } = await loadConfig({ configPath: options.config });
    if (!configPath) console.error(`No ${CONFIG_FILE} here, so the default settings are used.`);

    // Videos can take minutes. Only for a person watching, so logs stay clean.
    const onFile = (name, i, total) => { if (process.stderr.isTTY) console.error(`${i}/${total} ${name}`); };
    const result = await runIntake({
      config, from: options.from, dryRun: options['dry-run'], signal: controller.signal, onFile,
    });
    console.log(renderReport(result, config));
    return result.rejected.length > 0 ? 1 : 0;
  } catch (err) {
    if (err instanceof InterruptedError) {
      console.error('Stopped. Finished files are recorded; run the same command again to continue.');
      return 128 + constants.signals[err.signal];
    }
    // System errors, such as a folder without permission, explain themselves.
    console.error(err instanceof IntakeError || err.syscall ? err.message : err);
    return 2;
  }
}
