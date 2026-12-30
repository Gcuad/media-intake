import { parseArgs } from 'node:util';
import { CONFIG_FILE, loadConfig } from './config.mjs';
import { IntakeError } from './errors.mjs';
import { runIntake } from './intake.mjs';
import { renderReport } from './report.mjs';

const HELP = `Usage: media-intake --from=<folder> [--config=<file>] [--dry-run]

Turns a folder of photos and videos into web-ready files, a JSON manifest and a
report. The originals are never changed.

  --from      Folder with the original photos and videos
  --config    Config file (default: ${CONFIG_FILE} in the current folder)
  --dry-run   Show what would happen without writing anything
  --help      Show this help

Exit codes: 0 all good, 1 some files were rejected, 2 the run could not start.
`;

function parse(args) {
  try {
    return parseArgs({
      args,
      options: {
        from: { type: 'string' },
        config: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    }).values;
  } catch (err) {
    throw new IntakeError(`${err.message}\n\n${HELP}`);
  }
}

export async function main(args) {
  try {
    const options = parse(args);
    if (options.help) {
      console.log(HELP);
      return 0;
    }
    if (!options.from) throw new IntakeError(`--from is required\n\n${HELP}`);

    const { config, configPath } = await loadConfig({ configPath: options.config });
    if (!configPath) console.error(`No ${CONFIG_FILE} here, so the default settings are used.`);

    const result = await runIntake({ config, from: options.from, dryRun: options['dry-run'] });
    console.log(renderReport(result, config));
    return result.rejected.length > 0 ? 1 : 0;
  } catch (err) {
    console.error(err instanceof IntakeError ? err.message : err);
    return 2;
  }
}
