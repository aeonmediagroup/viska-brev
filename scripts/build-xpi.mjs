import { deflateRawSync } from "node:zlib";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

// Explicit allowlist of what ships in the XPI, relative to the repo root.
const INCLUDE = ["LICENSE", "NOTICE.md", "_locales", "background.js", "icons", "manifest.json", "options", "popup", "src", "vendor"];
const FIXED_TIME = new Date("2020-01-01T00:00:00Z");

const crcTable = Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  return crc >>> 0;
});
const crc32 = (data) => {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
};

async function filesBelow(directory, prefix = "") {
  const out = [];
  for (const name of (await readdir(directory)).sort()) {
    if (name === ".DS_Store") continue;
    const absolute = path.join(directory, name);
    const relative = path.posix.join(prefix, name);
    const info = await stat(absolute);
    if (info.isDirectory()) out.push(...await filesBelow(absolute, relative));
    else out.push({ absolute, relative });
  }
  return out;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate()
  };
}

async function zip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  const stamp = dosDateTime(FIXED_TIME);
  for (const entry of entries) {
    const name = Buffer.from(entry.relative);
    const data = await readFile(entry.absolute);
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6);
    head.writeUInt16LE(8, 8); head.writeUInt16LE(stamp.time, 10); head.writeUInt16LE(stamp.date, 12);
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(compressed.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(name.length, 26);
    local.push(head, name, compressed);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(0x0314, 4); record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x800, 8); record.writeUInt16LE(8, 10); record.writeUInt16LE(stamp.time, 12);
    record.writeUInt16LE(stamp.date, 14); record.writeUInt32LE(crc, 16); record.writeUInt32LE(compressed.length, 20);
    record.writeUInt32LE(data.length, 24); record.writeUInt16LE(name.length, 28); record.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += head.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
if (!/^0\.[45]\.\d+$/.test(manifest.version) || manifest.browser_specific_settings?.gecko?.strict_min_version !== "128.0") {
  throw new Error("Viska Brev manifest must be a 0.4.x or 0.5.x release and require Thunderbird 128.0");
}
const entries = [];
for (const name of INCLUDE) {
  const info = await stat(name);
  if (info.isDirectory()) entries.push(...await filesBelow(name, name));
  else entries.push({ absolute: name, relative: name });
}
entries.sort((a, b) => (a.relative < b.relative ? -1 : 1));
const output = `dist/viska-brev-${manifest.version}.xpi`;
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await writeFile(output, await zip(entries));
console.log(`Built deterministic ${output}`);
