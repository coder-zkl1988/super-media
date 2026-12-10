import { Suspense, lazy, type ReactNode } from "react";
import { Link, NavLink, Outlet, Route, Routes, useLocation } from "react-router";
import { ALL_SCREENS, AREAS, SETTINGS, type Screen } from "./nav";
import { useApp } from "./api";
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
import { DirectorPage, FootagePage, ReferencePage, SpecialPage } from "./pages/Director";
import { ExtendPage, ImportPage } from "./pages/Extend";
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
  "/assets/import": <ImportPage />,
  "/settings/plugins": <ExtendPage />,
  "/director/reference": <ReferencePage />,
  "/director/footage": <FootagePage />,
  "/director/special": <SpecialPage />,
  "/edit/versions": <VersionsPage />,
  "/edit/delivery": <DeliveryPage />,
  "/story/audio": <Audio />,
  "/story/character": <Character />,
};

export function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route path="/tasks" element={<Tasks />} />
        {ALL_SCREENS.map((screen) => (
          <Route key={screen.path} path={screen.path} element={BUILT[screen.path] ?? <NotBuilt screen={screen} />} />
        ))}
        <Route path="*" element={<NotBuilt screen={{ path: "", label: "没有这个页面" }} />} />
      </Route>
    </Routes>
  );
}

function Shell() {
  const { pathname } = useLocation();
  const { state, offline, project, setProject } = useApp();
  const inSettings = pathname.startsWith("/settings");
  const area = inSettings ? null : AREAS.find((a) => a.screens.some((s) => s.path === pathname));
  const tabs: Screen[] = inSettings ? SETTINGS : (area?.screens ?? []);
  const active = state?.tasks.filter((t) => t.status === "running" || t.status === "queued" || t.status === "awaiting_approval").length ?? 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-side">
          <Link to="/" className="logo" aria-label="回到快速生成">
            <Sticker name="play" size={34} />
          </Link>
          <span className="brand">多媒体工作台</span>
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
