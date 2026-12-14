import fs from 'node:fs';
import zlib from 'node:zlib';

// Reading a .zip file (as made by Windows "Send to → Compressed folder",
// macOS "Compress", or any zip tool): its files' names and contents. Only
// stored and deflated files; no encryption or zip64. maxTotal caps what
// it will unpack.
export function readZip(file, { maxFiles = 500, maxTotal = 100 * 1024 * 1024 } = {}) {
  const buf = fs.readFileSync(file);
  // The end-of-central-directory record is in the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('That isn’t a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > maxFiles) throw new Error(`Too many files in the zip (${count})`);
  const files = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('The zip file is damaged');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? 'utf8' : 'latin1').replace(/\\/g, '/');
    const compressed = buf.readUInt32LE(p + 20);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new Error('The zip is password-protected');
    total += size;
    if (total > maxTotal) throw new Error('The zip unpacks too big');
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('The zip file is damaged');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compressed);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
    else throw new Error(`${name}: packed in a way this can’t read`);
    if (data.length !== size) throw new Error(`${name}: damaged in the zip`);
    files.push({ name, data });
  }
  return files;
}
