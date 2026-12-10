/**
 * 蒙版跟踪：在一串缩小过的灰度帧里，跟着第一帧上选中的那一小块走。
 *
 * 做法是最简单的模板匹配：第一帧上以起点为中心取一块当模板，后面每一帧在上一帧的位置附近找最像的一块
 * （先减掉各自的平均亮度再比，光线慢慢变也认得出）。模板每帧跟着找到的那块慢慢更新，能跟住慢慢转身、慢慢变大变小的东西。
 *
 * 跟不住的情况：被挡住、出画、动得太快（一帧走出搜索范围）、和背景长得很像、那块本来就是平的没有纹理。
 * 找到的那块和模板差太多就算跟丢了，停在那里，不瞎猜。
 */

export interface TrackResult {
  /** 每一帧中心的位置，按画面比例（0 到 1）。跟丢以后的帧没有。 */
  points: Array<{ x: number; y: number }>;
  /** 第几帧跟丢的。没丢就没有。 */
  lostAt?: number;
  /** 起点那块太平，没有能跟的东西。 */
  flat?: boolean;
}

/**
 * frames：每帧 w×h 个灰度值。start：起点（画面比例）。size：要跟的那块大概多大（占画面短边的比例）。
 */
export function trackPoint(frames: Uint8Array[], w: number, h: number, start: { x: number; y: number }, size: number): TrackResult {
  if (frames.length === 0) return { points: [] };
  const r = Math.max(5, Math.min(20, Math.round((size * Math.min(w, h)) / 4)));
  const side = 2 * r + 1;
  const reach = Math.max(8, r);
  const clampX = (x: number) => Math.min(w - 1 - r, Math.max(r, Math.round(x)));
  const clampY = (y: number) => Math.min(h - 1 - r, Math.max(r, Math.round(y)));
  if (w < side + 2 || h < side + 2) return { points: [], flat: true };

  const patch = (f: Uint8Array, cx: number, cy: number): Float32Array => {
    const out = new Float32Array(side * side);
    let sum = 0;
    for (let dy = -r, i = 0; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1, i += 1) sum += out[i] = f[(cy + dy) * w + cx + dx]!;
    const mean = sum / out.length;
    for (let i = 0; i < out.length; i += 1) out[i]! -= mean;
    return out;
  };
  // 两块之间差多少：减掉各自平均亮度后，每个点差的绝对值的平均。
  const cost = (f: Uint8Array, cx: number, cy: number, t: Float32Array): number => {
    let sum = 0;
    for (let dy = -r; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1) sum += f[(cy + dy) * w + cx + dx]!;
    const mean = sum / t.length;
    let diff = 0;
    for (let dy = -r, i = 0; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1, i += 1) diff += Math.abs(f[(cy + dy) * w + cx + dx]! - mean - t[i]!);
    return diff / t.length;
  };

  let x = clampX(start.x * w);
  let y = clampY(start.y * h);
  let template = patch(frames[0]!, x, y);
  // 这块自己有多少起伏。太平的没法跟。
  const contrast = template.reduce((a, v) => a + Math.abs(v), 0) / template.length;
  if (contrast < 4) return { points: [{ x: start.x, y: start.y }], flat: true };

  const points = [{ x: x / w, y: y / h }];
  for (let k = 1; k < frames.length; k += 1) {
    const f = frames[k]!;
    let best = { c: Infinity, x, y };
    // 先隔一个点粗找（从偶数格起，这样“没动”那一格一定在里面），再在最好的那个周围细找。
    const from = -reach + (reach % 2);
    for (let dy = from; dy <= reach; dy += 2) for (let dx = from; dx <= reach; dx += 2) {
      const cx = clampX(x + dx);
      const cy = clampY(y + dy);
      const c = cost(f, cx, cy, template);
      if (c < best.c) best = { c, x: cx, y: cy };
    }
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const cx = clampX(best.x + dx);
      const cy = clampY(best.y + dy);
      const c = cost(f, cx, cy, template);
      if (c < best.c) best = { c, x: cx, y: cy };
    }
    if (best.c > contrast * 0.75) return { points, lostAt: k };
    x = best.x;
    y = best.y;
    points.push({ x: x / w, y: y / h });
    const seen = patch(f, x, y);
    for (let i = 0; i < template.length; i += 1) template[i] = template[i]! * 0.85 + seen[i]! * 0.15;
  }
  return { points };
}

/**
 * 把跟踪出来的一串位置精简成关键帧：两帧之间按直线走、偏差不超过 tol（画面的比例）的点都去掉。
 * 走直线的东西只剩头尾两帧，拐弯的地方留下来。
 */
export function simplifyPath(points: Array<{ t: number; x: number; y: number }>, tol = 0.004): Array<{ t: number; x: number; y: number }> {
  if (points.length <= 2) return points.slice();
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const [a, b] = [points[i]!, points[j]!];
    let worst = -1;
    let at = -1;
    for (let k = i + 1; k < j; k += 1) {
      const p = points[k]!;
      const u = b.t === a.t ? 0 : (p.t - a.t) / (b.t - a.t);
      const off = Math.max(Math.abs(p.x - (a.x + (b.x - a.x) * u)), Math.abs(p.y - (a.y + (b.y - a.y) * u)));
      if (off > worst) [worst, at] = [off, k];
    }
    if (worst > tol) {
      keep[at] = true;
      stack.push([i, at], [at, j]);
    }
  }
  return points.filter((_, k) => keep[k]);
}
