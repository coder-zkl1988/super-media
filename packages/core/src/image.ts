/** 生成结果的技术检查：文件是不是一张完整的图、尺寸和比例对不对。 */

export interface ImageInfo {
  format: "png" | "jpeg" | "webp" | "gif";
  width: number;
  height: number;
}

/** 从文件头读出格式和尺寸，不解码像素。认不出来返回 null。 */
export function readImageInfo(bytes: Uint8Array): ImageInfo | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    return { format: "png", width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { format: "gif", width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (bytes.length >= 30 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return readWebp(bytes, view);
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return readJpeg(bytes, view);
  }
  return null;
}

function readWebp(bytes: Uint8Array, view: DataView): ImageInfo | null {
  const chunk = ascii(bytes, 12, 4);
  if (chunk === "VP8X") {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return { format: "webp", width, height };
  }
  if (chunk === "VP8 ") {
    return { format: "webp", width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (chunk === "VP8L") {
    const bits = view.getUint32(21, true);
    return { format: "webp", width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function readJpeg(bytes: Uint8Array, view: DataView): ImageInfo | null {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    // SOF0 到 SOF15 里带尺寸，其中 C4、C8、CC 不是帧头。
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { format: "jpeg", height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
    }
    offset += 2 + view.getUint16(offset + 2);
  }
  return null;
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

/**
 * 对照期望的比例检查一张图。返回的是给用户看的问题描述，空数组表示没发现问题。
 * 这里只做不需要“看懂画面”的检查；画面内容对不对，要等能看图的模型来审（后续阶段）。
 */
export function checkImage(bytes: Uint8Array, expectedRatio: string): { info: ImageInfo | null; issues: string[] } {
  const info = readImageInfo(bytes);
  if (!info) return { info: null, issues: ["文件不是能识别的图片格式，可能没生成完整"] };
  const issues: string[] = [];
  if (info.width < 256 || info.height < 256) issues.push(`尺寸只有 ${info.width} × ${info.height}，太小`);
  const want = parseRatio(expectedRatio);
  if (want !== null) {
    const got = info.width / info.height;
    if (Math.abs(got - want) / want > 0.08) {
      issues.push(`要的是 ${expectedRatio}，实际是 ${info.width} × ${info.height}，比例不一致`);
    }
  }
  return { info, issues };
}

export function parseRatio(ratio: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)$/.exec(ratio.trim());
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return w > 0 && h > 0 ? w / h : null;
}

/** 兼容接口最通用的三种尺寸。模型记录里没声明尺寸时用这一组。 */
const STANDARD_SIZES = ["1024x1024", "1536x1024", "1024x1536"];

/**
 * 按比例挑一个接口接受的尺寸：在模型声明的尺寸（没有就用通用三种）里，
 * 选比例最接近的。接口不保证有用户要的精确比例，差多少由 checkImage 事后报告。
 */
export function sizeForRatio(ratio: string, sizes?: string[]): string {
  const want = parseRatio(ratio) ?? 1;
  const pool = sizes?.length ? sizes : STANDARD_SIZES;
  let best = pool[0]!;
  let bestGap = Infinity;
  for (const size of pool) {
    const r = parseRatio(size);
    if (r === null) continue;
    const gap = Math.abs(Math.log(r / want));
    if (gap < bestGap) {
      best = size;
      bestGap = gap;
    }
  }
  return best;
}
