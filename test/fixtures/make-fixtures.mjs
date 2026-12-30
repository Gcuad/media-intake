import { copyFile, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';

const run = promisify(execFile);
export const FIXTURES = fileURLToPath(new URL('./generated/', import.meta.url));
const out = (name) => join(FIXTURES, name);

const blank = (width, height, background) =>
  sharp({ create: { width, height, channels: 3, background } });

const ffmpeg = (...args) => run('ffmpeg', ['-y', '-v', 'error', ...args]);

// GPS EXIF belongs in IFD3. sharp silently accepts an unknown key such as "GPS"
// and then drops it, which would give a fixture that proves nothing.
export const GPS_EXIF = {
  IFD0: { Copyright: 'test' },
  IFD3: {
    GPSLatitudeRef: 'N',
    GPSLatitude: '51/1 28/1 40/1',
    GPSLongitudeRef: 'W',
    GPSLongitude: '0/1 0/1 5/1',
  },
};

// GPS can also travel in XMP, separately from EXIF.
export const GPS_XMP = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="51,28.67N" exif:GPSLongitude="0,0.08W"/>
</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

export const VIDEO_LOCATION = '+51.4778-000.0014/';

export async function setup() {
  await mkdir(FIXTURES, { recursive: true });

  await blank(320, 240, 'red').jpeg().toFile(out('tiny-320.jpg'));
  await blank(1000, 750, 'blue').jpeg().toFile(out('mid-1000.jpg'));
  await blank(1600, 1200, 'yellow').jpeg().toFile(out('gallery-1600.jpg'));
  await blank(2400, 1600, 'teal').jpeg().toFile(out('hero-2400.jpg'));
  await blank(1600, 1200, 'black').png().toFile(out('source.png'));
  await blank(1600, 1200, 'gray').withExif(GPS_EXIF).withXmp(GPS_XMP).jpeg().toFile(out('with-gps.jpg'));

  await blank(1600, 1200, 'silver').jpeg().toFile(out('dupe-a.jpg'));
  await copyFile(out('dupe-a.jpg'), out('dupe-b.jpg'));

  // sharp cannot write BMP, so ffmpeg does.
  await ffmpeg('-i', out('gallery-1600.jpg'), out('wide.bmp'));
  await ffmpeg('-i', out('tiny-320.jpg'), out('tiny.bmp'));

  await ffmpeg(
    '-f', 'lavfi', '-i', 'testsrc=size=1920x1080:rate=30:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out('clip-1080p.mp4'),
  );
  await ffmpeg(
    '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=0.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out('clip-short.mp4'),
  );
  // Location stored the way Android and older iPhones do (the udta atom) ...
  await ffmpeg(
    '-i', out('clip-1080p.mp4'), '-c', 'copy',
    '-metadata', `location=${VIDEO_LOCATION}`, out('clip-with-gps.mp4'),
  );
  // ... and the way current iPhones do (a QuickTime metadata key).
  await ffmpeg(
    '-i', out('clip-1080p.mp4'), '-c', 'copy', '-movflags', 'use_metadata_tags',
    '-metadata', `com.apple.quicktime.location.ISO6709=${VIDEO_LOCATION}`, out('clip-with-gps.mov'),
  );
}
