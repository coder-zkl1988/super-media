import { randomUUID } from "node:crypto";
import { StoryError, assembleSystemPrompt, extractJson, readCuts, readEnergy, readReferenceReport, referenceMessage, referenceStats, sampleTimes, selectModel, type Reference, type Skill } from "@super-media/core";
import type { DirectorManager } from "./director";
import { ApiError, chat, type ChatContent } from "./openai";
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";
import type { TimelineManager } from "./timeline";

const id = () => randomUUID().slice(0, 8);

/**
 * 拆参考片。片子要用户自己给文件：本程序不从视频网站下载。
 *
 * 切点、每个镜头多长、声音的起伏，都是 ffmpeg 量的。有能看图的对话模型时，
 * 每个镜头抽一帧给它看；没有的话它只拿到数字，并且被明确告知“你没看到画面”。
 */
export class ReferenceManager {
  constructor(
    private store: Store,
    private tasks: TaskManager,
    private timelines: TimelineManager,
    private director: DirectorManager,
    private skills: () => Skill[],
  ) {
    for (const r of store.data.references) {
      if (r.status === "working") {
        r.status = "failed";
        r.error = { message: "程序在拆这条片子的中途被关掉了。删掉重新拆一次。" };
      }
    }
  }

  private changed(): void {
    this.store.save();
    this.tasks.emit("change");
  }

  async analyze(input: { projectId: string; src: string; name: string; note: string }): Promise<Reference> {
    if (!this.store.data.projects.some((p) => p.id === input.projectId)) throw new RequestError("找不到这个项目。");
    const file = this.tasks.mediaFile(input.src);
    if (!this.timelines.ffmpeg.available) throw new RequestError("拆参考片要用 ffmpeg 量切点和声音。这台电脑上没有找到，装好后重启本程序。");
    const info = await this.timelines.probe(input.src);
    if (info.kind !== "video" || !info.seconds) throw new RequestError("这不是一个能读出长度的视频文件。");
    if (info.seconds > 600) throw new RequestError("参考片最长 10 分钟。太长的先自己截一段。");
    const { models, settings, providers } = this.store.data;
    const vision = selectModel(models, { category: "chat", mode: "vision", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const model = vision ?? selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((p) => p.id === model.providerId);
    const apiKey = model && this.store.key(model.providerId);
    if (!model || !provider || !apiKey) throw new RequestError("解读参考片需要一个对话模型。去“设置 · 模型与接口”接一个。");

    const reference: Reference = { id: id(), projectId: input.projectId, name: input.name.trim().slice(0, 60) || "参考片", src: input.src, status: "working", step: "正在找镜头切换的地方", seconds: Math.round(info.seconds * 10) / 10, width: info.width, height: info.height, cuts: [], energy: [], sawFrames: false, createdAt: new Date().toISOString() };
    this.store.data.references.unshift(reference);
    this.changed();
    const step = (text: string) => {
      reference.step = text;
      this.changed();
    };

    void (async () => {
      reference.cuts = readCuts(await this.timelines.run(["-hide_banner", "-i", file, "-an", "-vf", "setpts=PTS-STARTPTS,select='gt(scene,0.3)',showinfo", "-f", "null", "-"]), info.seconds!);
      if (info.hasAudio) {
        step("正在量声音的起伏");
        reference.energy = readEnergy(await this.timelines.run(["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128", "-f", "null", "-"]), info.seconds!);
      }
      const stats = (reference.stats = referenceStats(reference.cuts, reference.energy, info.seconds!));
      const times = vision ? sampleTimes(reference.cuts, info.seconds!) : [];
      const frames: Array<{ t: number; data: string }> = [];
      if (times.length) step("正在抽画面给模型看");
      for (const t of times) {
        const jpeg = await this.timelines.grabFrame(file, t);
        if (jpeg) frames.push({ t, data: jpeg.toString("base64") });
      }
      reference.sawFrames = frames.length > 0;
      step("正在让模型解读");
      const text = referenceMessage({ name: reference.name, seconds: reference.seconds, stats, cuts: reference.cuts, energy: reference.energy, frames: frames.map((f) => f.t), note: input.note.trim().slice(0, 300) });
      const content: ChatContent = frames.length ? [{ type: "text", text }, ...frames.map((f) => ({ type: "image_url" as const, image_url: { url: `data:image/jpeg;base64,${f.data}` } }))] : text;
      const system = assembleSystemPrompt({ models, skills: this.skills(), task: "拆解一条参考片的节奏和结构，给出做得不一样的做法" });
      const answer = (await chat({ baseUrl: provider.baseUrl, apiKey }, model.name, [{ role: "system", content: system }, { role: "user", content }], { timeoutMs: 180_000 })).text;
      let report;
      try {
        report = readReferenceReport(extractJson(answer), id);
      } catch (error) {
        throw new StoryError((error as Error).message, error instanceof StoryError && error.raw ? error.raw : answer.slice(0, 2000));
      }
      // 每个做法的估价由程序按镜头数算。旁白按和参考片一样长、每秒 4 个字估。
      reference.report = {
        ...report,
        approaches: report.approaches.map((a) => {
          const e = this.director.estimate(a.shots, Math.round(reference.seconds * 4), "有旁白");
          return { ...a, estimate: e.amount, estimateBasis: e.lines.join("；") };
        }),
      };
      reference.status = "done";
    })()
      .catch((error: unknown) => {
        reference.status = "failed";
        reference.error = error instanceof StoryError || error instanceof ApiError ? { message: error.message, raw: error.raw } : { message: error instanceof Error ? error.message : String(error) };
      })
      .finally(() => {
        reference.step = undefined;
        if (this.store.data.references.includes(reference)) this.changed();
      });
    return reference;
  }

  remove(referenceId: string): void {
    const reference = this.store.data.references.find((r) => r.id === referenceId);
    if (!reference) throw new RequestError("找不到这次拆解。");
    if (reference.status === "working") throw new RequestError("还在拆，等它做完。");
    this.store.data.references = this.store.data.references.filter((r) => r !== reference);
    this.changed();
  }
}
