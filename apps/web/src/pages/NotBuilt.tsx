import { Link } from "react-router";
import type { Screen } from "../nav";
import { Sticker } from "../ui";

/**
 * 还没做的界面。如实说明没做、计划第几阶段做、做好后能干什么，
 * 不放一个点了没反应的空壳。
 */
export function NotBuilt({ screen }: { screen: Screen }) {
  return (
    <main className="page">
      <section className="card" style={{ flex: "1 1 100%", maxWidth: 560, margin: "40px auto", gap: 12 }}>
        <Sticker name="empty" size={64} className="hero-sticker" />
        <span className="kicker">{screen.phase ? `PHASE ${screen.phase}` : "NOT FOUND"}</span>
        <h1 className="title-xl">{screen.label}</h1>
        {screen.phase ? (
          <>
            <p className="muted">这个界面还没做，计划在第 {screen.phase} 阶段完成。做好之后可以：</p>
            <ul style={{ margin: 0, paddingLeft: 18 }} className="muted">
              {screen.will?.map((line) => <li key={line}>{line}</li>)}
            </ul>
          </>
        ) : (
          <p className="muted">地址可能输错了。</p>
        )}
        <div className="row">
          <Link to="/" className="btn primary">
            去快速生成
          </Link>
        </div>
      </section>
    </main>
  );
}
