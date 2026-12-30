# Contributing

Bug reports and small, focused pull requests are welcome. For a new feature,
please open an issue first: this tool is meant to stay small.

## Setup

You need Node.js 22.12 or newer, plus `ffmpeg` and `ffprobe` on your PATH.

```sh
npm install
npm test
```

The tests generate their own sample media in `test/fixtures/generated/`.

## Ground rules

- Add a test that fails before your change and passes after it.
- Never commit real photos or videos. Generate samples instead.
- Never paste client files, names or locations into an issue.
- Originals are read-only. No change may write to the intake folder.
- The tool must never invent a description, category or field value.
