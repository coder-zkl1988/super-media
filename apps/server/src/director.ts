import { randomUUID } from "node:crypto";
import {
  STAGES,
  StoryError,
  assembleSystemPrompt,
  estimateCost,
  extractJson,
  narrationOf,
  proposalMessage,
  readConcepts,
  readResearch,
  readScriptText,
  referenceBrief,
  researchMessage,
  scriptMessage,
  selectModel,
  type Concept,
  type LogEntry,
  type ModelRecord,
  type Production,
  type Script,
  type Skill,
  type StageId,
} from "@super-media/core";
import { ApiError, chat } from "./openai";
import type { Store } from "./store";
import type { StoryManager } from "./story";
import { RequestError, type TaskManager } from "./tasks";
import type { TimelineManager } from "./timeline";

const id = () => randomUUID().slice(0, 8);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const yuan = (n: number | null) => (n === null ? "算不出来" : `¥${n.toFixed(2)}`);

/** 用户让停下了。用来从一长串步骤的中间退出来。 */
class Stopped extends Error {}

/**
 * 导演模式：把一次制作按 研究 → 提案 → 脚本 → 素材 → 剪辑 → 合成 往前推。
 *
 * 三处一定停下来等人：选方案、过脚本、认花费。其余的自己往下走。
 * 脚本、镜头表、时间线、导出用的都是前面几个阶段已经有的那一套，导演只是替人按顺序点了一遍，
 * 所以中途随时可以去“分镜”“剪辑”里手动改，改完回来接着走。
 */
export class DirectorManager {
  private abort = new AbortController();

  constructor(
    private store: Store,
    private tasks: TaskManager,
    private story: StoryManager,
    private timelines: TimelineManager,
    private skills: () => Skill[],
  ) {
    // 上次没走完就被关掉的：停在原地，让用户点“接着做”。出过的图和配音都还在，不会重新花钱。
    for (const p of store.data.productions) {
      if (p.status === "working") {
        p.status = "failed";
        p.step = undefined;
        p.error = { message: "程序在这一步中途被关掉了。点“接着做”从这一步继续，已经出好的素材不会重新出。" };
      }
    }
  }

  dispose(): void {
    this.abort.abort();
  }

  find(productionId: string): Production {
    const production = this.store.data.productions.find((p) => p.id === productionId);
    if (!production) throw new RequestError("找不到这次制作。");
    return production;
  }

  create(input: { projectId: string; brief: string; seconds: number; ratio: string; voice: string; reference?: { id: string; approach: string } }): Production {
    const brief = input.brief.trim().slice(0, 1000);
    if (!this.store.data.projects.some((p) => p.id === input.projectId)) throw new RequestError("找不到这个项目。");
    if (brief.length < 4) throw new RequestError("用一句话说说想做什么片子。");
    if (!Number.isFinite(input.seconds) || input.seconds < 10 || input.seconds > 300) throw new RequestError("成片长度在 10 秒到 5 分钟之间。");
    if (!/^\d+:\d+$/.test(input.ratio)) throw new RequestError("画幅写成 16:9 这样。");
    if (!this.chatModel()) throw new RequestError("导演模式需要一个对话模型。去“设置 · 模型与接口”接一个。");
    if (input.reference && !this.store.data.references.find((r) => r.id === input.reference!.id)?.report?.approaches.some((a) => a.id === input.reference!.approach)) throw new RequestError("找不到选的那个参考做法。");
    const now = new Date().toISOString();
    const production: Production = { id: id(), projectId: input.projectId, brief, seconds: Math.round(input.seconds), ratio: input.ratio, voice: input.voice.trim().slice(0, 80), reference: input.reference, stage: "research", status: "working", taskIds: [], log: [], createdAt: now, updatedAt: now };
    this.store.data.productions.unshift(production);
    this.note(production, "decision", `开始制作：${brief}（${production.seconds} 秒，${production.ratio}${production.voice ? "，带旁白" : "，不要旁白"}）`);
    this.go(production);
    return production;
  }

  /** 用户在停下来的地方拍板。 */
  decide(productionId: string, input: Record<string, unknown>): Production {
    const p = this.find(productionId);
    if (p.status !== "waiting" || !p.waiting) throw new RequestError("现在没有在等你定的事。");
    const redo = typeof input.redo === "string" ? input.redo.trim().slice(0, 500) : "";
    if (p.waiting.kind === "concept") {
      if (redo) {
        this.note(p, "decision", `三个方案都不要，重新出。理由：${redo}`);
        p.concepts = undefined;
        this.go(p, redo);
        return p;
      }
      const concept = p.concepts?.find((c) => c.id === input.conceptId);
      if (!concept) throw new RequestError("选一个方案，或者说说哪里不满意让它重出。");
      p.conceptId = concept.id;
      p.stage = "script";
      this.note(p, "decision", `选了方案“${concept.title}”（估价 ${yuan(concept.estimate)}）`);
      this.go(p);
    } else if (p.waiting.kind === "script") {
      if (redo) {
        this.note(p, "decision", `脚本重写。理由：${redo}`);
        if (p.scriptId) this.story.remove(p.scriptId);
        p.scriptId = undefined;
        this.go(p, redo);
        return p;
      }
      if (input.approve !== true) throw new RequestError("点通过，或者说说哪里不满意让它重写。");
      const script = this.story.find(p.scriptId!);
      p.stage = "assets";
      this.note(p, "decision", `脚本通过：${script.scenes.length} 场，${script.shots.length} 个镜头`);
      this.go(p);
    } else {
      if (input.approve !== true) throw new RequestError("点同意才会开始花钱。不想做了就点停下。");
      this.note(p, "decision", `同意花费：估价 ${yuan(p.waiting.estimate)}`);
      this.go(p, "approved");
    }
    return p;
  }

  stop(productionId: string): Production {
    const p = this.find(productionId);
    if (p.status === "done" || p.status === "stopped") throw new RequestError("这次制作已经停了。");
    p.status = "stopped";
    p.step = undefined;
    p.waiting = undefined;
    this.note(p, "decision", "停下了。已经做出来的脚本、素材和时间线都留着。");
    return p;
  }

  /** 出错或者停下之后，从当前这一步接着做。 */
  resume(productionId: string): Production {
    const p = this.find(productionId);
    if (p.status !== "failed" && p.status !== "stopped") throw new RequestError("只有出错或者停下的制作才需要接着做。");
    this.note(p, "decision", `从“${STAGES.find((s) => s.id === p.stage)!.label}”接着做`);
    this.go(p);
    return p;
  }

  remove(productionId: string): void {
    const p = this.find(productionId);
    if (p.status === "working") throw new RequestError("还在做，先停下。");
    this.store.data.productions = this.store.data.productions.filter((x) => x !== p);
    this.changed(p);
  }

  /** 这次制作到现在实际花了多少。 */
  spent(p: Production): number {
    return Math.round(this.tasks.tasks.filter((t) => p.taskIds.includes(t.id)).reduce((sum, t) => sum + (t.cost ?? 0), 0) * 100) / 100;
  }

  // ---- 内部 ----

  private changed(p: Production): void {
    p.updatedAt = new Date().toISOString();
    this.store.save();
    this.tasks.emit("change");
  }

  private note(p: Production, kind: LogEntry["kind"], text: string): void {
    p.log.push({ at: new Date().toISOString(), stage: p.stage, kind, text });
    if (p.log.length > 300) p.log.splice(0, p.log.length - 300);
    this.changed(p);
  }

  private step(p: Production, text: string): void {
    this.alive(p);
    p.step = text;
    this.changed(p);
  }

  /** 用户点了停下，或者这次制作被删了，就从正在做的事里退出来。 */
  private alive(p: Production): void {
    if (p.status !== "working" || !this.store.data.productions.includes(p) || this.abort.signal.aborted) throw new Stopped();
  }

  private chatModel(): { model: ModelRecord; endpoint: { baseUrl: string; apiKey: string } } | null {
    const { models, settings, providers } = this.store.data;
    const model = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat }).chosen?.model;
    const provider = model && providers.find((x) => x.id === model.providerId);
    const apiKey = model && this.store.key(model.providerId);
    return model && provider && apiKey ? { model, endpoint: { baseUrl: provider.baseUrl, apiKey } } : null;
  }

  private async ask(task: string, message: string): Promise<unknown> {
    const picked = this.chatModel();
    if (!picked) throw new RequestError("导演模式需要一个对话模型。去“设置 · 模型与接口”接一个。");
    const system = assembleSystemPrompt({ models: this.store.data.models, skills: this.skills(), task });
    const answer = (await chat(picked.endpoint, picked.model.name, [{ role: "system", content: system }, { role: "user", content: message }], { timeoutMs: 180_000 })).text;
    try {
      return extractJson(answer);
    } catch (error) {
      throw error instanceof StoryError ? new StoryError(error.message, answer.slice(0, 2000)) : error;
    }
  }

  /** 按镜头数估一下要花多少：每个镜头一张图，加上旁白的字数。用的是用户在模型上填的单价。 */
  estimate(shots: number, narrationChars: number, voice: string): { amount: number | null; lines: string[] } {
    const { models, settings } = this.store.data;
    const image = selectModel(models, { category: "image", mode: "text-to-image", preference: settings.preference.image }).chosen?.model;
    const speech = voice ? selectModel(models, { category: "speech", mode: "tts", preference: settings.preference.speech }).chosen?.model : undefined;
    const lines: string[] = [];
    let amount: number | null = 0;
    if (!image) {
      lines.push("没有能出图的模型，画面出不了。");
      amount = null;
    } else {
      const cost = estimateCost(image, shots);
      lines.push(`${shots} 张画面，用 ${image.name}：${cost.amount === null ? "这个模型没填单价，算不出来" : yuan(cost.amount)}`);
      amount = cost.amount === null ? null : amount + cost.amount;
    }
    if (voice) {
      if (!speech) lines.push("没有能配音的模型，这条片子不会有旁白。");
      else {
        const cost = estimateCost(speech, narrationChars / 1000);
        lines.push(`大约 ${narrationChars} 个字的旁白，用 ${speech.name}：${cost.amount === null ? "这个模型没填单价，算不出来" : yuan(cost.amount)}`);
        amount = amount === null || cost.amount === null ? null : amount + cost.amount;
      }
    }
    return { amount: amount === null ? null : Math.round(amount * 100) / 100, lines };
  }

  private go(p: Production, hint?: string): void {
    p.status = "working";
    p.waiting = undefined;
    p.error = undefined;
    this.changed(p);
    void this.run(p, hint)
      .catch((error: unknown) => {
        if (error instanceof Stopped) return;
        p.status = "failed";
        p.error = error instanceof StoryError || error instanceof ApiError ? { message: error.message, raw: error.raw } : { message: error instanceof Error ? error.message : String(error) };
        this.note(p, "problem", p.error.message);
      })
      .finally(() => {
        p.step = undefined;
        if (this.store.data.productions.includes(p) && !this.abort.signal.aborted) this.changed(p);
      });
  }

  private wait(p: Production, waiting: NonNullable<Production["waiting"]>): void {
    p.status = "waiting";
    p.waiting = waiting;
    p.step = undefined;
    this.changed(p);
  }

  private async run(p: Production, hint?: string): Promise<void> {
    if (p.stage === "research") {
      this.step(p, "正在做前期研究");
      const ref = p.reference && this.store.data.references.find((r) => r.id === p.reference!.id);
      const approach = ref?.report?.approaches.find((a) => a.id === p.reference!.approach);
      p.research = readResearch(await this.ask("给一条视频做前期研究", researchMessage(p.brief, p.seconds, ref && approach ? referenceBrief(ref, approach) : undefined)));
      this.alive(p);
      this.note(p, "auto", `研究完了：给${p.research.audience}看，${p.research.points.length} 个要点，${p.research.angles.length} 个角度。没有联网，只用了模型自己知道的${p.research.unsure.length ? `；有 ${p.research.unsure.length} 处它拿不准，需要你核实` : ""}。`);
      p.stage = "proposal";
    }

    if (p.stage === "proposal") {
      this.step(p, "正在出方案");
      const concepts = readConcepts(await this.ask("给一条视频出三个方案", proposalMessage(p.brief, p.seconds, p.research!, hint)), id);
      this.alive(p);
      // 估价是程序按镜头数和单价算的，不听模型报的数。旁白按每秒 4 个字估。
      p.concepts = concepts.map((c): Concept => {
        const e = this.estimate(c.shots, p.voice ? p.seconds * 4 : 0, p.voice);
        return { ...c, estimate: e.amount, estimateBasis: e.lines.join("；") };
      });
      this.note(p, "auto", `出了 ${p.concepts.length} 个方案：${p.concepts.map((c) => `“${c.title}”${yuan(c.estimate)}`).join("、")}。等你选。`);
      return this.wait(p, { kind: "concept" });
    }

    if (p.stage === "script") {
      const concept = p.concepts!.find((c) => c.id === p.conceptId)!;
      if (!p.scriptId) {
        this.step(p, "正在写稿子");
        const written = readScriptText(await this.ask("给一条视频写旁白稿", scriptMessage(p.brief, p.seconds, p.research!, concept, hint)));
        this.alive(p);
        const script = this.story.create(p.projectId, written.title, written.text);
        this.story.update(script.id, { ratio: p.ratio });
        p.scriptId = script.id;
        this.changed(p);
      }
      const script = this.story.find(p.scriptId);
      if (script.scenes.length === 0) {
        this.step(p, "正在划场");
        this.story.divide(script.id);
        await this.idle(p, script);
        if (script.scenes.length === 0) throw new StoryError(script.error?.message ?? "划场没有成功。", script.error?.raw);
      }
      for (const scene of script.scenes) {
        if (script.shots.some((s) => s.sceneId === scene.id)) continue;
        this.step(p, `正在给“${scene.title}”拆镜头`);
        this.story.planShots(script.id, scene.id);
        await this.idle(p, script);
        if (!script.shots.some((s) => s.sceneId === scene.id)) throw new StoryError(script.error?.message ?? `“${scene.title}”没有拆出镜头。`, script.error?.raw);
      }
      const total = script.shots.reduce((sum, s) => sum + s.seconds, 0);
      this.note(p, "auto", `脚本好了：“${script.title}”，${script.scenes.length} 场，${script.shots.length} 个镜头，镜头加起来 ${total} 秒（要的是 ${p.seconds} 秒）。等你过目，可以去“分镜”里直接改。`);
      return this.wait(p, { kind: "script" });
    }

    if (p.stage === "assets") {
      const script = this.story.find(p.scriptId!);
      if (script.shots.length === 0) throw new RequestError("镜头表是空的。去“分镜”里把镜头加回来，再接着做。");
      const lines = new Map(script.shots.map((s) => [s.id, narrationOf(s.line)] as const));
      const pending = script.shots.filter((s) => !this.output(s.keyframeTaskId));
      const toSpeak = p.voice ? script.shots.filter((s) => lines.get(s.id) && !this.output(p.narration?.[s.id])) : [];
      if (hint !== "approved" && (pending.length > 0 || toSpeak.length > 0)) {
        // 报价按现在的镜头表算：用户过脚本的时候可能加过、删过镜头。
        const e = this.estimate(pending.length, toSpeak.reduce((n, s) => n + lines.get(s.id)!.length, 0), toSpeak.length ? p.voice : "");
        const done = script.shots.length - pending.length;
        return this.wait(p, { kind: "spend", estimate: e.amount, lines: [...e.lines, ...(done ? [`另有 ${done} 个镜头已经有画面了，不重新出。`] : []), "这是估价。实际花费以任务中心里每个任务的记录为准。"] });
      }
      this.step(p, `正在出 ${pending.length} 张画面${toSpeak.length ? `和 ${toSpeak.length} 段旁白` : ""}`);
      const started: string[] = [];
      if (pending.length) {
        const result = this.story.keyframes(script.id, pending.map((s) => s.id));
        for (const skip of result.skipped) this.note(p, "problem", `镜头“${script.shots.find((s) => s.id === skip.shotId)?.description.slice(0, 16)}”没发出去：${skip.reason}`);
        started.push(...pending.flatMap((s) => this.story.find(script.id).shots.find((x) => x.id === s.id)?.keyframeTaskId ?? []));
      }
      p.narration ??= {};
      let speechProblem = "";
      for (const shot of toSpeak) {
        try {
          const task = this.tasks.createSpeech({ prompt: lines.get(shot.id)!, ratio: "1:1", count: 1, modelId: "auto", rewrite: false, speech: { voice: p.voice, speed: 1 } }, { projectId: p.projectId });
          p.narration[shot.id] = task.id;
          started.push(task.id);
        } catch (error) {
          if (!(error instanceof RequestError)) throw error;
          speechProblem = error.message;
          break;
        }
      }
      if (speechProblem) this.note(p, "problem", `旁白没配成，这条片子先不带旁白：${speechProblem}`);
      p.taskIds = [...new Set([...p.taskIds, ...started])];
      this.changed(p);
      const before = this.spent(p);
      // 有的任务可能因为超过单次上限停在“等你确认”，那就得等用户去任务中心点。
      const held = () => started.filter((t) => this.tasks.tasks.find((x) => x.id === t)?.status === "awaiting_approval").length;
      const watch = setInterval(() => {
        const n = held();
        const text = n ? `有 ${n} 个任务超过了单次花费上限，在任务中心等你确认` : `正在出 ${pending.length} 张画面${toSpeak.length ? `和 ${toSpeak.length} 段旁白` : ""}`;
        if (p.status === "working" && p.step !== text) {
          p.step = text;
          this.changed(p);
        }
      }, 500);
      try {
        await Promise.all(started.map((t) => this.tasks.wait(t, this.abort.signal, 60 * 60_000).catch(() => null)));
      } finally {
        clearInterval(watch);
      }
      this.alive(p);
      const made = script.shots.filter((s) => this.output(s.keyframeTaskId)).length;
      const failed = started.filter((t) => this.tasks.tasks.find((x) => x.id === t)?.status !== "succeeded").length;
      this.note(p, "cost", `素材出完了：${made} / ${script.shots.length} 个镜头有画面${failed ? `，${failed} 个任务没成功（原因在任务中心）` : ""}。这一步花了 ${yuan(Math.round((this.spent(p) - before) * 100) / 100)}，这次制作累计 ${yuan(this.spent(p))}。`);
      if (made === 0) throw new RequestError("一张画面都没出来。去任务中心看看失败的原因，处理好了再接着做。");
      p.stage = "edit";
    }

    if (p.stage === "edit") {
      this.step(p, "正在排时间线");
      const script = this.story.find(p.scriptId!);
      const timeline = this.timelines.create(p.projectId, script.title, script.ratio);
      const ops: unknown[] = [];
      let at = 0;
      let skipped = 0;
      for (const [i, shot] of script.shots.entries()) {
        const still = this.output(shot.keyframeTaskId);
        if (!still) {
          skipped += 1;
          continue;
        }
        const voice = this.output(p.narration?.[shot.id]);
        const spoken = voice ? (voice.seconds ?? (await this.timelines.probe(voice.url).catch(() => null))?.seconds ?? null) : null;
        // 画面至少撑到旁白念完，后面留一口气。
        const duration = Math.round(Math.max(shot.seconds, spoken ? spoken + 0.4 : 0) * 100) / 100;
        const clipId = `clip-${id()}`;
        const name = `${String(i + 1).padStart(2, "0")} ${shot.description.slice(0, 12)}`;
        ops.push({ type: "add_clip", kind: "image", id: clipId, src: still.url, name, trackId: "v1", start: at, duration });
        // 静态的图加一点缓慢的推近，不然像幻灯片。单数镜头推近，双数拉远，免得一个节奏走到底。
        const [from, to] = i % 2 === 0 ? [1, 1.08] : [1.08, 1];
        ops.push({ type: "set_key", id: clipId, prop: "scale", t: 0, v: from }, { type: "set_key", id: clipId, prop: "scale", t: duration, v: to });
        if (voice && spoken) ops.push({ type: "add_clip", kind: "audio", src: voice.url, name: `旁白 ${i + 1}`, trackId: "a1", start: Math.round((at + 0.2) * 100) / 100, sourceDuration: spoken });
        at = Math.round((at + duration) * 100) / 100;
      }
      this.timelines.apply(timeline.id, ops);
      p.timelineId = timeline.id;
      this.note(p, "auto", `时间线排好了：${script.shots.length - skipped} 个镜头，一共 ${at} 秒${skipped ? `；有 ${skipped} 个镜头没有画面，跳过了` : ""}。画面带缓慢的推拉，旁白对齐每个镜头的开头。`);
      p.stage = "compose";
    }

    if (p.stage === "compose") {
      if (!this.timelines.ffmpeg.available) {
        this.note(p, "problem", "这台电脑上没有 ffmpeg，没法导出成片。时间线已经排好了，装上 ffmpeg 后去“剪辑”里导出。");
        p.status = "done";
        return;
      }
      this.step(p, "正在导出成片");
      const record = this.timelines.startExport(p.timelineId!, 1080);
      p.exportId = record.id;
      this.changed(p);
      while (record.status === "running" || record.status === "queued") {
        await sleep(200);
        if (p.status !== "working") {
          this.timelines.cancelExport(record.id);
          throw new Stopped();
        }
      }
      if (record.status !== "succeeded") throw new ApiError(record.error?.message ?? "导出被取消了。", null, record.error?.raw);
      const problems = record.check?.problems ?? [];
      this.note(p, problems.length ? "problem" : "auto", `成片导出来了：${record.width}×${record.height}，${record.check?.seconds ?? record.duration} 秒。${problems.length ? `读回文件核对时有 ${problems.length} 处对不上：${problems.join("；")}` : "读回文件核对过，都对得上。"}这次制作一共花了 ${yuan(this.spent(p))}。`);
      p.status = "done";
    }
  }

  /** 等剧本那边后台的活干完。 */
  private async idle(p: Production, script: Script): Promise<void> {
    while (script.working) {
      await sleep(40);
      this.alive(p);
    }
  }

  /** 一个任务选定的那个结果。任务没成功就没有。 */
  private output(taskId: string | undefined) {
    const task = taskId ? this.tasks.tasks.find((t) => t.id === taskId && t.status === "succeeded") : undefined;
    return task?.outputs[(task.pick ?? 1) - 1] ?? task?.outputs[0];
  }
}
