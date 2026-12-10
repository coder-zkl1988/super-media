import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  StoryError,
  assembleSystemPrompt,
  clampScenes,
  divideMessages,
  extractMessages,
  mergeScene,
  nextSpot,
  paragraphs,
  stepRules,
  type PromptStepId,
  readDivision,
  readObjects,
  readReview,
  readShots,
  reviewMessages,
  sceneText,
  selectModel,
  shotPrompt,
  shotsMessages,
  speakerOf,
  readLooks,
  splitScene,
  addVersion,
  applySuggestion,
  continuityMessages,
  continuityRules,
  nextEpisode,
  readContinuity,
  readDraft,
  readEpisode,
  readMotionParams,
  readSuggestions,
  suggestMessages,
  writeMessages,
  MOTION_BLOCKS,
  type WriteHow,
  SHOT_SIZES,
  CAMERA_MOVES,
  type Asset,
  type CanvasDoc,
  type ModelRecord,
  type PlannedShot,
  type Script,
  type Shot,
  type ShotPlanInput,
  type ShotReview,
  type ShotSize,
  type Skill,
  type StoryObject,
  type Task,
} from "@super-media/core";
import type { CanvasManager } from "./canvas";
import { ApiError, chat, type ChatContent, type Endpoint } from "./openai";
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";

const id = () => randomUUID().slice(0, 8);

/**
 * 剧本和分镜的服务端。
 *
 * 划场、认对象、拆镜头这三步要问对话模型，可能要等几十秒，所以都是“先标记正在做、做完写回”，
 * 界面靠事件推送看到结果。模型交回来的东西一律先过 core 里的检查再用。
 * 关键帧一出来就自动让能看图的模型对着验收要求审一遍，不过关的镜头会被标出来。
 */
export class StoryManager {
  /** 正在审的关键帧任务，避免同一张图审两遍。 */
  private reviewing = new Set<string>();
  /** 每份剧本能撤销的几步（划场、拆并、接受改动、恢复版本、代写）。只在内存里，程序重开就没了。 */
  private history = new Map<string, Array<{ label: string; text: string; scenes: Script["scenes"]; shots: Script["shots"] }>>();

  constructor(
    private store: Store,
    private tasks: TaskManager,
    private skills: () => Skill[],
    private canvases: CanvasManager,
  ) {
    for (const script of store.data.scripts) {
      if (script.working) {
        script.working = undefined;
        script.error = { message: "上次程序关掉时这一步还没做完，再点一次。" };
      }
    }
    tasks.on("change", () => this.reviewFinished());
  }

  find(scriptId: string): Script {
    const script = this.store.data.scripts.find((s) => s.id === scriptId);
    if (!script) throw new RequestError("找不到这份剧本。");
    return script;
  }

  /** 新建一份剧本。episode 为 true 时当成这个项目的下一集。 */
  create(projectId: string, title: string, text: string, episode = false): Script {
    if (!this.store.data.projects.some((p) => p.id === projectId)) throw new RequestError("找不到这个项目。");
    const now = new Date().toISOString();
    const mine = this.store.data.scripts.filter((s) => s.projectId === projectId);
    const number = episode ? nextEpisode(mine) : undefined;
    const ratio = this.store.data.projects.find((p) => p.id === projectId)?.defaults?.ratio ?? "16:9";
    const script: Script = { id: id(), projectId, title: title.trim().slice(0, 80) || (number ? `第 ${number} 集` : `剧本 ${mine.length + 1}`), text: text.slice(0, 200_000), scenes: [], objects: [], shots: [], ratio, stale: false, createdAt: now, updatedAt: now, ...(number ? { episode: number } : {}) };
    this.store.data.scripts.unshift(script);
    this.changed(script);
    return script;
  }

  update(scriptId: string, input: { title?: string; text?: string; ratio?: string; outline?: string; episode?: unknown }): Script {
    const script = this.find(scriptId);
    if (script.working) throw new RequestError(`${script.working}，等它做完再改。`);
    if (input.title?.trim()) script.title = input.title.trim().slice(0, 80);
    if (typeof input.outline === "string") script.outline = input.outline.trim().slice(0, 2000) || undefined;
    if (input.episode !== undefined) {
      try {
        script.episode = readEpisode(input.episode);
      } catch (error) {
        throw new RequestError((error as Error).message);
      }
    }
    if (input.ratio && /^\d+:\d+$/.test(input.ratio)) script.ratio = input.ratio;
    if (typeof input.text === "string" && input.text !== script.text) {
      script.text = input.text.slice(0, 200_000);
      if (script.scenes.length) {
        // 场次是按段落编号记的。原文一改，范围可能就对不上了：先保证不越界，再提醒用户重新确认。
        script.scenes = clampScenes(script.scenes, paragraphs(script.text).length);
        const alive = new Set(script.scenes.map((s) => s.id));
        script.shots = script.shots.filter((shot) => alive.has(shot.sceneId));
        script.stale = true;
      }
    }
    this.changed(script);
    return script;
  }

  remove(scriptId: string): void {
    this.find(scriptId);
    this.history.delete(scriptId);
    this.store.data.scripts = this.store.data.scripts.filter((s) => s.id !== scriptId);
    this.store.save();
    this.tasks.emit("change");
  }

  /** 手动改场次：拆开、并入上一场、改名、写怎么拍、确认范围没问题。 */
  sceneOp(scriptId: string, input: Record<string, unknown>): Script {
    const script = this.find(scriptId);
    const sceneId = String(input.sceneId ?? "");
    const label = { split: "拆开这一场", merge: "并入上一场", whole: "整篇当一场" }[String(input.op)];
    const before = label ? this.snapshot(script) : null;
    try {
      if (input.op === "split") {
        script.scenes = splitScene(script.scenes, sceneId, Number(input.at), id());
      } else if (input.op === "merge") {
        const merged = mergeScene(script.scenes, sceneId);
        script.scenes = merged.scenes;
        script.shots = script.shots.map((shot) => (shot.sceneId === sceneId ? { ...shot, sceneId: merged.into } : shot));
      } else if (input.op === "edit") {
        const scene = script.scenes.find((s) => s.id === sceneId);
        if (!scene) throw new StoryError("找不到这一场。");
        if (typeof input.title === "string" && input.title.trim()) scene.title = input.title.trim().slice(0, 80);
        if (typeof input.note === "string") scene.note = input.note.slice(0, 2000);
      } else if (input.op === "confirm") {
        script.stale = false;
      } else if (input.op === "whole") {
        // 不想让模型划，整篇当一场。
        const count = paragraphs(script.text).length;
        if (count === 0) throw new StoryError("剧本还是空的。");
        script.scenes = [{ id: id(), title: "第 1 场", start: 0, end: count - 1, note: "" }];
        script.shots = [];
        script.stale = false;
      } else {
        throw new StoryError("不认识的操作。");
      }
    } catch (error) {
      throw error instanceof StoryError ? new RequestError(error.message) : error;
    }
    if (label && before) this.push(script, label, before);
    this.changed(script);
    return script;
  }

  // ---- 撤销 ----

  private snapshot(script: Script) {
    return { text: script.text, scenes: structuredClone(script.scenes), shots: structuredClone(script.shots) };
  }

  private push(script: Script, label: string, before: ReturnType<StoryManager["snapshot"]>): void {
    const stack = this.history.get(script.id) ?? [];
    stack.push({ label, ...before });
    this.history.set(script.id, stack.slice(-10));
  }

  /** 每份剧本最近一步能撤销的是什么，给界面看。 */
  undoable(): Array<{ id: string; label: string }> {
    return [...this.history].flatMap(([scriptId, stack]) => (stack.length ? [{ id: scriptId, label: stack.at(-1)!.label }] : []));
  }

  undo(scriptId: string): Script {
    const script = this.find(scriptId);
    if (script.working) throw new RequestError(`${script.working}，等它做完。`);
    const step = this.history.get(scriptId)?.pop();
    if (!step) throw new RequestError("没有能撤销的了。");
    script.text = step.text;
    script.scenes = step.scenes;
    script.shots = step.shots;
    script.stale = false;
    this.changed(script);
    return script;
  }

  // ---- 版本 ----

  saveVersion(scriptId: string, name: string): Script {
    const script = this.find(scriptId);
    if (script.working) throw new RequestError(`${script.working}，等它做完。`);
    addVersion(script, id(), name, new Date().toISOString());
    this.changed(script);
    return script;
  }

  /** 恢复到一个版本。现在的样子哪个版本都没存过的话，先自动存一版，免得丢。 */
  restoreVersion(scriptId: string, versionId: string): Script {
    const script = this.find(scriptId);
    if (script.working) throw new RequestError(`${script.working}，等它做完。`);
    const version = script.versions?.find((v) => v.id === versionId);
    if (!version) throw new RequestError("找不到这个版本。");
    const same = (v: { text: string; scenes: unknown; shots: unknown }) => v.text === script.text && JSON.stringify(v.scenes) === JSON.stringify(script.scenes) && JSON.stringify(v.shots) === JSON.stringify(script.shots);
    if (!script.versions!.some(same)) {
      addVersion(script, id(), `恢复“${version.name}”之前自动存的`, new Date().toISOString());
    }
    this.push(script, `恢复到“${version.name}”`, this.snapshot(script));
    script.text = version.text;
    script.scenes = structuredClone(version.scenes);
    script.shots = structuredClone(version.shots);
    script.stale = false;
    this.changed(script);
    return script;
  }

  removeVersion(scriptId: string, versionId: string): Script {
    const script = this.find(scriptId);
    if (!script.versions?.some((v) => v.id === versionId)) throw new RequestError("找不到这个版本。");
    script.versions = script.versions.filter((v) => v.id !== versionId);
    this.changed(script);
    return script;
  }

  // ---- 让智能体写剧本、改句子 ----

  /**
   * 让对话模型写一份剧本（原创、改编、照参考片）。原文不是空的话，先把现在的样子存成一版再换掉；
   * 换掉以后原来的划场和镜头对不上了，清掉（都在那一版里，可以恢复）。
   */
  write(scriptId: string, how: string, brief: string, referenceId?: string): Script {
    const script = this.find(scriptId);
    if (!["original", "adapt", "reference"].includes(how)) throw new RequestError("写法只能是原创剧本、故事改编或照参考片拉片。");
    const said = brief.trim().slice(0, 20_000);
    if (how === "adapt" && said.length < 20) throw new RequestError("故事改编要先把故事贴进来（至少 20 个字）。");
    if (how === "original" && !said && !script.outline?.trim()) throw new RequestError("说说要写什么，或者先写好这一集的大纲。");
    const reference = how === "reference" ? this.store.data.references.find((r) => r.id === referenceId && r.projectId === script.projectId && r.status === "done") : undefined;
    if (how === "reference" && !reference) throw new RequestError("先选一条拆好了的参考片（在“导演 · 拆参考片”里拆）。");
    return this.work(script, "正在写剧本", async () => {
      const draft = readDraft(
        await this.ask(
          "写一份短片剧本。",
          writeMessages({
            how: how as WriteHow,
            title: script.title,
            outline: script.outline ?? "",
            brief: said,
            reference: reference ? { name: reference.name, seconds: reference.seconds, cuts: reference.cuts.length, summary: reference.report?.summary ?? "", keep: reference.report?.keep ?? [] } : undefined,
          }),
        ),
      );
      if (script.text.trim()) {
        addVersion(script, id(), "代写之前的稿子", new Date().toISOString());
        this.push(script, "让智能体写剧本", this.snapshot(script));
      }
      script.text = draft;
      script.scenes = [];
      script.shots = [];
      script.suggestions = [];
      script.stale = false;
    });
  }

  /** 让对话模型按一句要求改几句话。改动先挂着，用户一条一条接受或撤回。 */
  suggest(scriptId: string, ask: string): Script {
    const script = this.find(scriptId);
    const said = ask.trim().slice(0, 500);
    if (!said) throw new RequestError("说说想怎么改。");
    if (!script.text.trim()) throw new RequestError("剧本还是空的。");
    return this.work(script, "智能体在看哪几句要改", async () => {
      const text = script.text;
      const { suggestions, dropped } = readSuggestions(await this.ask("按要求改剧本里的几句话。", suggestMessages(text, said)), text, id, new Date().toISOString());
      if (script.text !== text) throw new StoryError("等的时候原文被改了，这次的建议没有用上。再点一次。");
      script.suggestions = [...(script.suggestions ?? []), ...suggestions.filter((n) => !script.suggestions?.some((o) => o.from === n.from))].slice(-20);
      if (dropped) script.error = { message: `模型还想改 ${dropped} 处，但在原文里找不到那几句（或者没改动），没有列出来。` };
    });
  }

  /** 接受或撤回一处改动。接受后，别的改动里原文已经找不到的一起去掉。 */
  suggestion(scriptId: string, suggestionId: string, action: string): Script {
    const script = this.find(scriptId);
    if (script.working) throw new RequestError(`${script.working}，等它做完。`);
    const found = script.suggestions?.find((s) => s.id === suggestionId);
    if (!found) throw new RequestError("找不到这一处改动。");
    if (action === "accept") {
      let text: string;
      try {
        text = applySuggestion(script.text, found);
      } catch (error) {
        throw new RequestError((error as Error).message);
      }
      this.push(script, "接受一处改动", this.snapshot(script));
      script.text = text;
      // 改的是一句话，不跨段，场次范围不变；镜头的出处那一句可能对不上了，跟着换掉。
      for (const shot of script.shots) if (shot.excerpt && shot.excerpt.includes(found.from)) shot.excerpt = shot.excerpt.replace(found.from, found.to);
      script.suggestions = script.suggestions!.filter((s) => s.id !== suggestionId && script.text.includes(s.from));
    } else if (action === "reject") {
      script.suggestions = script.suggestions!.filter((s) => s.id !== suggestionId);
    } else {
      throw new RequestError("不认识的操作。");
    }
    this.changed(script);
    return script;
  }

  // ---- 连贯性 ----

  /** 按规则查一遍；要用模型、并且接了对话模型时，再让模型看一遍，结果一起记下。 */
  continuity(scriptId: string, useModel: boolean): Script {
    const script = this.find(scriptId);
    if (script.shots.length < 2) throw new RequestError("至少要有两个镜头才谈得上连不连贯。");
    const findings = continuityRules(script.shots, script.objects);
    script.continuity = { at: new Date().toISOString(), findings, note: useModel ? undefined : "只按规则查了（人物换地方没交代、换场先给近景、相邻镜头太像），没有让模型看。" };
    if (!useModel || !this.chatModel()) {
      if (useModel) script.continuity.note = "没有能用的对话模型，只按规则查了。";
      this.changed(script);
      return script;
    }
    return this.work(script, "正在查连贯性", async () => {
      const shots = script.shots;
      const title = (sceneId: string) => script.scenes.find((s) => s.id === sceneId)?.title ?? "";
      const reply = await this.ask("检查镜头表的连贯性。", continuityMessages(shots, script.objects, title));
      const { findings: more, dropped } = readContinuity(reply, shots.length);
      const all = [...findings, ...more.filter((m) => !findings.some((f) => f.from === m.from && f.to === m.to && f.problem === m.problem))];
      script.continuity = { at: new Date().toISOString(), findings: all.sort((a, b) => a.from - b.from || a.to - b.to), model: this.chatModel()?.model.name, note: dropped ? `模型还说了 ${dropped} 条，镜号对不上，没有列出来。` : undefined };
    });
  }

  /** 在一个镜头后面加一个过渡镜头，画面先写上要交代的事，用户再改。 */
  addTransition(scriptId: string, afterShotId: string, note: string): Script {
    const script = this.find(scriptId);
    const after = this.shot(script, afterShotId);
    const next = script.shots[script.shots.indexOf(after) + 1];
    const said = note.trim().slice(0, 200);
    const shot: Shot = {
      id: id(),
      sceneId: after.sceneId,
      excerpt: "",
      description: said ? `交代：${said}` : `从“${after.description.slice(0, 30)}”过渡到“${(next?.description ?? "").slice(0, 30)}”`,
      size: "全景",
      camera: "static",
      objectIds: [...new Set([...after.objectIds, ...(next?.objectIds ?? [])])],
      line: "",
      seconds: 2,
      acceptance: [],
      kind: "transition",
    };
    script.shots.splice(script.shots.indexOf(after) + 1, 0, shot);
    this.changed(script);
    return script;
  }

  /** 加一个动效块镜头（标题、章节卡、片尾这类），排在这一场的最后。 */
  addMotionShot(scriptId: string, sceneId: string, blockId: string): Script {
    const script = this.find(scriptId);
    if (!script.scenes.some((s) => s.id === sceneId)) throw new RequestError("找不到这一场。");
    const block = MOTION_BLOCKS.find((b) => b.id === blockId);
    if (!block) throw new RequestError("没有这个动效块。");
    const shot: Shot = { id: id(), sceneId, excerpt: "", description: block.label, size: "空镜", camera: "static", objectIds: [], line: "", seconds: block.seconds, acceptance: [], kind: "motion", motion: { block: block.id, params: readMotionParams(block.id, {}) } };
    const lastOfScene = script.shots.map((s) => s.sceneId).lastIndexOf(sceneId);
    script.shots.splice(lastOfScene < 0 ? this.insertIndex(script, sceneId, script.shots) : lastOfScene + 1, 0, shot);
    this.changed(script);
    return script;
  }

  private chatModel(vision = false): { model: ModelRecord; endpoint: Endpoint } | null {
    const { models, settings, providers } = this.store.data;
    const pool = vision ? models.filter((m) => m.modes.includes("vision")) : models;
    const model = selectModel(pool, { category: "chat", mode: vision ? "vision" : "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((p) => p.id === model.providerId);
    const apiKey = model && this.store.key(model.providerId);
    return model && provider && apiKey ? { model, endpoint: { baseUrl: provider.baseUrl, apiKey } } : null;
  }

  /** 这一步现在用的说明：用户在“流程里的小助手”里选的那一版，没有就用默认的。 */
  private rules(id: PromptStepId): string {
    return stepRules(id, this.store.data.settings.prompts?.[id]);
  }

  /**
   * 拿一段剧本试一个步骤的说明，不写回任何剧本。要花一次对话模型的钱。
   * 回的是模型原话和程序检查后的结果，检查不过的也照样把原话给用户看。
   */
  async tryStep(id: PromptStepId, rules: string, sample: string): Promise<{ reply: string; result: string; ok: boolean }> {
    const text = sample.trim();
    if (text.length < 10) throw new RequestError("贴一段剧本来试，至少 10 个字。");
    if (text.length > 6000) throw new RequestError("试的时候贴一小段就够了，6000 字以内。");
    if (!this.chatModel()) throw new RequestError("试一下要用对话模型。去“设置 · 模型与接口”接一个。");
    const shotInput: ShotPlanInput = { text, title: "试一试", note: "", objects: [], maxSeconds: this.maxSeconds() };
    const messages = id === "divide" ? divideMessages(text, rules) : id === "extract" ? extractMessages(text, [], rules) : shotsMessages(shotInput, rules);
    const reply = await this.ask("试一下流程里的一个步骤。", messages);
    try {
      if (id === "divide") {
        const scenes = readDivision(reply, paragraphs(text).length);
        return { reply, ok: true, result: scenes.map((sc, i) => `第 ${i + 1} 场：${sc.title}（第 ${sc.start} 到 ${sc.end} 段）`).join("\n") };
      }
      if (id === "extract") {
        const { objects, dropped } = readObjects(reply, text);
        return { reply, ok: true, result: [...objects.map((o) => `${o.name}（${o.kind}）：${o.look || "原文没写长相"}`), ...(dropped ? [`另有 ${dropped} 个出处对不上原文，丢掉了`] : [])].join("\n") || "一个都没认出来。" };
      }
      const shots = readShots(reply, shotInput);
      return { reply, ok: true, result: shots.map((sh, i) => `${i + 1}. ${sh.size} · ${sh.seconds} 秒：${sh.description}${sh.unquoted ? "（出处对不上原文，清掉了）" : ""}`).join("\n") };
    } catch (error) {
      return { reply, ok: false, result: `程序检查没通过：${error instanceof Error ? error.message : String(error)}。改过的说明可能让模型不按格式回了。` };
    }
  }

  private async ask(task: string, messages: Array<{ role: "user"; content: ChatContent }>, vision = false): Promise<string> {
    const picked = this.chatModel(vision);
    if (!picked) throw new RequestError(vision ? "没有能看图的对话模型。" : "这一步需要一个对话模型。去“设置 · 模型与接口”接一个。");
    const system = assembleSystemPrompt({ models: this.store.data.models, skills: this.skills(), task });
    return (await chat(picked.endpoint, picked.model.name, [{ role: "system", content: system }, ...messages], { timeoutMs: 180_000 })).text;
  }

  /** 标记“正在做”，在后台做完，把结果或者失败原因写回剧本。 */
  private work(script: Script, label: string, job: () => Promise<void>): Script {
    if (script.working) throw new RequestError(`${script.working}，等它做完。`);
    if (!this.chatModel()) throw new RequestError("这一步需要一个对话模型。去“设置 · 模型与接口”接一个。");
    script.working = label;
    script.error = undefined;
    this.changed(script);
    void job()
      .catch((error: unknown) => {
        script.error =
          error instanceof StoryError || error instanceof ApiError ? { message: error.message, raw: error.raw } : { message: error instanceof Error ? error.message : String(error) };
      })
      .finally(() => {
        script.working = undefined;
        // 剧本可能在等的时候被删了。
        if (this.store.data.scripts.includes(script)) this.changed(script);
      });
    return script;
  }

  divide(scriptId: string): Script {
    const script = this.find(scriptId);
    const count = paragraphs(script.text).length;
    if (count === 0) throw new RequestError("先把剧本贴进来。");
    return this.work(script, "正在划场", async () => {
      const text = script.text;
      const scenes = readDivision(await this.ask("把一份剧本划成场。", divideMessages(text, this.rules("divide"))), count);
      if (script.text !== text) throw new StoryError("划场的时候原文被改了，这次的结果没有用上。再点一次。");
      if (script.scenes.length) this.push(script, "智能划场", this.snapshot(script));
      // 重新划场后，原来的镜头对不上新的场了，清掉。已经生成的图还在任务里。
      script.scenes = scenes.map((s) => ({ ...s, id: id(), note: "" }));
      script.shots = [];
      script.stale = false;
    });
  }

  /** 这个项目里和认出来的对象同名同类的资产。 */
  private matchAsset(script: Script, kind: StoryObject["kind"], name: string): Asset | undefined {
    return this.store.data.assets.find((a) => !a.deletedAt && a.kind === kind && a.name === name && (a.projectId === null || a.projectId === script.projectId));
  }

  extract(scriptId: string): Script {
    const script = this.find(scriptId);
    if (!script.text.trim()) throw new RequestError("先把剧本贴进来。");
    return this.work(script, "正在从原文里认角色、场景和道具", async () => {
      const known = this.store.data.assets.filter((a) => !a.deletedAt && ["character", "scene", "prop"].includes(a.kind) && (a.projectId === null || a.projectId === script.projectId)).map((a) => ({ kind: a.kind, name: a.name }));
      const { objects, dropped } = readObjects(await this.ask("从剧本里认出要保持一致的角色、场景和道具。", extractMessages(script.text, known, this.rules("extract"))), script.text);
      // 用户已经表过态的（采用或忽略）保留原样，只补新认出来的。
      const kept = script.objects.filter((o) => o.status !== "found");
      const fresh = objects
        .filter((o) => !kept.some((k) => k.kind === o.kind && k.name === o.name))
        .map((o): StoryObject => {
          const asset = this.matchAsset(script, o.kind, o.name);
          return { ...o, id: id(), status: asset ? "adopted" : "found", assetId: asset?.id };
        });
      script.objects = [...kept, ...fresh];
      if (dropped > 0) script.error = { message: `模型列的对象里有 ${dropped} 个在原文里找不到出处，已经去掉了。` };
    });
  }

  objectAction(scriptId: string, objectId: string, action: string, assetId?: string): Script {
    const script = this.find(scriptId);
    const object = script.objects.find((o) => o.id === objectId);
    if (!object) throw new RequestError("找不到这个对象。");
    if (action === "ignore") {
      object.status = "ignored";
      object.assetId = undefined;
    } else if (action === "restore") {
      object.status = "found";
    } else if (action === "link") {
      const asset = this.store.data.assets.find((a) => a.id === assetId && !a.deletedAt);
      if (!asset) throw new RequestError("找不到要关联的资产。");
      object.status = "adopted";
      object.assetId = asset.id;
    } else if (action === "adopt") {
      // 同名同类的已经有了就直接关联，不重复建。
      const existing = this.matchAsset(script, object.kind, object.name);
      const asset: Asset = existing ?? {
        id: id(),
        code: this.store.nextAssetCode(),
        projectId: script.projectId,
        kind: object.kind,
        name: object.name,
        description: object.look,
        tags: ["来自剧本"],
        images: [],
        rating: 0,
        createdAt: new Date().toISOString(),
      };
      if (!existing) this.store.data.assets.unshift(asset);
      object.status = "adopted";
      object.assetId = asset.id;
    } else {
      throw new RequestError("不认识的操作。");
    }
    this.changed(script);
    return script;
  }

  /** 一段视频最长能几秒：看接的视频模型，没接或没填就按 10 秒。 */
  private maxSeconds(): number {
    const limits = this.store.data.models.filter((m) => m.category === "video" && m.enabled).map((m) => m.limits.maxSeconds ?? 10);
    return limits.length ? Math.max(...limits) : 10;
  }

  private planInput(script: Script, text: string, title: string, note: string): ShotPlanInput {
    const objects = script.objects.filter((o) => o.status === "adopted").map((o) => ({ name: o.name, kind: o.kind, look: this.store.data.assets.find((a) => a.id === o.assetId)?.description || o.look }));
    return { text, title, note, objects, maxSeconds: this.maxSeconds() };
  }

  planShots(scriptId: string, sceneId: string): Script {
    const script = this.find(scriptId);
    const scene = script.scenes.find((s) => s.id === sceneId);
    if (!scene) throw new RequestError("找不到这一场。");
    return this.work(script, `正在给“${scene.title}”拆镜头`, async () => {
      const input = this.planInput(script, sceneText(script, scene), scene.title, scene.note);
      const planned = readShots(await this.ask("把一场戏拆成镜头。", shotsMessages(input, this.rules("shots"))), input);
      const shots = planned.map((p) => this.toShot(script, scene.id, p));
      // 这一场原来的镜头整组换掉，别的场不动。
      const at = script.shots.findIndex((s) => s.sceneId === scene.id);
      const others = script.shots.filter((s) => s.sceneId !== scene.id);
      const insert = at < 0 ? this.insertIndex(script, scene.id, others) : Math.min(at, others.length);
      script.shots = [...others.slice(0, insert), ...shots, ...others.slice(insert)];
      const unquoted = planned.filter((p) => p.unquoted).length;
      if (unquoted > 0) script.error = { message: `有 ${unquoted} 个镜头，模型给的出处在原文里找不到，出处已清空。看看这几个镜头是不是原文里有的。` };
    });
  }

  /** 新一场的镜头该插在哪：排在它前面那些场的镜头之后。 */
  private insertIndex(script: Script, sceneId: string, shots: Shot[]): number {
    const order = script.scenes.map((s) => s.id);
    const mine = order.indexOf(sceneId);
    const index = shots.findIndex((s) => order.indexOf(s.sceneId) > mine);
    return index < 0 ? shots.length : index;
  }

  private toShot(script: Script, sceneId: string, p: PlannedShot): Shot {
    const { objects, unquoted: _unquoted, ...rest } = p;
    return { ...rest, id: id(), sceneId, objectIds: objects.flatMap((name) => script.objects.find((o) => o.name === name && o.status === "adopted")?.id ?? []) };
  }

  addShot(scriptId: string, sceneId: string): Script {
    const script = this.find(scriptId);
    if (!script.scenes.some((s) => s.id === sceneId)) throw new RequestError("找不到这一场。");
    const shot: Shot = { id: id(), sceneId, excerpt: "", description: "", size: "中景", camera: "static", objectIds: [], line: "", seconds: 4, acceptance: [] };
    const lastOfScene = script.shots.map((s) => s.sceneId).lastIndexOf(sceneId);
    const at = lastOfScene < 0 ? this.insertIndex(script, sceneId, script.shots) : lastOfScene + 1;
    script.shots.splice(at, 0, shot);
    this.changed(script);
    return script;
  }

  patchShot(scriptId: string, shotId: string, input: Record<string, unknown>): Script {
    const script = this.find(scriptId);
    const shot = this.shot(script, shotId);
    if (typeof input.description === "string") shot.description = input.description.slice(0, 1000);
    if (input.motion !== undefined) {
      if (shot.kind !== "motion" || !shot.motion) throw new RequestError("这不是动效块镜头。");
      const asked = (typeof input.motion === "object" && input.motion !== null ? input.motion : {}) as Record<string, unknown>;
      if (asked.params !== undefined) {
        const params = readMotionParams(shot.motion.block, asked.params);
        // 内容改了，之前渲染的就不算数了。
        if (JSON.stringify(params) !== JSON.stringify(shot.motion.params)) shot.motion = { block: shot.motion.block, params };
      }
      if (asked.url !== undefined) {
        const url = typeof asked.url === "string" ? asked.url : "";
        const seconds = Number(asked.seconds);
        if (!/^\/media\/motion-[A-Za-z0-9-]+\.webm$/.test(url) || !existsSync(join(this.store.mediaDir, url.slice("/media/".length)))) throw new RequestError("渲染好的动效文件找不到。");
        if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 120) throw new RequestError("动效的时长不对。");
        shot.motion = { ...shot.motion, url, seconds: Math.round(seconds * 100) / 100 };
        shot.seconds = Math.min(120, Math.max(1, Math.round(seconds)));
      }
    }
    if (typeof input.line === "string") shot.line = input.line.slice(0, 500);
    if ((SHOT_SIZES as readonly string[]).includes(input.size as string)) shot.size = input.size as ShotSize;
    if (CAMERA_MOVES.some((c) => c.id === input.camera)) shot.camera = input.camera as string;
    if (typeof input.seconds === "number" && Number.isFinite(input.seconds)) shot.seconds = Math.min(120, Math.max(1, Math.round(input.seconds)));
    if (Array.isArray(input.acceptance)) shot.acceptance = input.acceptance.filter((a): a is string => typeof a === "string").map((a) => a.trim().slice(0, 200)).filter(Boolean).slice(0, 8);
    if (Array.isArray(input.objectIds)) shot.objectIds = input.objectIds.filter((o): o is string => typeof o === "string" && script.objects.some((x) => x.id === o));
    if (input.looks !== undefined) {
      const assets = this.store.data.assets.filter((a) => shot.objectIds.some((o) => script.objects.find((x) => x.id === o)?.assetId === a.id));
      shot.looks = readLooks(input.looks, assets);
      shot.review = undefined;
    }
    this.syncCards(script, shot);
    if (input.move === "up" || input.move === "down") {
      const i = script.shots.indexOf(shot);
      const j = input.move === "up" ? i - 1 : i + 1;
      // 只在同一场里挪，不跨场。
      if (script.shots[j]?.sceneId === shot.sceneId) [script.shots[i], script.shots[j]] = [script.shots[j]!, script.shots[i]!];
    }
    this.changed(script);
    return script;
  }

  removeShot(scriptId: string, shotId: string): Script {
    const script = this.find(scriptId);
    this.shot(script, shotId);
    script.shots = script.shots.filter((s) => s.id !== shotId);
    this.changed(script);
    return script;
  }

  private shot(script: Script, shotId: string): Shot {
    const shot = script.shots.find((s) => s.id === shotId);
    if (!shot) throw new RequestError("找不到这个镜头。");
    return shot;
  }

  /** 出一个镜头的关键帧。出场对象关联的资产会被引用，设定和参考图由任务那边附上。 */
  keyframe(scriptId: string, shotId: string, count = 1): Task {
    const script = this.find(scriptId);
    const shot = this.shot(script, shotId);
    if (shot.kind === "motion") throw new RequestError("动效块镜头不出关键帧，在镜头里点“渲染”。");
    if (!shot.description.trim()) throw new RequestError("这个镜头还没写画面。");
    const assetIds = shot.objectIds.flatMap((o) => script.objects.find((x) => x.id === o)?.assetId ?? []);
    const task = this.tasks.createImage({ prompt: `${shotPrompt(shot)}${script.look ? `。画面风格：${script.look}` : ""}`, ratio: script.ratio, count, modelId: "auto", rewrite: true, assetIds, ...(shot.looks ? { looks: shot.looks } : {}) }, { projectId: script.projectId });
    shot.keyframeTaskId = task.id;
    shot.review = undefined;
    this.changed(script);
    return task;
  }

  /** 批量出关键帧。某一个发不出去（比如没写画面）不影响别的，把原因一起带回去。 */
  keyframes(scriptId: string, shotIds: string[]): { started: number; skipped: Array<{ shotId: string; reason: string }> } {
    const skipped: Array<{ shotId: string; reason: string }> = [];
    let started = 0;
    for (const shotId of shotIds) {
      try {
        this.keyframe(scriptId, shotId);
        started += 1;
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        // 没有图片模型这种谁都过不去的问题，第一个就直接报出来。
        if (started === 0 && skipped.length === 0 && shotIds.length > 0 && /模型/.test(error.message)) throw error;
        skipped.push({ shotId, reason: error.message });
      }
    }
    return { started, skipped };
  }

  /**
   * 一句台词该用谁的声音：开头写了“名字：”、名字是这份剧本里认出来并采用了的角色、那个角色绑了音色，就用它的。
   * 音色资产带着自己的配音模型；模型自带的音色名字交给自动挑的配音模型。认不出来返回 null。
   */
  voiceFor(script: Script, line: string): { name: string; words: string; voice: string; modelId: string; pitch?: number } | null {
    const cast = script.objects.filter((o) => o.kind === "character" && o.assetId);
    const said = speakerOf(line, cast.map((o) => o.name));
    if (!said) return null;
    const asset = this.store.data.assets.find((a) => a.id === cast.find((o) => o.name === said.name)!.assetId && !a.deletedAt);
    if (!asset?.voiceRef) return null;
    const voiceAsset = this.store.data.assets.find((a) => a.id === asset.voiceRef && a.voice && !a.deletedAt);
    const pitch = asset.voicePitch ? { pitch: asset.voicePitch } : {};
    return voiceAsset ? { ...said, voice: voiceAsset.voice!.voiceId, modelId: voiceAsset.voice!.modelId, ...pitch } : { ...said, voice: asset.voiceRef, modelId: "auto", ...pitch };
  }

  /**
   * 给镜头的台词配音：按说话的人选音色（见 voiceFor）。认不出是谁说的、或者那个角色没绑音色时，
   * 给了 fallback 就用它，没给就跳过并说明原因。
   */
  voiceLines(scriptId: string, shotIds: string[], fallback = ""): { started: number; skipped: Array<{ shotId: string; reason: string }> } {
    const script = this.find(scriptId);
    const skipped: Array<{ shotId: string; reason: string }> = [];
    let started = 0;
    // 默认音色可以是模型自带音色的名字，也可以是一个音色资产（那就用它所在的模型和编号）。
    const saved = this.store.data.assets.find((a) => a.id === fallback && a.voice && !a.deletedAt);
    const base = saved ? { voice: saved.voice!.voiceId, modelId: saved.voice!.modelId } : fallback ? { voice: fallback, modelId: "auto" } : null;
    for (const shot of script.shots.filter((s) => shotIds.length === 0 || shotIds.includes(s.id))) {
      const line = shot.line.trim();
      if (!line) continue;
      const who = this.voiceFor(script, line);
      // 认得出是谁说的（哪怕他没绑音色），念的时候也去掉开头的“名字：”。
      const named = speakerOf(line, script.objects.filter((o) => o.kind === "character").map((o) => o.name));
      const words = who?.words ?? named?.words ?? line.replace(/^\s*(旁白|画外音|解说)\s*[:：]\s*/, "").trim();
      if (!who && !base) {
        skipped.push({ shotId: shot.id, reason: named ? `“${named.name}”还没有绑音色（在“角色造型”里给他选一个），也没有选默认音色` : "看不出是谁说的（台词开头写“名字：”才认得出），也没有选默认音色" });
        continue;
      }
      try {
        const use = who ?? base!;
        const task = this.tasks.createSpeech({ prompt: words, ratio: "1:1", count: 1, modelId: use.modelId, rewrite: false, speech: { voice: use.voice, speed: 1, ...(who?.pitch ? { pitch: who.pitch } : {}) } }, { projectId: script.projectId });
        shot.lineTaskId = task.id;
        started += 1;
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        if (started === 0 && skipped.length === 0 && /模型/.test(error.message)) throw error;
        skipped.push({ shotId: shot.id, reason: error.message });
      }
    }
    this.changed(script);
    return { started, skipped };
  }

  /** 用关键帧当首帧出这个镜头的视频。 */
  video(scriptId: string, shotId: string): Task {
    const script = this.find(scriptId);
    const shot = this.shot(script, shotId);
    const keyframe = this.tasks.tasks.find((t) => t.id === shot.keyframeTaskId);
    const first = keyframe?.outputs[(keyframe.pick ?? 1) - 1]?.url ?? keyframe?.outputs[0]?.url;
    if (!first) throw new RequestError("先出这个镜头的关键帧，视频要拿它当首帧。");
    const assetIds = shot.objectIds.flatMap((o) => script.objects.find((x) => x.id === o)?.assetId ?? []);
    const task = this.tasks.createVideo(
      { prompt: shot.description, ratio: script.ratio, count: 1, modelId: "auto", rewrite: true, assetIds, ...(shot.looks ? { looks: shot.looks } : {}), video: { mode: "image", seconds: shot.seconds, resolution: "720p", withAudio: false, camera: shot.camera, first } },
      { projectId: script.projectId },
    );
    shot.videoTaskId = task.id;
    this.changed(script);
    return task;
  }

  /** 关键帧一出来就审。每次任务状态有变化都会来看一眼有没有新出的图。 */
  private reviewFinished(): void {
    for (const script of this.store.data.scripts) {
      for (const shot of script.shots) {
        const taskId = shot.keyframeTaskId;
        if (!taskId || shot.review?.taskId === taskId || this.reviewing.has(taskId)) continue;
        const task = this.tasks.tasks.find((t) => t.id === taskId);
        if (task?.status === "succeeded" && task.outputs.length > 0) void this.review(script.id, shot.id);
      }
    }
  }

  /** 让能看图的模型对着验收要求看关键帧。审不成（没有模型、回的看不懂）就如实记成“没审成”，不当成通过。 */
  async review(scriptId: string, shotId: string): Promise<Script> {
    const script = this.find(scriptId);
    const shot = this.shot(script, shotId);
    const task = this.tasks.tasks.find((t) => t.id === shot.keyframeTaskId);
    if (!task || task.status !== "succeeded" || task.outputs.length === 0) throw new RequestError("这个镜头还没有出好的关键帧。");
    if (this.reviewing.has(task.id)) return script;
    this.reviewing.add(task.id);
    const index = task.pick ?? 1;
    const base = { at: new Date().toISOString(), taskId: task.id, index };
    let review: ShotReview;
    try {
      if (shot.acceptance.length === 0) {
        review = { ...base, verdict: "unknown", findings: [], reason: "这个镜头没有写验收要求，没法审。" };
      } else if (!this.chatModel(true)) {
        review = { ...base, verdict: "unknown", findings: [], reason: "没有能看图的对话模型，画面内容没有检查。接一个并点“测一下”。" };
      } else {
        const output = task.outputs[index - 1] ?? task.outputs[0]!;
        const file = this.tasks.mediaFile(output.url);
        const type = file.endsWith(".jpg") ? "image/jpeg" : file.endsWith(".webp") ? "image/webp" : "image/png";
        const objects = shot.objectIds.flatMap((o) => {
          const object = script.objects.find((x) => x.id === o);
          return object ? [{ name: object.name, look: this.store.data.assets.find((a) => a.id === object.assetId)?.description || object.look }] : [];
        });
        const reply = await this.ask(
          "审看一张生成的关键帧：对照验收要求逐条给结论。",
          [{ role: "user", content: [{ type: "text", text: reviewMessages(shot, objects, 1) }, { type: "image_url", image_url: { url: `data:${type};base64,${readFileSync(file).toString("base64")}` } }] }],
          true,
        );
        review = { ...base, ...readReview(reply, shot.acceptance) };
        if (review.verdict === "unknown") review.reason = "有的要求模型说看不出来，或者没给结论。你自己看一眼。";
      }
    } catch (error) {
      review = { ...base, verdict: "unknown", findings: [], reason: `没审成：${error instanceof Error ? error.message : String(error)}` };
    } finally {
      this.reviewing.delete(task.id);
    }
    // 等模型的时候镜头可能被删了，或者又重新出了图。
    const current = this.store.data.scripts.find((s) => s.id === scriptId)?.shots.find((s) => s.id === shotId);
    if (current && current.keyframeTaskId === review.taskId) {
      current.review = review;
      this.changed(script);
    }
    return script;
  }

  /**
   * 画布上的剧本节点：把它的文字拆成镜头，在画布上建一个分镜组，每个镜头一个图片节点。
   * 这里不经过划场和认对象，是给“贴一小段就想看分镜”的人用的；要认真做一集，去剧本划场。
   */
  async breakdown(canvasId: string, nodeId: string): Promise<CanvasDoc> {
    const doc = this.canvases.find(canvasId);
    const node = doc.nodes.find((n) => n.id === nodeId);
    if (!node || node.type !== "script") throw new RequestError("找不到这个剧本节点。");
    const text = node.text?.trim() ?? "";
    if (!text) throw new RequestError("剧本节点里还没有文字。");
    const input: ShotPlanInput = { text, title: node.title, note: "", objects: [], maxSeconds: this.maxSeconds() };
    let planned: PlannedShot[];
    try {
      planned = readShots(await this.ask("把一段剧本拆成镜头。", shotsMessages(input, this.rules("shots"))), input);
    } catch (error) {
      if (error instanceof StoryError) throw new ApiError(error.message, null, error.raw);
      throw error;
    }
    const spot = nextSpot(doc);
    const tag = id();
    const ids = planned.map((_, i) => `shot-${tag}-${i + 1}`);
    return this.canvases.apply(canvasId, [
      ...planned.map((p, i) => ({ type: "add_node", nodeType: "image", id: ids[i], title: `镜头 ${String(i + 1).padStart(2, "0")}`, prompt: shotPrompt(p), ratio: "16:9", count: 1, x: spot.x + (i % 4) * 310, y: spot.y + Math.floor(i / 4) * 390 })),
      { type: "group", ids, title: `分镜 · ${node.title}`, storyboard: true },
    ]);
  }

  /**
   * 把镜头表里的镜头摆到画布上：每个镜头一行，镜头卡 → 关键帧 → 视频；
   * 镜头里出场的角色、场景、道具有主图的，各放一张参考图连到镜头卡上。已经出过的关键帧和视频直接带过来。
   */
  toCanvas(canvasId: string, scriptId: string, shotIds: string[] = []): CanvasDoc {
    const doc = this.canvases.find(canvasId);
    const script = this.find(scriptId);
    if (script.projectId !== doc.projectId) throw new RequestError("这个剧本不在这个项目里。");
    const shots = script.shots.filter((s) => shotIds.length === 0 || shotIds.includes(s.id));
    if (shots.length === 0) throw new RequestError("镜头表里还没有镜头。先在“分镜 · 镜头表”里拆出镜头。");
    if (shots.length > 20) throw new RequestError(`一次最多带 20 个镜头，这次选了 ${shots.length} 个。分几次带。`);
    const spot = nextSpot(doc);
    const tag = id();
    const refs = new Map<string, { nodeId: string; asset: Asset }>();
    for (const shot of shots) {
      for (const objectId of shot.objectIds) {
        const assetId = script.objects.find((o) => o.id === objectId)?.assetId;
        const asset = this.store.data.assets.find((a) => a.id === assetId && !a.deletedAt && a.images[0]);
        if (asset && !refs.has(asset.id)) refs.set(asset.id, { nodeId: `ref-${tag}-${asset.id}`, asset });
      }
    }
    const ops: unknown[] = [...refs.values()].map((r, i) => ({ type: "add_node", nodeType: "image", id: r.nodeId, title: r.asset.name.slice(0, 40), src: r.asset.images[0], w: 180, h: 220, x: spot.x, y: spot.y + i * 250 }));
    const grouped: string[] = [];
    shots.forEach((shot, i) => {
      const n = String(script.shots.indexOf(shot) + 1).padStart(2, "0");
      const y = spot.y + i * 380;
      const [card, frame, video] = [`card-${tag}-${i}`, `frame-${tag}-${i}`, `video-${tag}-${i}`];
      ops.push(
        { type: "add_node", nodeType: "shot", id: card, title: `镜头 ${n}`, text: shot.description, shotSize: shot.size, camera: shot.camera, line: shot.line, seconds: shot.seconds, scriptId: script.id, shotId: shot.id, x: spot.x + 240, y },
        { type: "add_node", nodeType: "image", id: frame, title: `镜头 ${n} 关键帧`, ratio: script.ratio, count: 1, ...(shot.keyframeTaskId ? { taskId: shot.keyframeTaskId } : {}), x: spot.x + 570, y },
        { type: "add_node", nodeType: "video", id: video, title: `镜头 ${n} 视频`, ratio: script.ratio, seconds: shot.seconds, ...(shot.videoTaskId ? { taskId: shot.videoTaskId } : {}), x: spot.x + 900, y },
        { type: "connect", from: card, to: frame },
        { type: "connect", from: card, to: video },
        { type: "connect", from: frame, to: video },
      );
      for (const objectId of shot.objectIds) {
        const ref = refs.get(script.objects.find((o) => o.id === objectId)?.assetId ?? "");
        if (ref) ops.push({ type: "connect", from: ref.nodeId, to: card });
      }
      grouped.push(card, frame, video);
    });
    ops.push({ type: "group", ids: grouped, title: `分镜 · ${script.title}`, storyboard: true });
    return this.canvases.apply(canvasId, ops);
  }

  /**
   * 镜头表里改了一个镜头，画布上从它带过去的镜头卡跟着改：画面、景别、运镜、台词、时长。
   * 镜头表为准：卡上之前改过、还没写回镜头表的地方，会被这边的内容盖掉。
   */
  private syncCards(script: Script, shot: Shot): void {
    for (const doc of this.store.data.canvases.filter((c) => c.projectId === script.projectId)) {
      const patches = doc.nodes
        .filter((n) => n.type === "shot" && n.scriptId === script.id && n.shotId === shot.id)
        .flatMap((n) => {
          const want = { text: shot.description, shotSize: shot.size, camera: shot.camera, line: shot.line, seconds: shot.seconds };
          const changed = Object.fromEntries(Object.entries(want).filter(([k, v]) => (n as unknown as Record<string, unknown>)[k] !== v));
          return Object.keys(changed).length ? [{ type: "update_node", id: n.id, ...changed }] : [];
        });
      if (patches.length) this.canvases.apply(doc.id, patches);
    }
  }

  /**
   * 把画布上镜头卡的结果写回镜头表：卡上改过的画面、景别、运镜、台词、时长，
   * 和它下游图片节点、视频节点最近一次生成的任务。只写带着出处的镜头卡。
   */
  fromCanvas(canvasId: string): { updated: number; missing: number } {
    const doc = this.canvases.find(canvasId);
    let updated = 0;
    let missing = 0;
    const touched = new Set<Script>();
    for (const card of doc.nodes.filter((n) => n.type === "shot" && n.scriptId && n.shotId)) {
      const script = this.store.data.scripts.find((s) => s.id === card.scriptId && s.projectId === doc.projectId);
      const shot = script?.shots.find((s) => s.id === card.shotId);
      if (!script || !shot) {
        missing += 1;
        continue;
      }
      const children = doc.edges.filter((e) => e.from === card.id).flatMap((e) => doc.nodes.find((n) => n.id === e.to) ?? []);
      const frame = children.find((n) => n.type === "image" && n.taskId)?.taskId;
      const video = children.find((n) => n.type === "video" && n.taskId)?.taskId;
      const before = JSON.stringify(shot);
      if (card.text?.trim()) shot.description = card.text.trim().slice(0, 1000);
      if ((SHOT_SIZES as readonly string[]).includes(card.shotSize ?? "")) shot.size = card.shotSize as ShotSize;
      if (CAMERA_MOVES.some((c) => c.id === card.camera)) shot.camera = card.camera!;
      if (typeof card.line === "string") shot.line = card.line.slice(0, 500);
      if (card.seconds) shot.seconds = Math.min(120, Math.max(1, Math.round(card.seconds)));
      if (frame && frame !== shot.keyframeTaskId) {
        shot.keyframeTaskId = frame;
        shot.review = undefined;
      }
      if (video) shot.videoTaskId = video;
      if (JSON.stringify(shot) !== before) {
        updated += 1;
        touched.add(script);
      }
    }
    for (const script of touched) this.changed(script);
    return { updated, missing };
  }

  private changed(script: Script): void {
    script.updatedAt = new Date().toISOString();
    this.store.save();
    this.tasks.emit("change");
  }
}
