import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ASSET_KIND_LABEL, CANVAS_BACKGROUNDS, type AssetKind, type CanvasBackground } from "@super-media/core";
import { call, upload, useAction, useApp } from "../api";
import { chooseTheme, useThemeChoice, type ThemeChoice } from "../theme";
import { ErrorNote, Num, Seg, Switch } from "../ui";

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1000)} KB`);

interface Storage {
  dir: string;
  total: { count: number; bytes: number };
  groups: Array<{ id: string; label: string; count: number; bytes: number }>;
  orphans: { count: number; bytes: number };
  exports: { count: number; bytes: number };
  disk: { free: number; total: number } | null;
}

/** 设置 → 扩展与存储：让外面的智能体连进来、能扩展的地方、占了多少磁盘。 */
export function ExtendPage() {
  const { state } = useApp();
  if (!state) return <main className="page" aria-busy="true" />;
  return (
    <main className="page">
      <div className="col main">
        <Mcp />
        <section className="card">
          <h2>怎么扩展</h2>
          <p className="muted">本程序不装“插件”——插件就是别人写的代码，在你的电脑上、拿着你的密钥运行，这个风险我们不想替你担。能扩展的地方都是不执行代码的：</p>
          <ul className="diff">
            <li>
              <strong>接新的模型服务</strong>：在<Link to="/settings/models">模型与接口</Link>里填地址和密钥。接口格式不一样的，用“自己写格式”把请求和返回的样子描述出来，不用写代码。
            </li>
            <li>
              <strong>教它新的做法</strong>：在<Link to="/settings/agents">智能体与技能</Link>里写一个技能，写清楚什么时候用、怎么做；也可以在对话里让智能体把做顺手的流程存成技能。现在有 <Num>{state.skills.length}</Num> 份。
            </li>
            <li>
              <strong>让别的智能体来操作</strong>：打开上面的“外部智能体接入”。
            </li>
            <li>
              <strong>改程序本身</strong>：代码是开源的（AGPL-3.0）。
            </li>
          </ul>
        </section>
      </div>
      <div className="col side" style={{ flex: "1 1 360px" }}>
        <Looks />
        <StoragePanel />
        <Backup />
      </div>
    </main>
  );
}

function Mcp() {
  const [status, setStatus] = useState<{ enabled: boolean; token: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const action = useAction();
  useEffect(() => {
    void action.run(async () => setStatus(await call("GET", "/api/mcp")));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const url = `${window.location.origin}/mcp`;
  const config = status?.token ? JSON.stringify({ mcpServers: { "super-media": { type: "http", url, headers: { Authorization: `Bearer ${status.token}` } } } }, null, 2) : "";
  return (
    <section className="card">
      <div className="row between">
        <h2 id="mcp-title">外部智能体接入（MCP）</h2>
        <Switch on={!!status?.enabled} labelledBy="mcp-title" onChange={(enabled) => void action.run(async () => setStatus(await call("PUT", "/api/mcp", { enabled })))} />
      </div>
      <p className="muted">打开后，Claude Code、Cursor 这类支持 MCP 的智能体可以连进来。它能看项目、时间线和画布，能提改动，能请你生成图片。</p>
      <ul className="diff">
        <li>它提的改动不会直接生效：会出现在那条时间线或那张画布的“助手”里，你点同意才执行。不管“放手程度”设成什么都一样。</li>
        <li>它请你生成的任务一律停在“等你确认”，你在任务中心点了才开始、才花钱。</li>
        <li>它拿不到你的模型密钥，也不能删东西、导出、改设置。</li>
        <li>只有这台电脑上的程序连得进来，而且要带下面的令牌。</li>
      </ul>
      <ErrorNote error={action.error} />
      {status?.enabled && status.token && (
        <>
          <div className="field">
            <label htmlFor="mcp-url">地址</label>
            <input id="mcp-url" className="input mono" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          </div>
          <div className="field">
            <label htmlFor="mcp-config">配置（贴到智能体的 MCP 设置里；各家的写法可能略有不同）</label>
            <textarea id="mcp-config" className="input mono raw-edit" readOnly rows={10} value={config} onFocus={(e) => e.currentTarget.select()} />
          </div>
          <div className="row">
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                void navigator.clipboard.writeText(config);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "已复制" : "复制配置"}
            </button>
            <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => void action.run(async () => setStatus(await call("POST", "/api/mcp/token")))}>
              换一个令牌（旧的马上失效）
            </button>
          </div>
          <span className="meta">令牌等于这扇门的钥匙，别发给别人、别提交到代码仓库。关掉开关，令牌就作废。</span>
        </>
      )}
    </section>
  );
}

function StoragePanel() {
  const { state } = useApp();
  const [report, setReport] = useState<Storage | null>(null);
  const [done, setDone] = useState("");
  const action = useAction();
  const load = () => action.run(async () => setReport(await call("GET", "/api/storage")));
  useEffect(() => {
    void load();
  }, [state?.exports.length, state?.tasks.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const clean = (what: "orphans" | "exports" | "proxies") =>
    action.run(async () => {
      const result = await call<{ removed: number; bytes: number }>("POST", "/api/storage/clean", { what });
      setDone(`删了 ${result.removed} 个文件，腾出 ${size(result.bytes)}。`);
      setReport(await call("GET", "/api/storage"));
    });
  return (
    <section className="card">
      <h2>存储</h2>
      {report && (
        <>
          <div className="measure" style={{ gridTemplateColumns: "1fr" }}>
            <div>
              <Num className="big">{size(report.total.bytes)}</Num>
              <span className="meta">
                {report.total.count} 个媒体文件{report.disk ? ` · 磁盘还剩 ${size(report.disk.free)}` : ""}
              </span>
            </div>
          </div>
          {report.groups.map((g) => (
            <div key={g.id} className="row between" style={{ padding: "4px 0" }}>
              <span className="muted">
                {g.label} <span className="meta">{g.count} 个</span>
              </span>
              <Num>{size(g.bytes)}</Num>
            </div>
          ))}
          <div className="hr" />
          <span className="name">没人用的文件</span>
          <span className="meta">
            {report.orphans.count} 个，{size(report.orphans.bytes)}。指的是不在任何任务、资产、画布、时间线、导出记录里的文件——包括导入之后一直没用上的、删掉任务后留下的。十分钟内的新文件不算。
          </span>
          <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} disabled={action.busy || report.orphans.count === 0} onClick={() => void clean("orphans")}>
            删掉这 {report.orphans.count} 个
          </button>
          <span className="name">剪辑用的轻量副本</span>
          <span className="meta">
            {report.groups.find((g) => g.id === "proxy")?.count ?? 0} 个，{size(report.groups.find((g) => g.id === "proxy")?.bytes ?? 0)}。清掉以后剪辑预览用原片，可能卡一点；要的时候在时间线上再做一份。导出一直用原片，不受影响。
          </span>
          <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} disabled={action.busy || !report.groups.find((g) => g.id === "proxy")?.count} onClick={() => void clean("proxies")}>
            清掉轻量副本
          </button>
          <span className="name">导出的成片</span>
          <span className="meta">
            {report.exports.count} 个，{size(report.exports.bytes)}。需要的先下载，或者从数据目录里拷走。
          </span>
          <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} disabled={action.busy || report.exports.count === 0} onClick={() => void clean("exports")}>
            全部删掉
          </button>
          {done && <div className="notice">{done}</div>}
          <div className="hr" />
          <span className="name">数据在哪</span>
          <span className="mono">{report.dir}</span>
          <span className="meta">项目、时间线、任务记录、密钥和所有媒体文件都在这个目录里。要备份或者换电脑，关掉程序后把整个目录拷走就行。密钥在里面的 secrets.json，别一起发给别人。没有做回收站和自动备份。</span>
        </>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 界面：主题记在这台浏览器里；画布背景是新画布的默认底，单张画布还能自己改。 */
function Looks() {
  const { state } = useApp();
  const theme = useThemeChoice();
  const action = useAction();
  if (!state) return null;
  return (
    <section className="card" aria-label="界面">
      <h2>界面</h2>
      <div className="row between">
        <span style={{ fontWeight: 500 }}>主题</span>
        <Seg<ThemeChoice> small label="主题" value={theme} onChange={chooseTheme} options={[{ value: "system", label: "跟系统" }, { value: "light", label: "浅色" }, { value: "dark", label: "深色" }]} />
      </div>
      <div className="row between">
        <span style={{ fontWeight: 500 }}>画布背景</span>
        <Seg<CanvasBackground> small label="画布背景" value={state.settings.canvasBackground ?? "dots"} onChange={(canvasBackground) => void action.run(() => call("PUT", "/api/settings", { canvasBackground }))} options={CANVAS_BACKGROUNDS.map((b) => ({ value: b.value, label: b.label }))} />
      </div>
      <span className="meta">主题只记在这台浏览器里。画布背景是没单独设过的画布用的底，某张画布想不一样，在它的菜单里改。手机和平板会自动换成窄屏布局，不用设。</span>
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 备份：所有项目各打一个 .smproj，再装进一个 zip。 */
function Backup() {
  const { state } = useApp();
  return (
    <section className="card" aria-label="备份">
      <h2>备份</h2>
      <span className="meta">作品、密钥都只存在这台电脑上，换电脑前记得导出。没有做自动备份到云盘。</span>
      <div className="row">
        <a className="btn sm" href="/api/export-all" download aria-disabled={!state?.projects.length}>
          导出全部作品
        </a>
        <Link className="btn quiet sm" to="/assets/projects">
          导入（去项目列表）
        </Link>
      </div>
      <span className="meta">每个项目一个 .smproj，装在一个 zip 里；在项目列表里点“导入旧工程”一个个导回去。密钥不在里面，换电脑后要重新填。整个包最多 2GB，超出的项目会写在包里的说明里，单独导出。</span>
    </section>
  );
}

/** 资产 → 导入：把电脑上的图片批量变成资产。 */
/**
 * 把一批图片导成资产。设计稿里没有单独的导入页，这块放在资产库里（“导入图片”）；
 * 视频和声音在剪辑的素材栏里导入。
 */
export function ImportImages({ onClose }: { onClose: () => void }) {
  const { state, project } = useApp();
  const [kind, setKind] = useState<AssetKind>("image");
  const [progress, setProgress] = useState("");
  const [made, setMade] = useState<Array<{ name: string; url: string }>>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const action = useAction();
  if (!state || !project) return null;
  const run = (files: File[]) =>
    action.run(async () => {
      const bad: string[] = [];
      for (const [i, file] of files.entries()) {
        setProgress(`正在导入第 ${i + 1} / ${files.length} 个`);
        try {
          const saved = await upload(file);
          if ((saved.kind ?? "image") !== "image") throw new Error("不是图片");
          const name = file.name.replace(/\.[^.]+$/, "").slice(0, 40) || "导入的图片";
          await call("POST", "/api/assets", { projectId: project.id, kind, name, description: "", image: saved.url });
          setMade((list) => [{ name, url: saved.url }, ...list]);
        } catch (error) {
          bad.push(`${file.name}：${error instanceof Error ? error.message : "没导进来"}`);
        }
      }
      setSkipped(bad);
      setProgress("");
    });
  return (
    <section className="card" aria-label="导入图片">
      <div className="row between">
        <span className="name">把图片导进资产库</span>
        <button type="button" className="btn quiet sm" onClick={onClose}>
          收起
        </button>
      </div>
      <p className="muted">一次可以选很多张。每张图变成这个项目里的一个资产，名字用文件名，之后在详情里补设定文字。生成时引用它，图会当参考图发给模型。</p>
        <div className="row">
          <label className="pill">
            导成
            <select value={kind} onChange={(e) => setKind(e.target.value as AssetKind)}>
              {(["image", "character", "scene", "prop", "style"] as AssetKind[]).map((k) => (
                <option key={k} value={k}>
                  {ASSET_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn primary" disabled={action.busy} onClick={() => input.current?.click()}>
            {progress || "选图片"}
          </button>
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length) void run(files);
            }}
          />
        </div>
        <ErrorNote error={action.error} />
        {skipped.length > 0 && (
          <div className="notice warn" style={{ fontWeight: 400 }}>
            有 {skipped.length} 个没导进来：{skipped.join("；")}
          </div>
        )}
        {made.length > 0 && (
          <>
            <span className="meta">导进来 {made.length} 张，已经在下面的列表里了。</span>
            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))" }}>
              {made.map((m) => (
                <figure key={m.url} className="stack" style={{ margin: 0 }}>
                  <img src={m.url} alt={m.name} style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: 8 }} />
                  <figcaption className="meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {m.name}
                  </figcaption>
                </figure>
              ))}
            </div>
          </>
        )}
      <div className="notice">只导图片。视频和声音在“剪辑”的素材栏里导入。设计稿（Figma、Sketch）、网址、演示稿的导入没有做：它们要么需要对方的账号授权，要么要让本程序去抓任意网址。可以先在那些软件里把画面导出成图片，再从这里导进来。</div>
    </section>
  );
}
