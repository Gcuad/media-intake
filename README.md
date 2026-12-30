# media-intake

Turn a messy folder of client photos and videos into web-ready files, with GPS
location and other metadata removed.

Clients send phone photos, screenshots, duplicates and huge videos in one
folder. Those files often carry the exact location where they were taken.
`media-intake` sorts that folder out in one command and never changes the
originals.

For each file it:

- converts photos to JPEG, turned the right way up
- converts videos to MP4 (H.264, 1080p at most) and saves a poster image
- removes metadata, including GPS location
- skips duplicates and anything it has already processed
- rejects photos too small for the web, and videos that are still too large
- records each photo in a JSON manifest and writes a report for you to review

It never describes a picture. Alt text starts as a placeholder, and categories
and custom fields start empty, because only someone who has looked at the photo
can fill them in truthfully.

## Install

You need [Node.js](https://nodejs.org) 22.12 or newer.

```sh
npm install --global media-intake
```

Videos and BMP images also need `ffmpeg` and `ffprobe` on your PATH:

| System | Command |
| --- | --- |
| macOS | `brew install ffmpeg` |
| Debian, Ubuntu | `sudo apt install ffmpeg` |
| Windows | `winget install ffmpeg` |

If the folder contains videos or BMPs and ffmpeg is missing, the run stops with
a clear message before writing anything.

## Quick start

From your website's folder, preview first:

```sh
media-intake --from="/path/to/client photos" --dry-run
```

Then run it for real:

```sh
media-intake --from="/path/to/client photos"
```

With the default settings this creates:

```
public/images/               web-ready photos
public/videos/               web-ready videos and posters
media-manifest.json          one entry per photo
media-intake-report.md       what was accepted, rejected and skipped
.media-intake-ledger.json    remembers processed files, so reruns skip them
```

A manifest entry looks like this:

```json
{
  "file": "/images/front-door.jpg",
  "slot": "hero",
  "category": null,
  "alt": "Image pending description",
  "width": 2400,
  "height": 1600,
  "hash": "sha256:…",
  "addedAt": "2026-01-15",
  "small": false,
  "fields": {}
}
```

Open each photo, replace the placeholder `alt`, and fill in the rest. Later runs
add new entries and leave your edits alone.

### Options

| Option | Meaning |
| --- | --- |
| `--from=<folder>` | Folder with the originals. Required. |
| `--config=<file>` | Config file. Default: `media-intake.config.mjs` in the current folder. |
| `--dry-run` | Show what would happen without writing anything. |
| `--help` | Show help. |

The exit code is `0` when every file was fine, `1` when some were rejected, and
`2` when the run could not start.

## Configuration

Everything is optional. To change a default, create `media-intake.config.mjs`:

```js
export default {
  imageDir: 'public/images/portfolio',
  publicImagePath: '/images/portfolio',
  categories: ['interior', 'exterior', 'team'],
  customFields: ['photographer', 'projectName'],
  thresholds: { minWidth: 1200 },
};
```

| Setting | Default | Meaning |
| --- | --- | --- |
| `imageDir` | `public/images` | Where photos are written |
| `publicImagePath` | `/images` | URL path or `https://` address for photos, used in the manifest |
| `videoDir` | `public/videos` | Where videos and posters are written |
| `publicVideoPath` | `/videos` | URL path or `https://` address for videos, used in the report |
| `manifestPath` | `media-manifest.json` | The manifest file |
| `ledgerPath` | `.media-intake-ledger.json` | The list of files already processed |
| `reportPath` | `media-intake-report.md` | The report from the latest run |
| `categories` | `[]` | Category names to offer in the report. Entries always start as `null`. |
| `customFields` | `[]` | Extra field names to add to each entry's `fields`, starting as `null` |
| `thresholds.minWidth` | `900` | Photos narrower than this are rejected |
| `thresholds.smallWidth` | `1400` | Accepted photos narrower than this are marked `small` |
| `thresholds.heroWidth` | `2000` | Photos at least this wide get the `hero` slot; others get `gallery` |
| `placeholderAlt` | `Image pending description` | Alt text until a person writes the real one |
| `maxVideoMB` | `8` | Converted videos larger than this are rejected |

Relative paths are relative to the config file. A misspelled setting is an
error, not a silent default. The config file is JavaScript and runs when you use
the tool, so only use one you trust.

## Privacy

- **Photos:** EXIF, XMP and IPTC metadata are removed. That covers GPS location,
  camera details, dates and author names.
- **Videos and posters:** location, device and other tags are removed.
- **Originals:** never changed, moved or deleted, so they **still contain their
  metadata**. The tool refuses to write into the intake folder. Do not publish
  that folder.
- **File names:** kept. They appear in output names, the manifest, the ledger
  and the report, so rename `jane-doe-home.jpg` before a run if that matters.
- **What is visible:** untouched. Faces, number plates and street signs stay.
- **Network:** nothing is uploaded. All work happens on your computer.

## Limits

- **HEIC (iPhone) photos** are rejected with a clear message, because the
  standard build of [sharp](https://sharp.pixelplumbing.com) cannot decode them.
  Export them as JPEG first.
- It reads `.jpg`, `.jpeg`, `.png`, `.webp`, `.bmp`, `.heic`, `.mp4`, `.mov`,
  `.m4v` and `.webm`. Other files **and subfolders** are ignored and are not
  listed in the report.
- Photos always become JPEG, so transparent areas are lost.
- Photos keep their full pixel size. The tool does not create thumbnails.
- Videos are listed in the report but not in the manifest.
- Only byte-identical files count as duplicates.
- If an output name is already taken, part of the file's hash is added to it, so
  nothing is overwritten.
- A dry run does not convert anything, so it cannot spot a damaged photo or
  video, or a video that will end up over the size limit.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
