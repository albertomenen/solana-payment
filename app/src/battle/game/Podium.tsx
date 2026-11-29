// Podio: los 3 mejores en escalones + la tabla, por fichas o por mejor racha.
import { useEffect, useState } from "react";
import { Board, BoardRow, MIN_BETS_PODIUM, Profile, TIERS, backend, tierOf } from "../backend";
import { tr } from "../../i18n";
import { Chip, fmtChips } from "./Bet";

type Tab = "chips" | "streak";

export function Podium({ profile, onClose }: { profile: Profile | null | undefined; onClose: () => void }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<Tab>("chips");

  useEffect(() => {
    backend.leaderboard().then(setBoard).catch((e: Error) => setErr(e.message));
  }, []);

  const rows: BoardRow[] = board ? (tab === "chips" ? board.top : board.streaks) : [];
  const value = (r: BoardRow) => (tab === "chips" ? <><Chip />{fmtChips(r.balance)}</> : <>🔥 {r.best_streak}</>);
  const me = (r: BoardRow) => profile != null && r.name.toLowerCase() === profile.name.toLowerCase();
  // Orden visual de los escalones: 2.º, 1.º, 3.º
  const steps = [1, 0, 2].map((i) => ({ i, r: rows[i] }));

  return (
    <div className="sheet-bg" onClick={onClose}>
      <div className="sheet podium-sheet" onClick={(e) => e.stopPropagation()}>
        <button className="sheet-x" onClick={onClose} aria-label={tr("Cerrar", "Close")}>✕</button>
        <div className="sheet-title">🏆 {tr("PODIO", "PODIUM")}</div>
        <div className="tabs">
          <button className={tab === "chips" ? "on" : ""} onClick={() => setTab("chips")}><Chip /> {tr("Fichas", "Chips")}</button>
          <button className={tab === "streak" ? "on" : ""} onClick={() => setTab("streak")}>🔥 {tr("Rachas", "Streaks")}</button>
        </div>

        {!board && !err && <div className="bet-loading"><div className="spinner" /></div>}
        {err && <div className="bet-err">{err}</div>}

        {board && (
          <>
            <div className="podium" key={tab}>
              {steps.map(({ i, r }) => (
                <div key={i} className={`step s${i + 1} ${r && me(r) ? "me" : ""}`}>
                  {r ? (
                    <>
                      <div className="step-medal">{["🥇", "🥈", "🥉"][i]}</div>
                      <div className="step-name">{r.name}</div>
                      <div className="step-val">{value(r)}</div>
                    </>
                  ) : <div className="step-name empty">—</div>}
                  <div className="step-block"><span>{i + 1}</span></div>
                </div>
              ))}
            </div>

            {rows.length > 3 && (
              <ol className="board" start={4}>
                {rows.slice(3).map((r, k) => (
                  <li key={k} className={me(r) ? "me" : ""}>
                    <span className="pos">{k + 4}</span>
                    <span className="nm">{tierOf(r.balance).icon} {r.name}</span>
                    <span className="val">{value(r)}</span>
                  </li>
                ))}
              </ol>
            )}
            {rows.length === 0 && (
              <p className="board-empty">{tr("Aún no hay nadie. ¡Sé el primero en subir al podio!", "Nobody here yet. Be the first on the podium!")}</p>
            )}

            {profile && (
              <div className="board-me">
                <span>{tr("Tú", "You")}: <b>{profile.name}</b></span>
                <span>{profile.rank ? `#${profile.rank} · ` : ""}<Chip />{fmtChips(profile.balance)} · 🔥 {profile.best_streak}</span>
              </div>
            )}
            <p className="board-note">
              {tr(`Para entrar en el podio de fichas hacen falta ${MIN_BETS_PODIUM} apuestas. ${board.players} jugadores.`,
                  `${MIN_BETS_PODIUM} bets needed to enter the chips podium. ${board.players} players.`)}
              {" "}
              {tr("El podio se actualiza cada pocos minutos", "The podium updates every few minutes")}
              {board.updated && Date.parse(board.updated) > 0
                ? ` (${tr("hace", "")} ${Math.max(1, Math.round((Date.now() - Date.parse(board.updated)) / 60_000))} min${tr("", " ago")}).`
                : "."}
            </p>
            <div className="tiers">
              {TIERS.map((t) => (
                <span key={t.name} style={{ color: t.color }}>{t.icon} {t.name} <small>{fmtChips(t.min)}+</small></span>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
