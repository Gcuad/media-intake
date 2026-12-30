import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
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

// One IPTC record (2:80, by-line) in the Photoshop block where JPEGs carry it.
// sharp cannot write IPTC, so the segment is inserted after the JPEG start marker.
function withIptc(jpeg, byline) {
  const text = Buffer.from(byline);
  const record = Buffer.concat([Buffer.from([0x1c, 2, 80, 0, text.length]), text]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(record.length);
  const body = Buffer.concat([
    Buffer.from('Photoshop 3.0\0' + '8BIM', 'latin1'), Buffer.from([4, 4, 0, 0]), size, record,
    Buffer.alloc(record.length % 2),
  ]);
  const header = Buffer.from([0xff, 0xed, 0, 0]);
  header.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), header, body, jpeg.subarray(2)]);
}

export async function setup() {
  // Every temp folder the tests make goes in here and is removed at the end.
  const tempRoot = await mkdtemp(join(tmpdir(), 'media-intake-test-'));
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) process.env[name] = tempRoot;

  await mkdir(FIXTURES, { recursive: true });

  await blank(320, 240, 'red').jpeg().toFile(out('tiny-320.jpg'));
  await blank(1000, 750, 'blue').jpeg().toFile(out('mid-1000.jpg'));
  await blank(1600, 1200, 'yellow').jpeg().toFile(out('gallery-1600.jpg'));
  await blank(2400, 1600, 'teal').jpeg().toFile(out('hero-2400.jpg'));
  await blank(1600, 1200, 'black').png().toFile(out('source.png'));
  await blank(1600, 1200, 'gray').withExif(GPS_EXIF).withXmp(GPS_XMP).jpeg().toFile(out('with-gps.jpg'));

  const tagged = await blank(1600, 1200, 'gray').withIccProfile('p3').withExif(GPS_EXIF).jpeg().toBuffer();
  await writeFile(out('with-icc-iptc.jpg'), withIptc(tagged, 'Test Photographer'));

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

  const testVideo = (size, duration) => ['-f', 'lavfi', '-i', `testsrc=size=${size}:rate=30:duration=${duration}`];
  await ffmpeg(...testVideo('1920x1080', 40), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', out('clip-long.mp4'));
  for (const size of ['1281x721', '640x361', '320x1']) {
    await ffmpeg(...testVideo(size, 0.5), '-c:v', 'libx264', '-pix_fmt', 'yuv444p', out(`clip-${size}.mp4`));
  }

  // A phone clip held upright, in the most common size, with sound.
  await ffmpeg(
    ...testVideo('1080x1920', 1), '-f', 'lavfi', '-i', 'sine=duration=1',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out('clip-portrait.mp4'),
  );
  await ffmpeg(...testVideo('2160x3840', 0.2), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', out('clip-4k-portrait.mp4'));
  // An upload that stopped halfway: the index at the start still promises 3 seconds.
  await ffmpeg('-i', out('clip-1080p.mp4'), '-c', 'copy', '-movflags', '+faststart', out('clip-faststart.mp4'));
  const whole = await readFile(out('clip-faststart.mp4'));
  await writeFile(out('clip-cut-off.mp4'), whole.subarray(0, whole.length / 2));
  await ffmpeg(...testVideo('320x240', 4), '-c:v', 'libvpx', out('clip-4s.webm'));
  const webm = await readFile(out('clip-4s.webm'));
  await writeFile(out('clip-cut-off.webm'), webm.subarray(0, webm.length / 2));
  // A whole clip whose stated length is that of a second, longer sound track.
  await ffmpeg(
    ...testVideo('320x240', 1), '-f', 'lavfi', '-i', 'sine=duration=1', '-f', 'lavfi', '-i', 'sine=duration=4',
    '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libvpx', '-c:a', 'libopus', out('clip-long-sound.webm'),
  );
  // The main tracks come second here: before them a short, small one and a silent one.
  await ffmpeg(
    ...testVideo('320x240', 0.5), ...testVideo('640x360', 2),
    '-f', 'lavfi', '-i', 'anullsrc=duration=2', '-f', 'lavfi', '-i', 'sine=duration=2',
    '-map', '0', '-map', '1', '-map', '2', '-map', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-disposition:v:0', '0', '-disposition:v:1', 'default', '-disposition:a:0', '0', '-disposition:a:1', 'default',
    out('clip-second-track.mp4'),
  );
  // A song with a cover picture, and no video.
  await ffmpeg(
    '-i', out('hero-2400.jpg'), '-i', out('clip-second-track.mp4'), '-map', '0', '-map', '1:3',
    '-c', 'copy', '-disposition:v:0', 'attached_pic', out('song-with-cover.mp4'),
  );
  // A bigger track that only starts near the end, so ffmpeg does not take it for the video.
  await ffmpeg(
    ...testVideo('320x240', 8), '-itsoffset', '7', ...testVideo('640x360', 0.5), '-map', '0', '-map', '1',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-disposition:v:0', '0', '-disposition:v:1', 'default', out('clip-late-track.mp4'),
  );
  // HD colours, the way cameras store and mark them.
  await ffmpeg(
    '-f', 'lavfi', '-i', 'color=c=0xDA1D1D:size=1280x720:rate=30:duration=0.5',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', out('clip-red-hd.mp4'),
  );
  await ffmpeg(
    '-f', 'lavfi', '-i', 'color=c=white:size=1280x720:rate=30:duration=0.5',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', out('clip-white-hd.mp4'),
  );
  // Marked as HDR, the way recent iPhones do. Only the mark matters here.
  await ffmpeg(
    ...testVideo('640x360', 0.5), '-vf', 'format=yuv420p,setparams=colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67',
    '-c:v', 'libx264', out('clip-hdr.mp4'),
  );

  const chapters = join(tempRoot, 'chapters.txt');
  await writeFile(chapters, ';FFMETADATA1\nartist=Test Artist\n' +
    [0, 250].map((t, i) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${t}\nEND=${t + 250}\ntitle=Secret ${i}\n`).join(''));
  await ffmpeg(
    '-i', out('clip-short.mp4'), '-i', chapters, '-map', '0', '-map_metadata', '1', '-map_chapters', '1',
    '-c', 'copy', '-movflags', 'use_metadata_tags', '-metadata', 'com.apple.quicktime.model=TestPhone 9',
    '-metadata', 'creation_time=2020-02-03T04:05:06Z', '-metadata:s:v', 'handler_name=Secret Handler',
    out('clip-tagged.mov'),
  );

  return () => rm(tempRoot, { recursive: true, force: true });
}
