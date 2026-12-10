import { useEffect, useState } from "react";

/**
 * 浅色和深色。用户没选过就跟系统走；选过就记在这台浏览器里。
 * 取值本身在 styles/app.css 的 :root 和 :root[data-theme="dark"]。
 */
export type Theme = "light" | "dark";
const KEY = "sm-theme";

function saved(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null; // 浏览器不让用本地存储时，就只跟系统走。
  }
}

function system(): Theme {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** 页面一打开就调用，免得先闪一下浅色。 */
export function applyTheme(theme: Theme = saved() ?? system()) {
  document.documentElement.dataset.theme = theme;
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => saved() ?? system());
  useEffect(() => applyTheme(theme), [theme]);
  // 没选过的时候，系统切了就跟着切。
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const query = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => saved() === null && setTheme(system());
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);
  const next: Theme = theme === "dark" ? "light" : "dark";
  const pick = () => {
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // 记不住也照样切，只是下次打开回到系统的设置。
    }
    setTheme(next);
  };
  return (
    <button type="button" className="btn" aria-pressed={theme === "dark"} title={`换成${next === "dark" ? "深色" : "浅色"}`} onClick={pick}>
      {theme === "dark" ? "深色" : "浅色"}
    </button>
  );
}
