/**
 * 找节拍。输入是一段单声道的声音采样，输出是每分钟多少拍、第一拍在第几秒。
 *
 * 做法是最朴素的那种：每 10 毫秒算一次音量，看音量突然变大的地方（起音），
 * 再找“隔多久重复一次”最明显的那个间隔。对鼓点清楚的音乐管用；
 * 对没有明显节奏的音乐（氛围、古典的慢板）会给出一个不可靠的数，所以同时返回一个把握有多大的分数。
 */

export interface Beats {
  bpm: number;
  /** 第一拍在素材的第几秒。 */
  first: number;
  /** 0 到 1。低于 0.15 基本就是没找到。 */
  confidence: number;
}

const HOP = 0.01;

/** samples 是 −1 到 1 之间的采样（或者 16 位整数，会自动归一），rate 是每秒多少个。 */
export function findBeats(samples: ArrayLike<number>, rate: number): Beats | null {
  const hop = Math.max(1, Math.round(rate * HOP));
  const frames = Math.floor(samples.length / hop);
  if (frames < 300) return null; // 不到 3 秒，没法谈节奏。
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) peak = Math.max(peak, Math.abs(samples[i]!));
  if (peak === 0) return null;
  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f += 1) {
    let sum = 0;
    for (let i = f * hop; i < (f + 1) * hop; i += 1) sum += (samples[i]! / peak) ** 2;
    energy[f] = Math.sqrt(sum / hop);
  }
  // 起音强度：音量比上一刻大了多少，变小的不算。
  const onset = new Float32Array(frames);
  let total = 0;
  for (let f = 1; f < frames; f += 1) {
    onset[f] = Math.max(0, energy[f]! - energy[f - 1]!);
    total += onset[f]!;
  }
  if (total < 1e-6) return null;
  // 音量几乎不变的声音（一个长音、底噪）也会算出细小的起伏，那不是节拍：最大的一下起音至少得有平均音量的三成。
  let loud = 0;
  let sharpest = 0;
  for (let f = 0; f < frames; f += 1) {
    loud += energy[f]!;
    sharpest = Math.max(sharpest, onset[f]!);
  }
  if (sharpest < (loud / frames) * 0.3) return null;
  const mean = total / frames;
  for (let f = 0; f < frames; f += 1) onset[f] = onset[f]! - mean;

  // 60 到 180 拍每分钟之间，哪个间隔自己和自己最像。
  const score = (lag: number) => {
    let sum = 0;
    for (let f = lag; f < frames; f += 1) sum += onset[f]! * onset[f - lag]!;
    return sum / (frames - lag);
  };
  const zero = score(0);
  if (zero <= 0) return null;
  let best = { lag: 0, value: -Infinity };
  for (let lag = Math.round(60 / 180 / HOP); lag <= Math.round(60 / 60 / HOP); lag += 1) {
    const value = score(lag);
    if (value > best.value) best = { lag, value };
  }
  if (best.lag === 0) return null;
  // 一串等距的鼓点，间隔一拍和间隔两拍几乎一样像，压缩过的声音（AAC）常常让两拍那个略高一点，
  // 结果报成一半的速度。一半的间隔也差不多一样像（八成五以上）时，取快的那个。
  for (let half = Math.round(best.lag / 2); half >= Math.round(60 / 180 / HOP) && score(half) >= best.value * 0.85; half = Math.round(half / 2)) best = { lag: half, value: score(half) };
  // 第一拍落在哪：把起音按这个间隔叠起来，叠得最高的那个位置。
  let phase = 0;
  let top = -Infinity;
  for (let p = 0; p < best.lag; p += 1) {
    let sum = 0;
    for (let f = p; f < frames; f += best.lag) sum += onset[f]!;
    if (sum > top) [top, phase] = [sum, p];
  }
  return { bpm: Math.round((60 / (best.lag * HOP)) * 10) / 10, first: Math.round(phase * HOP * 1000) / 1000, confidence: Math.round(Math.max(0, Math.min(1, best.value / zero)) * 100) / 100 };
}
