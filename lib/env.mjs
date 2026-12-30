// These debug settings make ffmpeg and sharp write log files, even in a dry run
// and even into the originals. Import this before anything that loads sharp.
for (const name of Object.keys(process.env)) {
  if (/^(FFREPORT|VIPS_PROFILE)$/i.test(name)) delete process.env[name];
}
