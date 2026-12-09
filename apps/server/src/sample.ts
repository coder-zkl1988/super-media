// 手工拼出来的最小媒体文件，只给测试和假接口用。

function box(name: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set(Buffer.from(name, "latin1"), 4);
  out.set(body, 8);
  return out;
}

/** 一个只有文件头的 MP4：能被认出是视频、读得出时长，但里面没有画面，播放器放不了。 */
export function stubMp4(seconds: number): Uint8Array {
  const mvhd = new Uint8Array(100);
  new DataView(mvhd.buffer).setUint32(12, 1000);
  new DataView(mvhd.buffer).setUint32(16, Math.round(seconds * 1000));
  return Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0isom", "latin1")), box("moov", box("mvhd", mvhd))]);
}

/** 一段真的能播的单音 WAV。 */
export function toneWav(seconds: number, hz = 440): Uint8Array {
  const rate = 8000;
  const samples = Math.round(rate * seconds);
  const out = Buffer.alloc(44 + samples * 2);
  out.write("RIFF", 0, "latin1");
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write("WAVEfmt ", 8, "latin1");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "latin1");
  out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    // 开头和结尾各淡入淡出一小段，免得有“啪”的一声。
    const fade = Math.min(1, i / 400, (samples - i) / 400);
    out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 9000 * fade), 44 + i * 2);
  }
  return out;
}
