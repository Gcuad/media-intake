// EXIF is a TIFF structure: tags are numeric IDs, not names. Tag 0x8825 in IFD0
// is the GPSInfo pointer; its presence is what "this photo carries GPS" means.
export function hasGpsIfd(exif) {
  if (!exif || exif.length < 12) return false;
  const tiff = exif.indexOf(Buffer.from('Exif')) === 0 ? exif.subarray(6) : exif;
  if (tiff.length < 8) return false;
  const le = tiff.toString('ascii', 0, 2) === 'II';
  const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd0 = u32(4);
  if (ifd0 < 0 || ifd0 + 2 > tiff.length) return false;
  const count = u16(ifd0);
  for (let i = 0; i < count; i++) {
    const entryOff = ifd0 + 2 + i * 12;
    if (entryOff + 2 > tiff.length) break;
    if (u16(entryOff) === 0x8825) return true;
  }
  return false;
}
