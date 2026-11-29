// "Memecoin Fighters": juego de lucha arcade con memecoins de Solana.
// Pantallas: título → selección de luchadores → VS → combate → K.O. / ganador.
import { CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CoinData, ROSTER, RosterEntry, fetchCoin, fetchRoster, searchCoins } from "../data";
import { BattleEvent, Fighter, MonType, TYPE_INFO, hashSeed, makeFighter, maxHp, simulate } from "../engine";
import { buildPortrait, buildSprite, monsterSprite } from "../sprite";
import { LANG, Lang, setLang, tr } from "../../i18n";
import { audio } from "./audio";
import { BetResult, Profile, backend, tierOf } from "../backend";
import { Bet, Chip, fmtChips } from "./Bet";
import { Podium } from "./Podium";

type Screen = "title" | "select" | "bet" | "vs" | "fight";
type PlacedBet = BetResult & { pick: Side; before: Profile };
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
/** Tras cambiar de idioma en la selección se vuelve directamente a ella. */
const START_SELECT = params.get("screen") === "select";
if (START_SELECT) {
  params.delete("screen");
  const q = params.toString();
  window.history.replaceState(null, "", `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash}`);
}

/** Vibración corta en Android (los iPhone la ignoran). */
const buzz = (p: number | number[]) => navigator.vibrate?.(p);

export function Game() {
  const [screen, setScreen] = useState<Screen>(START_SELECT ? "select" : "title");
  const [roster, setRoster] = useState<(RosterEntry & { portrait?: string })[]>(
    ROSTER.map((r) => ({ ...r, portrait: monsterSprite(r.mint, "diamante") })),
  );
  const [slots, setSlots] = useState<[Slot, Slot]>([EMPTY, EMPTY]);
  const [active, setActive] = useState<Side>(0);
  const [seed, setSeed] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  /** undefined = cargando; null = aún sin nombre. */
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const [podiumOpen, setPodiumOpen] = useState(false);
  const [fightEvents, setFightEvents] = useState<BattleEvent[]>([]);
  const [bet, setBet] = useState<PlacedBet | null>(null);

  useEffect(() => {
    backend.me().then(setProfile).catch(() => setProfile(null));
  }, []);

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

  // Vuelta tras cambiar de idioma: recarga los luchadores y activa el sonido al primer toque.
  useEffect(() => {
    if (!START_SELECT) return;
    PRELOAD.forEach((m, i) => m && pick(m, undefined, i as Side));
    const unlock = () => { audio.unlock(); audio.play("menu"); };
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeLang = (lang: Lang) => {
    const mint = (s: Slot) => (s.status === "ready" || s.status === "loading" ? s.mint ?? null : null);
    setLang(lang, screen === "select"
      ? { p1: mint(slots[0]), p2: mint(slots[1]), screen: "select" }
      : {});
  };

  const ready = slots[0].status === "ready" && slots[1].status === "ready";
  const fighters = (): [Fighter, Fighter] => [slots[0].fighter!, slots[1].fighter!];
  const toBet = () => {
    buzz(15);
    audio.sfx("blip");
    setScreen("bet");
  };
  const go = (events: BattleEvent[], placed: PlacedBet | null) => {
    buzz([20, 40, 20]);
    audio.sfx("fight");
    setFightEvents(events);
    setBet(placed);
    setSeed((x) => hashSeed(String(x), String(Date.now())));
    setScreen("vs");
  };
  /** Pelea sin apuesta: se simula en el móvil. */
  const freeFight = () => {
    const sd = hashSeed(slots[0].mint!, slots[1].mint!, String(Date.now()));
    go(simulate(slots[0].fighter!, slots[1].fighter!, sd), null);
  };

  return (
    <div className={`mf screen-${screen}`}>
      {screen === "title" && <Title roster={roster} profile={profile} onPodium={() => setPodiumOpen(true)} onStart={() => {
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
          onFight={toBet}
          onSearch={() => setSearchOpen(true)}
        />
      )}
      {screen === "bet" && (
        <Bet
          f={fighters()}
          sprites={[slots[0].sprite!, slots[1].sprite!]}
          profile={profile}
          setProfile={setProfile}
          onBet={(r) => { setProfile(r.profile); go(r.events, r); }}
          onFree={freeFight}
          onPodium={() => setPodiumOpen(true)}
          onBack={() => { audio.sfx("blip"); setScreen("select"); }}
        />
      )}
      {screen === "vs" && <Versus slots={slots} onDone={() => setScreen("fight")} />}
      {screen === "fight" && (
        <Fight
          key={seed}
          f={[slots[0].fighter!, slots[1].fighter!]}
          sprites={[slots[0].sprite!, slots[1].sprite!]}
          seed={seed}
          events={fightEvents}
          bet={bet}
          onPodium={() => setPodiumOpen(true)}
          onRematch={() => { audio.play("menu"); setScreen("bet"); }}
          onSelect={() => { setSlots([EMPTY, EMPTY]); setActive(0); setScreen("select"); audio.play("menu"); }}
        />
      )}
      <MuteButton />
      {(screen === "title" || screen === "select") && <LangSwitch onChange={changeLang} />}
      {podiumOpen && <Podium profile={profile} onClose={() => setPodiumOpen(false)} />}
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

function Title({ roster, profile, onStart, onPodium }: {
  roster: { portrait?: string; symbol: string }[]; profile: Profile | null | undefined; onStart: () => void; onPodium: () => void;
}) {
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
      <p className="tagline">{tr("Apuesta fichas por quién gana · sube al podio", "Bet chips on who wins · climb the podium")}</p>
      <div className="title-row" onClick={(e) => e.stopPropagation()}>
        {profile && <div className="title-bal">{tierOf(profile.balance).icon} <Chip />{fmtChips(profile.balance)}</div>}
        <button className="title-podium" onClick={onPodium}>🏆 {tr("PODIO", "PODIUM")}</button>
      </div>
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

const LANGS: { id: Lang; flag: string; name: string }[] = [
  { id: "es", flag: "🇪🇸", name: "Español" },
  { id: "en", flag: "🇬🇧", name: "English" },
];

/** Selector de idioma (arriba a la izquierda). */
function LangSwitch({ onChange }: { onChange: (l: Lang) => void }) {
  const [open, setOpen] = useState(false);
  const cur = LANGS.find((l) => l.id === LANG)!;
  return (
    <div className="lang-switch" onClick={(e) => e.stopPropagation()}>
      <button className="lang-btn" aria-label={tr("Cambiar idioma", "Change language")} aria-expanded={open}
        onClick={() => { audio.sfx("blip"); setOpen((o) => !o); }}>
        <span className="globe">🌐</span>{cur.id.toUpperCase()}<span className="caret">▾</span>
      </button>
      {open && (
        <div className="lang-menu" role="menu">
          <div className="lang-title">{tr("IDIOMA", "LANGUAGE")}</div>
          {LANGS.map((l) => (
            <button key={l.id} role="menuitemradio" aria-checked={l.id === LANG} className={l.id === LANG ? "on" : ""}
              onClick={() => { setOpen(false); if (l.id !== LANG) onChange(l.id); }}>
              <span>{l.flag}</span>{l.name}{l.id === LANG && <b>✓</b>}
            </button>
          ))}
        </div>
      )}
    </div>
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
/** Efectos efímeros dibujados sobre la arena. */
type Fx =
  | { id: number; kind: "proj"; from: Side; type: MonType; special: boolean; miss: boolean }
  | { id: number; kind: "burst"; at: Side; type: MonType; big: boolean; parts: Particle[] }
  | { id: number; kind: "whiff"; at: Side }
  | { id: number; kind: "pillar"; at: Side; parts: Particle[] }
  | { id: number; kind: "flash" };
type FxIn = Fx extends infer T ? (T extends Fx ? Omit<T, "id"> : never) : never;
type Particle = { x: number; y: number; s: number; c: string; d: number };

/** Colores de los efectos de cada tipo. */
const FX_COLORS: Record<MonType, string[]> = {
  pump: ["#ff5d3a", "#ff9f1c", "#ffd166", "#fff3b0"],
  ballena: ["#2f7dff", "#6cc4ff", "#bfe9ff", "#ffffff"],
  diamante: ["#5ad1ff", "#e0fbff", "#a78bfa", "#ffffff"],
  fantasma: ["#7c3aed", "#c084fc", "#f0abfc", "#e9d5ff"],
};

/** Partículas que salen disparadas en todas direcciones. */
function particles(n: number, colors: string[], spread: number, up = false): Particle[] {
  return Array.from({ length: n }, () => {
    const a = up ? -Math.PI / 2 + (Math.random() - 0.5) * 0.9 : Math.random() * Math.PI * 2;
    const d = spread * (0.45 + Math.random() * 0.75);
    return {
      x: Math.cos(a) * d,
      y: Math.sin(a) * d,
      s: 4 + Math.round(Math.random() * 6),
      c: colors[Math.floor(Math.random() * colors.length)],
      d: Math.round(Math.random() * 90),
    };
  });
}

/** Chispas de ambiente y confeti (fijos para no regenerarlos en cada render). */
const EMBERS = Array.from({ length: 14 }, (_, i) => ({ left: (i * 37) % 100, delay: (i * 0.73) % 6, dur: 5 + (i % 4) }));
const CONFETTI = Array.from({ length: 36 }, (_, i) => ({
  left: (i * 29) % 100,
  delay: (i * 0.17) % 2.4,
  dur: 2.2 + (i % 5) * 0.35,
  c: ["#ffd23f", "#ff4757", "#3d9bff", "#7cf29b", "#ff9be8", "#ffffff"][i % 6],
  r: (i * 47) % 360,
}));

function Fight({ f, sprites, seed, events, bet, onRematch, onSelect, onPodium }: {
  f: [Fighter, Fighter]; sprites: [string, string]; seed: number; events: BattleEvent[]; bet: PlacedBet | null;
  onRematch: () => void; onSelect: () => void; onPodium: () => void;
}) {
  const max: [number, number] = [maxHp(f[0]), maxHp(f[1])];
  const [hp, setHp] = useState<[number, number]>(max);
  const [lag, setLag] = useState<[number, number]>(max);
  const [timer, setTimer] = useState(99);
  const [step, setStep] = useState(-1);
  const [act, setAct] = useState<{ atk?: Side; hit?: Side; dodge?: Side; charge?: Side; key: number }>({ key: 0 });
  const [pops, setPops] = useState<Pop[]>([]);
  const [fx, setFx] = useState<Fx[]>([]);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [callout, setCallout] = useState<{ side: Side; text: string; key: number } | null>(null);
  const [superCut, setSuperCut] = useState<{ side: Side; move: string; key: number } | null>(null);
  const [combo, setCombo] = useState<{ side: Side; n: number; key: number } | null>(null);
  const [log, setLog] = useState(tr(`¡${f[0].coin.symbol} desafía a ${f[1].coin.symbol}!`, `${f[0].coin.symbol} challenges ${f[1].coin.symbol}!`));
  const [phase, setPhase] = useState<"intro" | "fight" | "ko" | "win">("intro");
  const [fast, setFast] = useState(false);
  const shakeRef = useRef<HTMLDivElement>(null);
  const arenaRef = useRef<HTMLDivElement>(null);
  const idRef = useRef(0);
  const comboRef = useRef<{ side: Side | null; n: number }>({ side: null, n: 0 });
  const timers = useRef<number[]>([]);

  /** setTimeout que se cancela al salir de la pelea. */
  const later = useCallback((fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  /** Reinicia una animación CSS de un solo uso sobre un elemento. */
  const retrigger = (el: HTMLElement | null, cls: string) => {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  };
  const shake = () => retrigger(shakeRef.current, "shake");
  const punch = (big: boolean) => retrigger(arenaRef.current, big ? "zoom" : "punch");
  const showBanner = (text: string, tone: Banner["tone"]) => setBanner({ id: ++idRef.current, text, tone });
  const addFx = (e: FxIn) => setFx((list) => [...list.slice(-10), { ...e, id: ++idRef.current } as Fx]);

  // "ROUND 1" → "FIGHT!"
  useEffect(() => {
    audio.play("battle");
    showBanner(tr("RONDA 1", "ROUND 1"), "gold");
    const t1 = setTimeout(() => { showBanner(tr("¡LUCHA!", "FIGHT!"), "red"); buzz(40); audio.sfx("fight"); }, 1000);
    const t2 = setTimeout(() => setPhase("fight"), 1700);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, []);

  // Tiempos (más cortos a ×2).
  const k = fast ? 0.55 : 1;
  const SUPER_MS = Math.round(820 * k);
  const TRAVEL_MS = Math.round(300 * k);

  // Reproducción de los eventos del combate.
  useEffect(() => {
    if (phase !== "fight") return;
    if (step + 1 >= events.length) return;
    const prev = events[step];
    const prevSpecial = prev && (prev.kind === "attack" || prev.kind === "miss") && prev.special;
    const pace = Math.round(1150 * k) + (prevSpecial ? SUPER_MS : 0);
    const t = setTimeout(() => {
      const e = events[step + 1];
      const key = step + 1;
      setStep(step + 1);
      setTimer((x) => Math.max(1, x - 3 - Math.floor(Math.random() * 3)));
      const name = (s: Side) => f[s].coin.symbol;

      if (e.kind === "attack" || e.kind === "miss") {
        const by = e.by;
        const def = (1 - by) as Side;
        const type = f[by].type;
        const lead = e.special ? SUPER_MS : 0;

        // 1) Especial: "cut-in" de súper ataque y carga de energía.
        if (e.special) {
          setSuperCut({ side: by, move: e.move, key });
          setAct({ charge: by, key });
          audio.sfx("super");
          buzz(25);
        } else {
          setAct({ charge: by, key });
        }
        setCallout({ side: by, text: e.move.toUpperCase(), key });

        // 2) Embestida + proyectil del tipo.
        later(() => {
          setSuperCut(null);
          setAct({ atk: by, key });
          addFx({ kind: "proj", from: by, type, special: e.special, miss: e.kind === "miss" });
          audio.sfx("whoosh");
        }, lead + Math.round(140 * k));

        if (e.kind === "attack") {
          setLog(tr(`${name(by)} usa ${e.move}`, `${name(by)} uses ${e.move}`));
          // 3) Impacto.
          later(() => {
            const big = e.crit || e.special;
            setAct({ hit: def, key });
            setHp(e.hp);
            later(() => setLag(e.hp), 450);
            addFx({ kind: "burst", at: def, type, big, parts: particles(big ? 22 : 12, FX_COLORS[type], big ? 120 : 75) });
            setPops((p) => [...p.slice(-4), { id: ++idRef.current, side: def, text: `-${e.damage}`, kind: e.crit ? "crit" : "dmg" }]);
            audio.sfx(e.crit ? "crit" : "hit");
            punch(big);
            // Combo: golpes seguidos del mismo luchador.
            const c = comboRef.current;
            c.n = c.side === by ? c.n + 1 : 1;
            c.side = by;
            if (c.n >= 2) setCombo({ side: by, n: c.n, key });
            if (e.crit) { addFx({ kind: "flash" }); showBanner(tr("¡CRÍTICO!", "CRITICAL!"), "gold"); shake(); buzz(50); }
            else if (e.effective) { showBanner(tr("¡SÚPER EFICAZ!", "SUPER EFFECTIVE!"), "blue"); shake(); buzz(30); }
            else if (e.special) { shake(); buzz(25); }
            else buzz(12);
          }, lead + Math.round(140 * k) + TRAVEL_MS);
        } else {
          setLog(tr(`${name(by)} usa ${e.move}… ¡y falla!`, `${name(by)} uses ${e.move}… and misses!`));
          // 3) Esquiva.
          later(() => {
            setAct({ dodge: def, key });
            addFx({ kind: "whiff", at: def });
            comboRef.current = { side: null, n: 0 };
            showBanner(tr("¡ESQUIVA!", "DODGE!"), "blue");
            audio.sfx("miss");
          }, lead + Math.round(140 * k) + Math.round(TRAVEL_MS * 0.6));
        }
      } else if (e.kind === "revive") {
        setAct({ key });
        addFx({ kind: "pillar", at: e.by, parts: particles(18, FX_COLORS.fantasma, 150, true) });
        later(() => { setHp(e.hp); setLag(e.hp); }, 300);
        setLog(tr(`¡${name(e.by)} resucita desde el olvido!`, `${name(e.by)} rises from oblivion!`));
        showBanner(tr("¡REMONTADA!", "COMEBACK!"), "pink");
        comboRef.current = { side: null, n: 0 };
        audio.sfx("revive");
        shake(); buzz([30, 50, 30]);
      } else if (e.kind === "end") {
        const loser = (1 - e.winner) as Side;
        setPhase("ko");
        addFx({ kind: "flash" });
        addFx({ kind: "burst", at: loser, type: f[e.winner].type, big: true, parts: particles(30, FX_COLORS[f[e.winner].type], 170) });
        retrigger(arenaRef.current, `ko-cam${loser}`);
        showBanner("K.O.", "red");
        audio.stop();
        audio.sfx("ko");
        shake(); buzz([60, 80, 120]);
        setLog(tr(`¡${name(e.winner)} gana!`, `${name(e.winner)} wins!`));
        later(() => {
          setPhase("win");
          audio.sfx("win");
          later(() => audio.play("menu"), 1400);
        }, 2100);
      }
    }, step < 0 ? 200 : pace);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      {bet?.pick === s && <div className="hud-bet"><Chip />{fmtChips(bet.stake)} · x{bet.mult.toFixed(2)}</div>}
    </div>
  );

  const partStyle = (p: Particle) =>
    ({ "--x": `${p.x}px`, "--y": `${p.y}px`, width: p.s, height: p.s, background: p.c, animationDelay: `${p.d}ms` }) as CSSProperties;

  return (
    <div className="fight" ref={shakeRef} style={{ "--k": k } as CSSProperties}>
      <div className="hud">
        {bar(0)}
        <div className={`timer ${timer <= 20 ? "hurry" : ""}`}>{timer}</div>
        {bar(1)}
      </div>

      <div className="arena" ref={arenaRef}>
        <div className="sky" />
        <div className="city" />
        <div className="floor" />
        <div className="embers">
          {EMBERS.map((m, i) => (
            <i key={i} style={{ left: `${m.left}%`, animationDelay: `${m.delay}s`, animationDuration: `${m.dur}s` }} />
          ))}
        </div>

        {([0, 1] as Side[]).map((s) => {
          const ko = phase !== "intro" && phase !== "fight" && winner !== s;
          const low = !ko && hp[s] / max[s] < 0.3;
          return (
            <div key={s} className={`fighter f${s} ${phase === "intro" ? "enter" : ""}`}>
              <div className="shadow" />
              {(act.charge === s || act.atk === s) && <div key={`au${act.key}`} className={`aura t-${f[s].type}`} />}
              <div className={`body ${low ? "low" : ""}`}>
                <img
                  key={`${s}-${act.key}`}
                  className={[
                    "px sprite",
                    act.charge === s ? "charge" : "",
                    act.atk === s ? `dash${s}` : "",
                    act.hit === s ? "hit" : "",
                    act.dodge === s ? `dodge${s}` : "",
                    ko ? "ko" : "",
                    phase === "win" && winner === s ? "victory" : "",
                    act.atk !== s && act.hit !== s && act.dodge !== s && act.charge !== s && !ko ? "idle" : "",
                  ].join(" ")}
                  src={sprites[s]}
                  alt=""
                />
              </div>
              {act.hit === s && <div className="spark" key={`sp${act.key}`} />}
              {pops.filter((p) => p.side === s).map((p) => (
                <div key={p.id} className={`pop ${p.kind}`}>{p.text}</div>
              ))}
            </div>
          );
        })}

        {fx.map((e) => {
          if (e.kind === "proj")
            return (
              <div key={e.id} className={`proj from${e.from} ${e.special ? "big" : ""} ${e.miss ? "miss" : ""}`}>
                <div className={`shot t-${e.type}`}><i /><i /><i /></div>
              </div>
            );
          if (e.kind === "burst")
            return (
              <div key={e.id} className={`burst at${e.at} ${e.big ? "big" : ""}`}>
                <div className={`ring t-${e.type}`} />
                {e.parts.map((p, i) => <i key={i} style={partStyle(p)} />)}
              </div>
            );
          if (e.kind === "whiff")
            return <div key={e.id} className={`whiff at${e.at}`}><i /><i /><i /></div>;
          if (e.kind === "pillar")
            return (
              <div key={e.id} className={`pillar at${e.at}`}>
                <div className="beam" />
                {e.parts.map((p, i) => <i key={i} style={partStyle(p)} />)}
              </div>
            );
          return <div key={e.id} className="flash" />;
        })}

        {superCut && (
          <div key={superCut.key} className={`super c${superCut.side}`}>
            <div className="super-band">
              <img className="px super-face" src={sprites[superCut.side]} alt="" />
              <div className="super-text">
                <b>SUPER!</b>
                <span>{superCut.move.toUpperCase()}</span>
              </div>
            </div>
          </div>
        )}
        {combo && <div key={combo.key} className={`combo c${combo.side}`}><b>{combo.n}</b> HITS!</div>}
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
          <div className="confetti">
            {CONFETTI.map((c, i) => (
              <i key={i} style={{ left: `${c.left}%`, background: c.c, animationDelay: `${c.delay}s`, animationDuration: `${c.dur}s`, transform: `rotate(${c.r}deg)` }} />
            ))}
          </div>
          <div className="win-label">{perfect ? tr("¡PERFECTO!", "PERFECT!") : tr("¡VICTORIA!", "VICTORY!")}</div>
          <img className="px win-sprite" src={sprites[winner]} alt="" />
          <div className="win-name">{tr(`¡${f[winner].coin.symbol} GANA!`, `${f[winner].coin.symbol} WINS!`)}</div>
          {bet && <BetOutcome bet={bet} />}
          <div className="win-actions">
            <button className="fight-btn" onClick={onRematch}>{bet ? tr("APOSTAR OTRA VEZ", "BET AGAIN") : tr("REVANCHA", "REMATCH")}</button>
            <div className="win-row">
              <button className="ghost-btn" onClick={onSelect}>{tr("LUCHADORES", "FIGHTERS")}</button>
              <button className="ghost-btn" onClick={onPodium}>🏆 {tr("PODIO", "PODIUM")}</button>
            </div>
          </div>
          {!bet && <div className="seed">{tr("Semilla", "Seed")} #{seed}</div>}
        </div>
      )}
    </div>
  );
}

/** Resultado de la apuesta en la pantalla final. */
function BetOutcome({ bet }: { bet: PlacedBet }) {
  const won = bet.winner === bet.pick;
  const p = bet.profile;
  const before = tierOf(bet.before.balance);
  const after = tierOf(p.balance);
  const rankUp = bet.before.rank && p.rank && p.rank < bet.before.rank;
  useEffect(() => {
    if (won) navigator.vibrate?.([30, 40, 30, 40, 80]);
  }, [won]);
  return (
    <div className={`outcome ${won ? "won" : "lost"}`}>
      <div className="out-title">{won ? tr("¡APUESTA GANADA!", "BET WON!") : tr("APUESTA PERDIDA", "BET LOST")}</div>
      <div className="out-amount">{won ? `+${fmtChips(bet.payout - bet.stake)}` : `-${fmtChips(bet.stake)}`} <Chip /></div>
      <div className="out-meta">
        <span><Chip />{fmtChips(p.balance)}</span>
        {p.streak >= 2 && <span className="hot">🔥 {tr(`racha de ${p.streak}`, `${p.streak} in a row`)}</span>}
        {p.rank && <span>#{p.rank}{rankUp ? " ▲" : ""}</span>}
      </div>
      <a className="out-proof" href={`https://explorer.solana.com/tx/${bet.signature}?cluster=devnet`} target="_blank" rel="noreferrer">
        🔗 {tr("Ver apuesta en Solana", "View bet on Solana")}
      </a>
      {after.index > before.index && <div className="out-tier up">{tr("¡SUBES A", "PROMOTED TO")} {after.icon} {after.name.toUpperCase()}!</div>}
      {after.index < before.index && <div className="out-tier down">{tr("Bajas a", "Down to")} {after.icon} {after.name}</div>}
      {p.streak > 0 && p.streak === p.best_streak && p.streak >= 3 && <div className="out-tier up">{tr("¡NUEVO RÉCORD DE RACHA!", "NEW STREAK RECORD!")}</div>}
    </div>
  );
}
