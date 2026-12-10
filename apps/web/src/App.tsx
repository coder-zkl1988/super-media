import { Suspense, lazy, useEffect, useRef, type ReactNode } from "react";
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation } from "react-router";
import { ALL_SCREENS, AREAS, MOVED, SETTINGS, type Screen } from "./nav";
import { useApp, useSaving, type AppState } from "./api";
import { SearchBox } from "./search";
import { Num, Sticker } from "./ui";
import { ThemeToggle } from "./theme";
import { QuickGenerate } from "./pages/QuickGenerate";
import { Tasks } from "./pages/Tasks";
import { Models } from "./pages/Models";
import { NotBuilt } from "./pages/NotBuilt";
import { Lab } from "./pages/Lab";
import { Assets } from "./pages/Assets";
import { Projects } from "./pages/Projects";
import { Agents } from "./pages/Agents";

import { Canvas } from "./pages/Canvas";
import { ImageTools } from "./pages/ImageTools";
import { VideoGen } from "./pages/VideoGen";
import { Scenes } from "./pages/Scenes";
import { Shots } from "./pages/Shots";
import { Edit } from "./pages/Edit";
import { ColorPage, MixerPage, TranscriptPage } from "./pages/Finish";
import { DeliveryPage, MotionPage, VersionsPage } from "./pages/Deliver";
import { DirectorPage, FootagePage, ReferencePage } from "./pages/Director";
import { ExtendPage } from "./pages/Extend";
// 3D 导演台带着一整个 three.js，用到的时候再加载，别拖慢别的页面。
const Stage3D = lazy(() => import("./pages/Stage3D").then((m) => ({ default: m.Stage3D })));
import { Audio } from "./pages/Audio";
import { Character } from "./pages/Character";

const BUILT: Record<string, ReactNode> = {
  "/": <QuickGenerate />,
  "/settings/models": <Models />,
  "/lab": <Lab />,
  "/assets": <Assets />,
  "/assets/projects": <Projects />,
  "/settings/agents": <Agents />,
  "/canvas": <Canvas />,
  "/canvas/image-tools": <ImageTools />,
  "/story": <Shots />,
  "/story/scenes": <Scenes />,
  "/story/video": <VideoGen />,
  "/edit": <Edit />,
  "/edit/transcript": <TranscriptPage />,
  "/edit/color": <ColorPage />,
  "/edit/mixer": <MixerPage />,
  "/edit/motion": <MotionPage />,
  "/director": <DirectorPage />,
  "/canvas/director-3d": (
    <Suspense fallback={<main className="lab" aria-busy="true" />}>
      <Stage3D />
    </Suspense>
  ),
  "/settings/plugins": <ExtendPage />,
  "/director/reference": <ReferencePage />,
  "/director/footage": <FootagePage />,
  "/edit/versions": <VersionsPage />,
  "/edit/delivery": <DeliveryPage />,
  "/story/audio": <Audio />,
  "/assets/character": <Character />,
};

export function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route path="/tasks" element={<Tasks />} />
        {Object.entries(MOVED).map(([from, to]) => (
          <Route key={from} path={from} element={<Moved to={to} />} />
        ))}
        {ALL_SCREENS.map((screen) => (
          <Route key={screen.path} path={screen.path} element={BUILT[screen.path] ?? <NotBuilt screen={screen} />} />
        ))}
        <Route path="*" element={<NotBuilt screen={{ path: "", label: "没有这个页面" }} />} />
      </Route>
    </Routes>
  );
}

/** 搬过家的页面：带着原来的查询参数转过去。 */
function Moved({ to }: { to: string }) {
  const { search } = useLocation();
  const [path, own] = to.split("?") as [string, string | undefined];
  const merged = new URLSearchParams(own);
  new URLSearchParams(search).forEach((v, k) => merged.set(k, v));
  const query = merged.toString();
  return <Navigate replace to={query ? `${path}?${query}` : path} />;
}

/** 顶栏上的“已自动保存”：东西一改就存到本机，这里只说最近一次存没存上。 */
function SaveState() {
  const { pending, failed } = useSaving();
  return (
    <span className={`save-state${failed ? " bad" : ""}`} role="status">
      {pending ? "正在保存…" : failed ? "上一次没存上" : "已自动保存"}
    </span>
  );
}

/**
 * “做完响一声提醒我”：哪段对话从“在做”变成停下来，就响一声；浏览器允许通知的话再弹一个。
 * 只在这个页面开着时有效，关了浏览器就不会提醒。
 */
function useDoneChime(state: AppState | null): void {
  const was = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!state) return;
    const now = new Set(state.chats.filter((c) => c.running).map((c) => c.id));
    const finished = [...was.current].filter((id) => !now.has(id));
    was.current = now;
    if (!finished.length || !state.settings.agent?.notify) return;
    try {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.frequency.value = 880;
      gain.gain.setValueAtTime(0.15, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.4);
      tone.connect(gain).connect(audio.destination);
      tone.start();
      tone.stop(audio.currentTime + 0.4);
      tone.onended = () => void audio.close();
    } catch {
      // 浏览器不让出声就算了。
    }
    if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.hidden) {
      const title = state.chats.find((c) => c.id === finished[0])?.title ?? "助手";
      new Notification("助手做完了", { body: `“${title}”这一轮做完了，回来看看。` });
    }
  }, [state]);
}

function Shell() {
  const { pathname } = useLocation();
  const { state, offline, project, setProject } = useApp();
  useDoneChime(state);
  const inSettings = pathname.startsWith("/settings");
  const area = inSettings ? null : AREAS.find((a) => a.screens.some((s) => s.path === pathname));
  // 不放在页签上的页面按设计稿从别处进来；图片工具正打开时才在页签上露出来。
  const tabs: Screen[] = inSettings ? SETTINGS : (area?.screens ?? []).filter((s) => !s.hidden || (s.hidden === "unless-here" && s.path === pathname));
  const active = state?.tasks.filter((t) => t.status === "running" || t.status === "queued" || t.status === "awaiting_approval").length ?? 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-side">
          <Link to="/" className="logo" aria-label="回到快速生成">
            <Sticker name="play" size={34} />
          </Link>
          <span className="brand">多媒体工作台</span>
          <SaveState />
          {state && project && (
            <label className="pill" style={{ height: 30 }}>
              <span className="sr">当前项目</span>
              <select value={project.id} onChange={(e) => setProject(e.target.value)}>
                {state.projects.filter((p) => !p.archived).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <nav className="areas" aria-label="工作区">
          {AREAS.map((a) => (
            <Link key={a.label} to={a.screens[0]!.path} className={a === area ? "on" : ""} aria-current={a === area ? "page" : undefined}>
              <Sticker name={a.sticker} size={22} />
              {a.label}
            </Link>
          ))}
        </nav>
        <div className="topbar-side end">
          <SearchBox />
          <NavLink to="/tasks" className={({ isActive }) => `btn${isActive ? " primary" : ""}`}>
            <Sticker name="list" size={20} />
            任务
            {active > 0 && <span className="tag ink"><Num>{active}</Num></span>}
          </NavLink>
          <ThemeToggle />
          <Link to="/settings/models" className={`btn${inSettings ? " primary" : ""}`}>
            <Sticker name="gear" size={20} />
            设置
          </Link>
        </div>
      </header>
      {tabs.length > 1 && (
        <nav className="subnav" aria-label={inSettings ? "设置" : `${area?.label}里的工作区`}>
          {tabs.map((s) => (
            <NavLink key={s.path} to={s.path} end className={({ isActive }) => (isActive ? "on" : "")}>
              {s.label}
            </NavLink>
          ))}
          {/* 剪辑下面随时能去导出成片（交付页上就不用了）。 */}
          {area?.label === "剪辑" && pathname !== "/edit/delivery" && (
            <Link to="/edit/delivery" className="btn primary sm subnav-end">
              导出成片
            </Link>
          )}
        </nav>
      )}
      {offline && (
        <div className="notice bad" role="alert" style={{ margin: "10px 16px 0" }}>
          {offline}
        </div>
      )}
      <Outlet />
    </div>
  );
}
