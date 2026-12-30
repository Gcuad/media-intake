# media-intake

Turn a messy folder of client photos and videos into web-ready files, with GPS
location and other metadata removed.

Clients send phone photos, screenshots, duplicates and huge videos in one
folder. Those files often carry the exact location where they were taken.
`media-intake` sorts that folder out in one command and never changes the
originals.

For each file it:

- converts photos to JPEG, turned the right way up
- converts videos to MP4 (H.264, 1080p at most, also when upright) and saves a poster image
- removes metadata, including GPS location
- skips duplicates and anything it has already processed, and tells you if one of
  those files has gone missing since
- rejects photos too small for the web, and videos that are still too large
- records each photo in a JSON manifest and writes a report for you to review

It never describes a picture. Alt text starts as a placeholder, and categories
and custom fields start empty, because only someone who has looked at the photo
can fill them in truthfully.

## Install

You need [Node.js](https://nodejs.org) 22.12 or newer.

```sh
git clone https://github.com/Gcuad/media-intake.git
cd media-intake
npm pack
npm install --global ./media-intake-0.1.0.tgz
```

Videos and BMP images also need `ffmpeg` and `ffprobe` on your PATH:

| System | Command |
| --- | --- |
| macOS | `brew install ffmpeg` |
| Debian, Ubuntu | `sudo apt install ffmpeg` |
| Windows | `winget install Gyan.FFmpeg` |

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

`file` is a URL, so special characters in the file name are encoded: `a #1.jpg`
becomes `/images/a%20%231.jpg`. The `publicImagePath` setting is used as you
wrote it, without a slash at the end.

Open each photo, replace the placeholder `alt`, and fill in the rest. Later runs
add new entries and keep the edits you saved. Save the file as UTF-8, and wait
until a run has finished before you edit it.

### Options

| Option | Meaning |
| --- | --- |
| `--from=<folder>` | Folder with the originals. Required. |
| `--config=<file>` | Config file. Default: `media-intake.config.mjs` in the current folder. |
| `--dry-run` | Show what would happen without writing anything. |
| `--help` | Show help. |

The exit code is `0` when every file was fine, `1` when some were rejected, and
`2` when the run could not start or had to stop. After Ctrl-C it is `130`.

### Stopping and starting again

On macOS and Linux, Ctrl-C removes the unfinished file and keeps the finished
ones. Run the same command again to continue.

Only one run at a time can use a manifest. If the computer or the process is cut
off, a file named `media-manifest.json.lock` can stay behind, and the next run
tells you when it is safe to delete it. Hidden temporary files with `.tmp` in
their name can stay behind too, and the last finished file may be published
again under a second name.

If two configs share a ledger or an output folder but not a manifest, do not run
them at the same time.

### Publishing a file again

A file that was processed once is not published again, even if you delete the
result, because you may have removed it on purpose. The report then lists it
under "Processed before, but missing now". If you changed a folder setting, it
can still be in the old folder.

To publish it again, leave the published files where they are. The tool never
replaces a published file. The report shows a code for each missing file.

1. Save copies of `.media-intake-ledger.json`, and of the manifest if there is
   one, with names that no other file has.
2. In the two files themselves, not in the copies, delete the entry with that
   code, if there is one. Search for the code, not for the name, because another
   file can have the same name. JSON allows no comma after the last entry.
3. Run the same command again, without `--dry-run`. If the file is rejected, solve
   the reason that the report gives and run again. If the old name is taken, the
   file gets a new one, so change the links to it on your site.
4. For a photo, copy only the `alt`, `category` and `fields` that you wrote from
   the saved copy into the new entry. Do not put the whole copy back, because it
   does not have the newest entries.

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
| `placeholderAlt` | `Image pending description` | Alt text until a person writes the real one. The report counts the photos that still have it. |
| `maxVideoMB` | `25` | Converted videos larger than this are rejected. A phone clip in full HD can reach 25 MB in less than 20 seconds. Raise it for longer clips, or lower it for faster pages. |

Changing a public path or folder affects new files only. Files that are already
published, and their entries in the manifest, stay as they are.

If `publicImagePath` and `publicVideoPath` are the same, `imageDir` and
`videoDir` must be the same too.

Relative paths are relative to the config file. A misspelled setting is an
error, not a silent default. The config file is JavaScript and runs when you use
the tool, so only use one you trust.

## Privacy

- **Photos:** EXIF, XMP and IPTC metadata are removed. That covers GPS location,
  camera details, dates and author names.
- **Videos and posters:** location, device, date and other tags are removed, and
  so are chapters.
- **Originals:** never changed, moved or deleted, so they **still contain their
  metadata**. The tool refuses to write into the intake folder. Do not publish
  that folder.
- **File names:** kept. They appear in output names, the manifest, the ledger
  and the report, so check the names before a run. If
  `jane-doe-home.jpg` should not show, give it a name that no other file has.
- **What is visible:** untouched. Faces, number plates and street signs stay.
- **Network:** nothing is uploaded. All work happens on your computer.

## Limits

- **HEIC (iPhone) photos** are rejected with a clear message, because the
  standard build of [sharp](https://sharp.pixelplumbing.com) cannot decode them.
  First export them as JPEG, with a name that no other file has.
- It reads `.jpg`, `.jpeg`, `.png`, `.webp`, `.bmp`, `.heic`, `.mp4`, `.mov`,
  `.m4v` and `.webm`. Other files **and subfolders** are not processed. The
  report lists them under "Ignored".
- Photos always become JPEG, so transparent areas turn white.
- Photos keep their full pixel size. The tool does not create thumbnails.
- Videos are listed in the report but not in the manifest. Later reports show
  the file name of an earlier video under "Skipped".
- A video that was cut off, for example by a stopped download, is rejected only if
  ffmpeg notices it. Some exports from a Mac pass and are published short, so
  watch each video to the end before you use it.
- Posters of HDR videos, which many phones record, can look grey. The report marks
  them, so you can replace the poster by hand.
- Only byte-identical files count as duplicates.
- If one folder is mounted in two places, for example a network share with two
  names, the tool cannot always tell that it is the same folder. Keep your
  outputs well away from the originals.
- An existing photo or video is never replaced. If a name is already taken, part
  of the file's hash is added to the new one.
- Processed videos are remembered only in the ledger. If you delete it, they are
  converted again under a new name.
- A dry run checks sizes but does not make the final files, so it can miss a
  damaged photo or video, or a video that will end up over the size limit. If a
  file fails in the real run, a later file may get the name the dry run gave to
  the failed one.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
