import type { ReactNode } from "react";
import { Link, NavLink, Outlet, Route, Routes, useLocation } from "react-router";
import { ALL_SCREENS, AREAS, SETTINGS, type Screen } from "./nav";
import { useApp } from "./api";
import { Icon, Num } from "./ui";
import { QuickGenerate } from "./pages/QuickGenerate";
import { Tasks } from "./pages/Tasks";
import { Models } from "./pages/Models";
import { NotBuilt } from "./pages/NotBuilt";

const BUILT: Record<string, ReactNode> = {
  "/": <QuickGenerate />,
  "/settings/models": <Models />,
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
  const { state, offline } = useApp();
  const inSettings = pathname.startsWith("/settings");
  const area = inSettings ? null : AREAS.find((a) => a.screens.some((s) => s.path === pathname));
  const tabs: Screen[] = inSettings ? SETTINGS : (area?.screens ?? []);
  const active = state?.tasks.filter((t) => t.status === "running" || t.status === "queued" || t.status === "awaiting_approval").length ?? 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-side">
          <Link to="/" className="logo" aria-label="回到快速生成">
            <Icon name="play" />
          </Link>
          <span className="brand">多媒体工作台</span>
        </div>
        <nav className="areas" aria-label="工作区">
          {AREAS.map((a) => (
            <Link key={a.label} to={a.screens[0]!.path} className={a === area ? "on" : ""} aria-current={a === area ? "page" : undefined}>
              {a.label}
            </Link>
          ))}
        </nav>
        <div className="topbar-side end">
          <NavLink to="/tasks" className={({ isActive }) => `btn${isActive ? " primary" : ""}`}>
            任务
            {active > 0 && <span className="tag ink"><Num>{active}</Num></span>}
          </NavLink>
          <Link to="/settings/models" className={`btn${inSettings ? " primary" : ""}`}>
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
