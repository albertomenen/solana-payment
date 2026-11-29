// "Memecoin Fighters": juego de lucha arcade con memecoins de Solana.
// Pantallas: título → selección de luchadores → VS → combate → K.O. / ganador.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CoinData, ROSTER, RosterEntry, fetchCoin, fetchRoster, searchCoins } from "../data";
import { BattleEvent, Fighter, TYPE_INFO, hashSeed, makeFighter, maxHp, simulate } from "../engine";
import { buildPortrait, buildSprite, monsterSprite } from "../sprite";
import { LANG, setLang, tr } from "../../i18n";
import { audio } from "./audio";

type Screen = "title" | "select" | "vs" | "fight";
type Side = 0 | 1;

interface Slot {
  status: "empty" | "loading" | "ready" | "error";
  error?: string;
  mint?: string;
  symbol?: string;
  fighter?: Fighter;
  sprite?: string;
}
const EMPTY: Slot = { status: "empty" };
const P_LABEL = ["P1", "P2"] as const;

const fmtUsd = (v: number) =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}K` : v > 0 ? `$${v.toFixed(0)}` : "—";

/** ¿Parece una dirección de Solana (base58, 32–44 caracteres)? */
const isSolAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());

/** Luchadores precargados desde el enlace (?p1=…&p2=…). */
const params = new URLSearchParams(window.location.search);
const PRELOAD = [params.get("p1"), params.get("p2")].map((m) => (m && isSolAddress(m) ? m.trim() : null));

/** Vibración corta en Android (los iPhone la ignoran). */
const buzz = (p: number | number[]) => navigator.vibrate?.(p);

export function Game() {
  const [screen, setScreen] = useState<Screen>("title");
  const [roster, setRoster] = useState<(RosterEntry & { portrait?: string })[]>(
    ROSTER.map((r) => ({ ...r, portrait: monsterSprite(r.mint, "diamante") })),
  );
  const [slots, setSlots] = useState<[Slot, Slot]>([EMPTY, EMPTY]);
  const [active, setActive] = useState<Side>(0);
  const [seed, setSeed] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);

  // Retratos de la plantilla: una petición para todos, luego cada logo pixelado.
  useEffect(() => {
    fetchRoster(ROSTER.map((r) => r.mint))
      .then((list) => {
        setRoster((rs) => rs.map((r) => ({ ...r, ...list.find((l) => l.mint === r.mint) })));
        list.forEach((r) =>
          buildPortrait(r.mint, r.image).then((portrait) =>
            setRoster((rs) => rs.map((x) => (x.mint === r.mint ? { ...x, portrait } : x))),
          ),
        );
      })
      .catch(() => {});
  }, []);

  const pick = useCallback(
    async (mint: string, symbol?: string, side: Side = active) => {
      buzz(10);
      audio.sfx("blip");
      setSlots((s) => (side === 0 ? [{ status: "loading", mint, symbol }, s[1]] : [s[0], { status: "loading", mint, symbol }]));
      const other = (1 - side) as Side;
      setActive(other);
      try {
        const coin: CoinData = await fetchCoin(mint);
        const fighter = makeFighter(coin);
        const { url } = await buildSprite(coin.mint, fighter.type, coin.image, "logo");
        setSlots((s) => {
          const slot: Slot = { status: "ready", mint, symbol: coin.symbol, fighter, sprite: url };
          return side === 0 ? [slot, s[1]] : [s[0], slot];
        });
      } catch (e) {
        setSlots((s) => {
          const slot: Slot = { status: "error", mint, symbol, error: (e as Error).message };
          return side === 0 ? [slot, s[1]] : [s[0], slot];
        });
        setActive(side);
      }
    },
    [active],
  );

  const ready = slots[0].status === "ready" && slots[1].status === "ready";
  const startFight = () => {
    buzz([20, 40, 20]);
    audio.sfx("fight");
    setSeed(hashSeed(slots[0].mint!, slots[1].mint!, String(Date.now())));
    setScreen("vs");
  };

  return (
    <div className={`mf screen-${screen}`}>
      {screen === "title" && <Title roster={roster} onStart={() => {
        buzz(15);
        audio.unlock();
        audio.play("menu");
        audio.sfx("blip");
        setScreen("select");
        PRELOAD.forEach((m, i) => m && pick(m, undefined, i as Side));
      }} />}
      {screen === "select" && (
        <Select
          roster={roster}
          slots={slots}
          active={active}
          setActive={(side: Side) => {
            // Con los dos elegidos, tocar una ficha la vacía para poner otra memecoin.
            if (ready) setSlots((s) => (side === 0 ? [EMPTY, s[1]] : [s[0], EMPTY]));
            setActive(side);
          }}
          pick={pick}
          ready={ready}
          onFight={startFight}
          onSearch={() => setSearchOpen(true)}
        />
      )}
      {screen === "vs" && <Versus slots={slots} onDone={() => setScreen("fight")} />}
      {screen === "fight" && (
        <Fight
          key={seed}
          f={[slots[0].fighter!, slots[1].fighter!]}
          sprites={[slots[0].sprite!, slots[1].sprite!]}
          seed={seed}
          onRematch={() => { setSeed(hashSeed(String(seed), String(Date.now()))); setScreen("vs"); }}
          onSelect={() => { setSlots([EMPTY, EMPTY]); setActive(0); setScreen("select"); audio.play("menu"); }}
        />
      )}
      <MuteButton />
      {searchOpen && (
        <SearchSheet
          side={active}
          onClose={() => setSearchOpen(false)}
          onPick={(mint, symbol) => { setSearchOpen(false); pick(mint, symbol); }}
        />
      )}
    </div>
  );
}

// ================= título =================

function Title({ roster, onStart }: { roster: { portrait?: string; symbol: string }[]; onStart: () => void }) {
  const [a, b] = useMemo(() => {
    const i = Math.floor(Math.random() * roster.length);
    return [i, (i + 1 + Math.floor(Math.random() * (roster.length - 1))) % roster.length];
  }, [roster.length]);
  return (
    <div className="title" onClick={onStart}>
      <div className="stage-bg" />
      <div className="logo">
        <span className="l1">MEMECOIN</span>
        <span className="l2">FIGHTERS</span>
      </div>
      <div className="title-duo">
        <img className="px bob" src={roster[a].portrait} alt="" />
        <span className="vs-mini">VS</span>
        <img className="px bob d2" src={roster[b].portrait} alt="" />
      </div>
      <div className="press">{tr("TOCA PARA EMPEZAR", "TAP TO START")}</div>
      <p className="tagline">{tr("Cualquier memecoin de Solana · estadísticas reales del mercado", "Any Solana memecoin · real market stats")}</p>
      <button className="lang" onClick={(e) => { e.stopPropagation(); setLang(LANG === "en" ? "es" : "en"); }}>
        {LANG === "en" ? "ES" : "EN"}
      </button>
    </div>
  );
}

// ================= selección =================

function StatMini({ f }: { f: Fighter }) {
  const rows: [string, number][] = [["HP", f.stats.hp], ["ATK", f.stats.atk], ["DEF", f.stats.def], ["SPD", f.stats.spd], ["SPC", f.stats.spc]];
  return (
    <div className="statmini">
      {rows.map(([l, v]) => (
        <div key={l}><span>{l}</span><i><b style={{ width: `${Math.min(100, v)}%` }} /></i><em>{v}</em></div>
      ))}
    </div>
  );
}

function PlayerCard({ slot, side, active, onTap }: { slot: Slot; side: Side; active: boolean; onTap: () => void }) {
  const f = slot.fighter;
  return (
    <button className={`pcard p${side + 1} ${active ? "active" : ""}`} onClick={onTap}>
      <div className="ptag">{P_LABEL[side]}</div>
      {slot.status === "ready" && f ? (
        <>
          <img className="px big pop" key={slot.mint} src={slot.sprite} alt="" />
          <div className="pname">{f.coin.symbol}</div>
          <div className="ptype">{TYPE_INFO[f.type].emoji} {TYPE_INFO[f.type].label} · MC {fmtUsd(f.coin.marketCap)}</div>
          <StatMini f={f} />
        </>
      ) : slot.status === "loading" ? (
        <div className="pempty"><div className="spinner" />{slot.symbol ?? "…"}</div>
      ) : slot.status === "error" ? (
        <div className="pempty err">
          {tr("No se pudo cargar", "Couldn't load")} {slot.symbol ?? `${slot.mint?.slice(0, 4)}…`}
          <small>{slot.error}</small>
        </div>
      ) : (
        <div className="pempty">{active ? tr("ELIGE", "CHOOSE") : "?"}</div>
      )}
    </button>
  );
}

/** Campo principal: pegar la dirección de Solana de tu memecoin. */
function AddressBar({ side, onLoad }: { side: Side; onLoad: (mint: string) => void }) {
  const [v, setV] = useState("");
  const [err, setErr] = useState("");
  const submit = () => {
    const m = v.trim();
    if (!isSolAddress(m)) return setErr(tr("Eso no parece una dirección de token de Solana", "That doesn't look like a Solana token address"));
    setErr("");
    setV("");
    onLoad(m);
  };
  const paste = async () => {
    try {
      setV((await navigator.clipboard.readText()).trim());
    } catch {
      /* sin permiso */
    }
  };
  return (
    <div className={`addr-bar p${side + 1}`}>
      <label>
        <span className="ptag-inline">{P_LABEL[side]}</span>
        {tr("Pega la dirección de tu memecoin", "Paste your memecoin's address")}
      </label>
      <div className="addr-row">
        <input value={v} onChange={(e) => { setV(e.target.value); setErr(""); }} onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder={tr("Dirección del token en Solana", "Solana token address")} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
        {v ? <button className="addr-go" onClick={submit}>{tr("CARGAR", "LOAD")}</button>
          : <button className="addr-go ghost" onClick={paste}>{tr("PEGAR", "PASTE")}</button>}
      </div>
      {err && <div className="addr-err">{err}</div>}
    </div>
  );
}

/** Enlace para retar a un amigo: abre el juego con tu memecoin ya cargada como P1. */
function ChallengeLink({ slot }: { slot: Slot }) {
  const [copied, setCopied] = useState(false);
  const share = async () => {
    const url = new URL(window.location.href);
    url.search = "";
    url.searchParams.set("p1", slot.mint!);
    if (LANG === "en") url.searchParams.set("lang", "en");
    const text = tr(`¡${slot.symbol} te reta! Pon tu memecoin y lucha:`, `${slot.symbol} challenges you! Bring your memecoin and fight:`);
    try {
      if (navigator.share) await navigator.share({ title: "Memecoin Fighters", text, url: url.toString() });
      else {
        await navigator.clipboard.writeText(`${text} ${url}`);
        setCopied(true);
      }
    } catch {
      /* cancelado */
    }
  };
  return (
    <button className="challenge" onClick={share}>
      🔗 {copied ? tr("¡ENLACE COPIADO!", "LINK COPIED!") : tr(`RETA A UN AMIGO CON ${slot.symbol}`, `CHALLENGE A FRIEND WITH ${slot.symbol}`)}
    </button>
  );
}

function MuteButton() {
  const [muted, setMuted] = useState(audio.muted);
  return (
    <button className="mute" aria-label={muted ? tr("Activar sonido", "Unmute") : tr("Silenciar", "Mute")}
      onClick={() => { audio.unlock(); audio.setMuted(!muted); setMuted(!muted); }}>
      {muted ? "🔇" : "🔊"}
    </button>
  );
}

function Select(props: {
  roster: (RosterEntry & { portrait?: string })[];
  slots: [Slot, Slot];
  active: Side;
  setActive: (s: Side) => void;
  pick: (mint: string, symbol?: string) => void;
  ready: boolean;
  onFight: () => void;
  onSearch: () => void;
}) {
  const { roster, slots, active, setActive, pick, ready, onFight, onSearch } = props;
  const random = () => {
    const taken = slots[1 - active].mint;
    const pool = roster.filter((r) => r.mint !== taken);
    const r = pool[Math.floor(Math.random() * pool.length)];
    pick(r.mint, r.symbol);
  };
  return (
    <div className="select">
      <h1 className="sel-title">{tr("ELIGE A TU LUCHADOR", "CHOOSE YOUR FIGHTER")}</h1>
      <div className="pcards">
        <PlayerCard slot={slots[0]} side={0} active={active === 0} onTap={() => setActive(0)} />
        <div className="vs-col">VS</div>
        <PlayerCard slot={slots[1]} side={1} active={active === 1} onTap={() => setActive(1)} />
      </div>
      {ready ? (
        <div className="change-hint">{tr("Toca P1 o P2 para cambiar de luchador", "Tap P1 or P2 to change a fighter")}</div>
      ) : (
        <>
          <AddressBar side={active} onLoad={(m) => pick(m)} />
          {slots[0].status === "ready" && <ChallengeLink slot={slots[0]} />}
          <div className="turn">
            <span className={`dot p${active + 1}`} />
            {active === 0 ? tr("…o elige un luchador para P1", "…or pick a fighter for P1") : tr("…o elige un luchador para P2", "…or pick a fighter for P2")}
          </div>
        </>
      )}
      <div className="grid">
        {roster.map((r) => {
          const p1 = slots[0].mint === r.mint, p2 = slots[1].mint === r.mint;
          return (
            <button key={r.mint} className={`tile ${p1 ? "sel1" : ""} ${p2 ? "sel2" : ""}`} onClick={() => pick(r.mint, r.symbol)}>
              <img className="px" src={r.portrait} alt="" />
              <span>{r.symbol}</span>
              {(p1 || p2) && <em className="who">{p1 && p2 ? "P1·P2" : p1 ? "P1" : "P2"}</em>}
            </button>
          );
        })}
        <button className="tile special" onClick={onSearch}><b>🔍</b><span>{tr("BUSCAR", "SEARCH")}</span></button>
        <button className="tile special" onClick={random}><b>🎲</b><span>{tr("AZAR", "RANDOM")}</span></button>
      </div>
      <div className="sel-cta">
        <button className="fight-btn" disabled={!ready} onClick={onFight}>
          {ready ? tr("¡A LUCHAR!", "FIGHT!") : tr("ELIGE DOS LUCHADORES", "PICK TWO FIGHTERS")}
        </button>
      </div>
    </div>
  );
}

function SearchSheet({ side, onClose, onPick }: { side: Side; onClose: () => void; onPick: (mint: string, symbol?: string) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ mint: string; symbol: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) return setResults([]);
    setBusy(true);
    const id = setTimeout(() => searchCoins(t).then(setResults).catch(() => setResults([])).finally(() => setBusy(false)), 350);
    return () => clearTimeout(id);
  }, [q]);
  const isAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q.trim());
  return (
    <div className="sheet-bg" onClick={onClose}>
      <div className={`sheet p${side + 1}`} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-title">{P_LABEL[side]} · {tr("BUSCA CUALQUIER MEMECOIN", "FIND ANY MEMECOIN")}</div>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)}
          placeholder={tr("Nombre o dirección del token", "Token name or address")}
          onKeyDown={(e) => e.key === "Enter" && isAddress && onPick(q.trim())} />
        {isAddress && <button className="res addr" onClick={() => onPick(q.trim())}>{tr("Usar esta dirección", "Use this address")} →</button>}
        {busy && <div className="hint">{tr("Buscando…", "Searching…")}</div>}
        {results.map((r) => (
          <button key={r.mint} className="res" onClick={() => onPick(r.mint, r.symbol)}>
            <strong>{r.symbol}</strong><span>{r.name}</span>
          </button>
        ))}
        <button className="close" onClick={onClose}>{tr("Cerrar", "Close")}</button>
      </div>
    </div>
  );
}

// ================= VS =================

function Versus({ slots, onDone }: { slots: [Slot, Slot]; onDone: () => void }) {
  useEffect(() => {
    buzz([30, 80, 30]);
    const t = setTimeout(onDone, 2600);
    return () => clearTimeout(t);
  }, [onDone]);
  return (
    <div className="versus" onClick={onDone}>
      <div className="vs-half left"><div className="vs-fighter"><img className="px" src={slots[0].sprite} alt="" /><div className="vs-name">{slots[0].symbol}</div></div></div>
      <div className="vs-half right"><div className="vs-fighter"><img className="px" src={slots[1].sprite} alt="" /><div className="vs-name">{slots[1].symbol}</div></div></div>
      <div className="vs-slash" />
      <div className="vs-big">VS</div>
    </div>
  );
}

// ================= combate =================

type Pop = { id: number; side: Side; text: string; kind: "dmg" | "crit" };
type Banner = { id: number; text: string; tone: "gold" | "blue" | "pink" | "red" };

function Fight({ f, sprites, seed, onRematch, onSelect }: {
  f: [Fighter, Fighter]; sprites: [string, string]; seed: number; onRematch: () => void; onSelect: () => void;
}) {
  const events = useMemo(() => simulate(f[0], f[1], seed), [f, seed]);
  const max: [number, number] = [maxHp(f[0]), maxHp(f[1])];
  const [hp, setHp] = useState<[number, number]>(max);
  const [lag, setLag] = useState<[number, number]>(max);
  const [timer, setTimer] = useState(99);
  const [step, setStep] = useState(-1);
  const [act, setAct] = useState<{ atk?: Side; hit?: Side; key: number }>({ key: 0 });
  const [pops, setPops] = useState<Pop[]>([]);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [callout, setCallout] = useState<{ side: Side; text: string; key: number } | null>(null);
  const [log, setLog] = useState(tr(`¡${f[0].coin.symbol} desafía a ${f[1].coin.symbol}!`, `${f[0].coin.symbol} challenges ${f[1].coin.symbol}!`));
  const [phase, setPhase] = useState<"intro" | "fight" | "ko" | "win">("intro");
  const [fast, setFast] = useState(false);
  const shakeRef = useRef<HTMLDivElement>(null);
  const idRef = useRef(0);

  const shake = () => {
    shakeRef.current?.classList.remove("shake");
    void shakeRef.current?.offsetWidth;
    shakeRef.current?.classList.add("shake");
  };
  const showBanner = (text: string, tone: Banner["tone"]) => setBanner({ id: ++idRef.current, text, tone });

  // "ROUND 1" → "FIGHT!"
  useEffect(() => {
    audio.play("battle");
    showBanner(tr("RONDA 1", "ROUND 1"), "gold");
    const t1 = setTimeout(() => { showBanner(tr("¡LUCHA!", "FIGHT!"), "red"); buzz(40); audio.sfx("fight"); }, 1000);
    const t2 = setTimeout(() => setPhase("fight"), 1700);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, []);

  // Reproducción de los eventos del combate.
  useEffect(() => {
    if (phase !== "fight") return;
    if (step + 1 >= events.length) return;
    const pace = fast ? 520 : 1050;
    const t = setTimeout(() => {
      const e = events[step + 1];
      setStep(step + 1);
      setTimer((x) => Math.max(1, x - 3 - Math.floor(Math.random() * 3)));
      const name = (s: Side) => f[s].coin.symbol;
      if (e.kind === "attack") {
        const def = (1 - e.by) as Side;
        setAct({ atk: e.by, key: step });
        setCallout({ side: e.by, text: e.move.toUpperCase(), key: step });
        setLog(tr(`${name(e.by)} usa ${e.move}`, `${name(e.by)} uses ${e.move}`));
        setTimeout(() => {
          setAct({ hit: def, key: step });
          setHp(e.hp);
          setTimeout(() => setLag(e.hp), 450);
          setPops((p) => [...p.slice(-4), { id: ++idRef.current, side: def, text: `-${e.damage}`, kind: e.crit ? "crit" : "dmg" }]);
          audio.sfx(e.crit ? "crit" : "hit");
          if (e.crit) { showBanner(tr("¡CRÍTICO!", "CRITICAL!"), "gold"); shake(); buzz(50); }
          else if (e.effective) { showBanner(tr("¡SÚPER EFICAZ!", "SUPER EFFECTIVE!"), "blue"); shake(); buzz(30); }
          else buzz(12);
        }, fast ? 160 : 280);
      } else if (e.kind === "miss") {
        setAct({ atk: e.by, key: step });
        setCallout({ side: e.by, text: e.move.toUpperCase(), key: step });
        setLog(tr(`${name(e.by)} usa ${e.move}… ¡y falla!`, `${name(e.by)} uses ${e.move}… and misses!`));
        setTimeout(() => { showBanner(tr("¡FALLO!", "MISS!"), "blue"); audio.sfx("miss"); }, 250);
      } else if (e.kind === "revive") {
        setHp(e.hp); setLag(e.hp);
        setLog(tr(`¡${name(e.by)} resucita desde el olvido!`, `${name(e.by)} rises from oblivion!`));
        showBanner(tr("¡REMONTADA!", "COMEBACK!"), "pink");
        audio.sfx("revive");
        shake(); buzz([30, 50, 30]);
      } else if (e.kind === "end") {
        setPhase("ko");
        showBanner("K.O.", "red");
        audio.stop();
        audio.sfx("ko");
        shake(); buzz([60, 80, 120]);
        setLog(tr(`¡${name(e.winner)} gana!`, `${name(e.winner)} wins!`));
        setTimeout(() => {
          setPhase("win");
          audio.sfx("win");
          setTimeout(() => audio.play("menu"), 1400);
        }, 1900);
      }
    }, step < 0 ? 200 : pace);
    return () => clearTimeout(t);
  }, [phase, step, events, fast, f]);

  const end = events[events.length - 1] as Extract<BattleEvent, { kind: "end" }>;
  const winner = end.winner;
  const perfect = hp[winner] === max[winner];

  const bar = (s: Side) => (
    <div className={`hud-side s${s}`}>
      <div className="hud-top">
        <img className="px hud-face" src={sprites[s]} alt="" />
        <div className="hud-name">{f[s].coin.symbol}<span>{TYPE_INFO[f[s].type].emoji}</span></div>
      </div>
      <div className="hp">
        <i className="lag" style={{ width: `${(100 * lag[s]) / max[s]}%` }} />
        <i className={`cur ${hp[s] / max[s] < 0.3 ? "low" : ""}`} style={{ width: `${(100 * hp[s]) / max[s]}%` }} />
      </div>
    </div>
  );

  return (
    <div className="fight" ref={shakeRef}>
      <div className="hud">
        {bar(0)}
        <div className="timer">{timer}</div>
        {bar(1)}
      </div>

      <div className="arena">
        <div className="sky" />
        <div className="city" />
        <div className="floor" />
        {([0, 1] as Side[]).map((s) => {
          const ko = phase !== "intro" && phase !== "fight" && winner !== s;
          return (
            <div key={s} className={`fighter f${s}`}>
              <div className="shadow" />
              <img
                key={`${s}-${act.key}`}
                className={[
                  "px sprite",
                  act.atk === s ? `dash${s}` : "",
                  act.hit === s ? "hit" : "",
                  ko ? "ko" : "",
                  phase === "win" && winner === s ? "victory" : "",
                  act.atk !== s && act.hit !== s && !ko ? "idle" : "",
                ].join(" ")}
                src={sprites[s]}
                alt=""
              />
              {act.hit === s && <div className="spark" key={`sp${act.key}`} />}
              {pops.filter((p) => p.side === s).map((p) => (
                <div key={p.id} className={`pop ${p.kind}`}>{p.text}</div>
              ))}
            </div>
          );
        })}
        {callout && <div key={callout.key} className={`callout c${callout.side}`}>{callout.text}</div>}
        {banner && <div key={banner.id} className={`banner ${banner.tone}`}>{banner.text}</div>}
      </div>

      <div className="commentary">{log}</div>
      {phase === "fight" && (
        <button className="speed" onClick={() => setFast((x) => !x)}>{fast ? "▶ x1" : "▶▶ x2"}</button>
      )}

      {phase === "win" && (
        <div className="winner">
          <div className="rays" />
          <div className="win-label">{perfect ? tr("¡PERFECTO!", "PERFECT!") : tr("¡VICTORIA!", "VICTORY!")}</div>
          <img className="px win-sprite" src={sprites[winner]} alt="" />
          <div className="win-name">{tr(`¡${f[winner].coin.symbol} GANA!`, `${f[winner].coin.symbol} WINS!`)}</div>
          <div className="win-actions">
            <button className="fight-btn" onClick={onRematch}>{tr("REVANCHA", "REMATCH")}</button>
            <button className="ghost-btn" onClick={onSelect}>{tr("ELEGIR LUCHADORES", "CHARACTER SELECT")}</button>
          </div>
          <div className="seed">{tr("Semilla", "Seed")} #{seed}</div>
        </div>
      )}
    </div>
  );
}
