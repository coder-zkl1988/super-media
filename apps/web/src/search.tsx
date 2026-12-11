import { Sticker } from "./ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { AREAS, SETTINGS } from "./nav";
import { useApp, type AppState } from "./api";

/** 搜索框里的一条：去哪个页面，或者打开哪个东西。 */
interface Hit {
  key: string;
  kind: string;
  title: string;
  hint: string;
  go: () => void;
}

/** 记住“打开哪一个”，页面自己从 localStorage 读。和剪辑、分镜页面用的是同一个键。 */
function remember(key: string, id: string) {
  try {
    localStorage.setItem(key, id);
  } catch {
    // 记不住就让页面自己挑。
  }
}

/** 不分大小写，去掉空格；中文按字比。 */
function norm(text: string): string {
  return text.toLowerCase().replace(/\s+/g, "");
}

/**
 * 每个词都要在标题、关键词或说明里出现。标题开头对上最靠前，其次是标题里有、关键词正好是这个词、
 * 关键词以它开头，最后才是只在说明里沾边的（比如搜“字幕”，“文字剪辑”排在带“去字幕”的“视频生成”前面）。
 */
function score(query: string[], title: string, extra: string, keywords: string[] = []): number {
  const t = norm(title);
  const keys = keywords.map(norm);
  const all = `${t}|${keys.join("|")}|${norm(extra)}`;
  if (!query.every((q) => all.includes(q))) return -1;
  return query.reduce((sum, q) => sum + (t.startsWith(q) ? 4 : t.includes(q) ? 3 : keys.includes(q) ? 2.5 : keys.some((k) => k.startsWith(q)) ? 1.5 : 1), 0);
}

function hits(state: AppState, projectId: string | undefined, text: string, navigate: (to: string) => void, setProject: (id: string) => void): Hit[] {
  const query = text.split(/\s+/).map(norm).filter(Boolean);
  const out: Array<Hit & { score: number }> = [];
  const add = (hit: Hit, title: string, extra: string, bonus = 0, keywords: string[] = []) => {
    const s = query.length ? score(query, title, extra, keywords) : 0;
    if (s >= 0) out.push({ ...hit, score: s + bonus });
  };
  for (const area of AREAS) {
    for (const screen of area.screens) {
      add({ key: `p${screen.path}`, kind: "功能", title: `${area.label} · ${screen.label}`, hint: (screen.keywords ?? []).slice(0, 4).join("、"), go: () => navigate(screen.path) }, screen.label, area.label, 1, screen.keywords);
    }
  }
  for (const screen of SETTINGS) {
    add({ key: `p${screen.path}`, kind: "功能", title: `设置 · ${screen.label}`, hint: (screen.keywords ?? []).slice(0, 4).join("、"), go: () => navigate(screen.path) }, screen.label, "设置", 1, screen.keywords);
  }
  add({ key: "p/tasks", kind: "功能", title: "任务中心", hint: "所有生成任务、花费", go: () => navigate("/tasks") }, "任务中心", "任务 花费 排队", 1);
  // 素材只在有字可搜的时候列，不然一打开就是一大串。
  if (query.length) {
    for (const p of state.projects.filter((x) => !x.archived)) {
      add({ key: `j${p.id}`, kind: "项目", title: p.name, hint: p.id === projectId ? "现在的项目" : "切到这个项目", go: () => setProject(p.id) }, p.name, p.note);
    }
    for (const a of state.assets.filter((x) => !x.deletedAt && (x.projectId === projectId || x.projectId === null))) {
      add({ key: `a${a.id}`, kind: "资产", title: a.name, hint: `${a.code}${a.folder ? ` · ${a.folder}` : ""}`, go: () => navigate(`/assets?open=${encodeURIComponent(a.id)}`) }, a.name, `${a.code} ${a.tags.join(" ")} ${a.folder ?? ""} ${a.description.slice(0, 200)}`);
    }
    for (const t of state.timelines.filter((x) => x.projectId === projectId)) {
      add({ key: `t${t.id}`, kind: "时间线", title: t.title, hint: "在剪辑里打开", go: () => (remember("super-media.timeline", t.id), navigate("/edit")) }, t.title, "时间线");
    }
    for (const c of state.canvases.filter((x) => x.projectId === projectId)) {
      add({ key: `c${c.id}`, kind: "画布", title: c.title, hint: `${c.nodes.length} 个节点`, go: () => navigate(`/canvas?canvas=${encodeURIComponent(c.id)}`) }, c.title, "画布");
    }
    for (const s of state.scripts.filter((x) => x.projectId === projectId)) {
      add({ key: `s${s.id}`, kind: "剧本", title: s.title, hint: `${s.shots.length} 个镜头`, go: () => (remember("super-media.script", s.id), navigate("/story")) }, s.title, "剧本 镜头表");
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 30);
}

/**
 * 顶栏的“找功能或素材”：Ctrl/⌘ + K 打开。能找页面（按名字和“我要干什么”的说法），
 * 也能找这个项目里的资产、时间线、画布、剧本，和别的项目。
 */
export function SearchBox() {
  const { state, project, setProject } = useApp();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (open) {
      setText("");
      setAt(0);
      requestAnimationFrame(() => input.current?.focus());
    }
  }, [open]);

  const list = useMemo(() => (state ? hits(state, project?.id, text, navigate, setProject) : []), [state, project?.id, text, navigate, setProject]);
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  const pick = (hit: Hit | undefined) => {
    if (!hit) return;
    setOpen(false);
    hit.go();
  };

  return (
    <>
      <button ref={opener} type="button" className="btn search-open" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label="找功能或素材" title="找功能或素材（Ctrl/⌘ + K）">
        <Sticker name="search" size={19} />
        <span className="search-label">找功能或素材</span>
        <kbd>Ctrl K</kbd>
      </button>
      {open && (
        <div className="search-scrim" onPointerDown={(e) => e.target === e.currentTarget && close()}>
          <div className="search-panel card" role="dialog" aria-modal="true" aria-label="找功能或素材">
            <input
              ref={input}
              className="input"
              role="combobox"
              aria-expanded="true"
              aria-controls="search-list"
              aria-activedescendant={list[at] ? `search-${list[at]!.key}` : undefined}
              aria-label="要找什么"
              placeholder="比如：抠图、字幕、导出，或者资产、时间线的名字"
              value={text}
              onChange={(e) => (setText(e.target.value), setAt(0))}
              onKeyDown={(e) => {
                if (e.key === "Escape") return (e.preventDefault(), close());
                if (e.key === "ArrowDown") return (e.preventDefault(), setAt((i) => Math.min(list.length - 1, i + 1)));
                if (e.key === "ArrowUp") return (e.preventDefault(), setAt((i) => Math.max(0, i - 1)));
                if (e.key === "Enter" && !e.nativeEvent.isComposing) return (e.preventDefault(), pick(list[at]));
              }}
            />
            <ul id="search-list" className="search-list" role="listbox" aria-label="找到的">
              {list.length === 0 && <li className="meta">没找到。换个说法试试，比如“去字幕”“切短片”。</li>}
              {list.map((hit, i) => (
                <li key={hit.key} id={`search-${hit.key}`} role="option" aria-selected={i === at} className={i === at ? "on" : ""} onPointerMove={() => setAt(i)} onClick={() => pick(hit)}>
                  <span className="tag">{hit.kind}</span>
                  <span className="name">{hit.title}</span>
                  <span className="meta">{hit.hint}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
