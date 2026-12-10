import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

/**
 * 最简单的 zip：够用来把一个项目打成一个文件、再读回来。
 * 文字类的文件压缩（deflate），图片视频本来就压过了，原样存（store）。
 * 不支持 zip64，所以整个包要小于 4GB；调用的地方另有更小的上限。
 */
export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1; // 1980-01-01：不记真实时间，同样的内容打出来的包一样。

export function writeZip(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength);
    const squeeze = /\.(json|txt|md|srt|svg)$/i.test(entry.name);
    const body = squeeze ? deflateRawSync(raw) : raw;
    const method = squeeze ? 8 : 0;
    const crc = crc32(raw) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // 文件名是 UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(method, 10);
    head.writeUInt16LE(DOS_TIME, 12);
    head.writeUInt16LE(DOS_DATE, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(body.length, 20);
    head.writeUInt32LE(raw.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(head, name);
    offset += local.length + name.length + body.length;
    if (offset > 0xffffffff) throw new Error("包太大了，超过了 4GB。");
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

/** 读 zip。文件名带“..”、以“/”“\\”或盘符开头的、压缩方式不认识的、校验对不上的，都当成坏包。 */
export function readZip(bytes: Buffer, limits = { entries: 20_000, total: 2_000_000_000 }): ZipEntry[] {
  const from = Math.max(0, bytes.length - 65_557);
  let end = -1;
  for (let i = bytes.length - 22; i >= from; i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("这不是一个 zip 包。");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  if (count > limits.entries) throw new Error("包里的文件太多了。");
  const out: ZipEntry[] = [];
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw new Error("zip 包的目录坏了。");
    const method = bytes.readUInt16LE(at + 10);
    const crc = bytes.readUInt32LE(at + 16);
    const packed = bytes.readUInt32LE(at + 20);
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extra = bytes.readUInt16LE(at + 30);
    const comment = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extra + comment;
    if (!name || /^[\\/]|^[A-Za-z]:/.test(name) || name.split(/[\\/]/).includes("..")) throw new Error(`包里有不安全的文件名：${name}`);
    if (name.endsWith("/")) continue;
    if (local + 30 > bytes.length || bytes.readUInt32LE(local) !== 0x04034b50) throw new Error("zip 包里的文件头坏了。");
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const body = bytes.subarray(start, start + packed);
    if (body.length !== packed) throw new Error("zip 包不完整。");
    total += size;
    if (total > limits.total) throw new Error("包解开以后太大了。");
    let data: Buffer;
    if (method === 0) data = body;
    else if (method === 8) data = inflateRawSync(body, { maxOutputLength: size + 1 });
    else throw new Error(`包里的 ${name} 用了不认识的压缩方式。`);
    if (data.length !== size || (crc32(data) >>> 0) !== crc) throw new Error(`包里的 ${name} 校验不对，可能传坏了。`);
    out.push({ name, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) });
  }
  return out;
}
