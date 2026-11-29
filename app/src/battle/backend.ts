// Fichas, apuestas y podio de Memecoin Fighters.
//
// - Online (si la web se compiló con VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY):
//   el servidor decide cada pelea apostada y guarda el ranking global.
//   Ver supabase/memecoin-fighters.sql.
// - Local (sin configurar): las fichas viven en este dispositivo y el podio
//   muestra tus propias marcas.
import { BattleEvent, Fighter, MonType, moveName, payoutMult, simulate, winChance } from "./engine";
import { tr } from "../i18n";

export interface Profile {
  name: string;
  balance: number;
  wins: number;
  losses: number;
  streak: number;
  best_streak: number;
  best_balance: number;
  bets: number;
  rank: number | null;
  refill_at: string | null;
}

export interface BetResult {
  events: BattleEvent[];
  winner: 0 | 1;
  mult: number;
  stake: number;
  payout: number;
  profile: Profile;
}

export interface BoardRow { name: string; balance: number; wins?: number; losses?: number; best_streak: number }
export interface Board { top: BoardRow[]; streaks: BoardRow[]; players: number }

export const START_BALANCE = 1000;
export const MIN_STAKE = 10;
/** Batallas mínimas para entrar en el podio. */
export const MIN_BETS_PODIUM = 5;

const URL_ = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/+$/, "");
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
export const ONLINE = Boolean(URL_ && KEY);

// ---------- rangos ----------

export const TIERS = [
  { min: 0, name: tr("Bronce", "Bronze"), icon: "🥉", color: "#d08a4e" },
  { min: 2000, name: tr("Plata", "Silver"), icon: "🥈", color: "#cfd8e3" },
  { min: 5000, name: tr("Oro", "Gold"), icon: "🥇", color: "#ffd84d" },
  { min: 15000, name: tr("Diamante", "Diamond"), icon: "💎", color: "#5ad1ff" },
  { min: 50000, name: tr("Leyenda", "Legend"), icon: "👑", color: "#ff9be8" },
] as const;

export function tierOf(balance: number) {
  let i = 0;
  while (i + 1 < TIERS.length && balance >= TIERS[i + 1].min) i++;
  const next = TIERS[i + 1];
  const progress = next ? (balance - TIERS[i].min) / (next.min - TIERS[i].min) : 1;
  return { ...TIERS[i], index: i, next, progress: Math.max(0, Math.min(1, progress)) };
}

// ---------- utilidades ----------

/** Lo que el servidor necesita de cada luchador. */
const payload = (f: Fighter) => ({
  type: f.type,
  ...f.stats,
  z: Math.round(f.z * 1000) / 1000,
  forgotten: Math.round(f.forgotten * 1000) / 1000,
  mint: f.coin.mint,
  symbol: f.coin.symbol,
});

type ServerEvent =
  | { kind: "attack"; by: 0 | 1; special: boolean; damage: number; crit: boolean; effective: boolean; hp: [number, number] }
  | { kind: "miss"; by: 0 | 1; special: boolean }
  | { kind: "revive"; by: 0 | 1; hp: [number, number] }
  | { kind: "end"; winner: 0 | 1; turns: number };

/** Añade los nombres de los ataques (en el idioma del jugador) a los eventos del servidor. */
const withNames = (events: ServerEvent[], types: [MonType, MonType]): BattleEvent[] =>
  events.map((e) => (e.kind === "attack" || e.kind === "miss" ? { ...e, move: moveName(types[e.by], e.special) } : e));

const ERRORS: Record<string, string> = {
  name_taken: tr("Ese nombre ya está cogido. Prueba otro.", "That name is taken. Try another one."),
  bad_name: tr("El nombre debe tener de 3 a 16 letras o números.", "Names must be 3–16 letters or numbers."),
  bad_stake: tr("Apuesta no válida.", "Invalid bet."),
  too_fast: tr("Espera un momento entre apuestas.", "Wait a moment between bets."),
  busy: tr("Mucha gente registrándose ahora mismo. Inténtalo en un minuto.", "Lots of sign-ups right now. Try again in a minute."),
  refill_wait: tr("Aún no puedes recargar fichas.", "You can't refill yet."),
  not_broke: tr("Solo puedes recargar si te quedan menos de 50 fichas.", "You can only refill with fewer than 50 chips."),
  bad_fighter: tr("Datos del luchador no válidos. Vuelve a elegirlo.", "Invalid fighter data. Pick it again."),
  no_player: tr("Primero elige tu nombre.", "Choose your name first."),
};
const errorText = (code: string) => ERRORS[code] ?? tr("No se pudo conectar. Inténtalo de nuevo.", "Couldn't connect. Try again.");

// ---------- online (Supabase) ----------

function token() {
  try {
    let t = localStorage.getItem("mf-token");
    if (!t) {
      const b = crypto.getRandomValues(new Uint8Array(24));
      t = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("mf-token", t);
    }
    return t;
  } catch {
    throw new Error(tr("Este navegador no permite guardar datos.", "This browser can't store data."));
  }
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json", apikey: KEY! };
  if (KEY!.startsWith("eyJ")) headers.Authorization = `Bearer ${KEY}`;
  let res: Response;
  try {
    res = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers, body: JSON.stringify(args) });
  } catch {
    throw new Error(errorText(""));
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorText((body as { message?: string } | null)?.message ?? ""));
  return body as T;
}

const online = {
  me: () => rpc<Profile | null>("mf_me", { p_token: token() }),
  register: (name: string) => rpc<Profile>("mf_register", { p_token: token(), p_name: name }),
  refill: () => rpc<Profile>("mf_refill", { p_token: token() }),
  leaderboard: () => rpc<Board>("mf_leaderboard", {}),
  async bet(f: [Fighter, Fighter], pick: 0 | 1, stake: number): Promise<BetResult> {
    const r = await rpc<{ events: ServerEvent[]; winner: 0 | 1; mult: number; stake: number; payout: number; profile: Profile }>(
      "mf_bet",
      { p_token: token(), p_f0: payload(f[0]), p_f1: payload(f[1]), p_pick: pick, p_stake: stake },
    );
    return { ...r, mult: Number(r.mult), events: withNames(r.events, [f[0].type, f[1].type]) };
  },
};

// ---------- local (este dispositivo) ----------

const LOCAL_KEY = "mf-local-profile";
function loadLocal(): Profile | null {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    return raw ? (JSON.parse(raw) as Profile) : null;
  } catch {
    return null;
  }
}
function saveLocal(p: Profile) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(p));
  } catch {
    /* sin almacenamiento */
  }
  return p;
}
const fresh = (name: string): Profile => ({
  name, balance: START_BALANCE, wins: 0, losses: 0, streak: 0, best_streak: 0, best_balance: START_BALANCE, bets: 0, rank: null, refill_at: null,
});

const local = {
  me: async () => loadLocal(),
  register: async (name: string) => {
    const n = name.trim();
    if (!/^[\p{L}\p{N}_. -]{3,16}$/u.test(n)) throw new Error(ERRORS.bad_name);
    const p = loadLocal();
    return saveLocal(p ? { ...p, name: n } : fresh(n));
  },
  refill: async () => {
    const p = loadLocal();
    if (!p) throw new Error(ERRORS.no_player);
    if (p.balance >= 50) throw new Error(ERRORS.not_broke);
    if (p.refill_at && Date.parse(p.refill_at) > Date.now()) throw new Error(ERRORS.refill_wait);
    return saveLocal({ ...p, balance: 500, streak: 0, refill_at: new Date(Date.now() + 12 * 3600_000).toISOString() });
  },
  leaderboard: async (): Promise<Board> => {
    const p = loadLocal();
    const row = p ? [{ name: p.name, balance: p.best_balance, best_streak: p.best_streak }] : [];
    return { top: row, streaks: row, players: row.length };
  },
  async bet(f: [Fighter, Fighter], pick: 0 | 1, stake: number): Promise<BetResult> {
    const p = loadLocal();
    if (!p) throw new Error(ERRORS.no_player);
    if (!(stake >= MIN_STAKE && stake <= p.balance)) throw new Error(ERRORS.bad_stake);
    const chance = winChance(f[0], f[1]);
    const mult = payoutMult(pick === 0 ? chance : 1 - chance);
    const events = simulate(f[0], f[1], crypto.getRandomValues(new Uint32Array(1))[0]);
    const winner = (events[events.length - 1] as Extract<BattleEvent, { kind: "end" }>).winner;
    const won = winner === pick;
    const payout = won ? Math.floor(stake * mult) : 0;
    const balance = p.balance - stake + payout;
    const streak = won ? p.streak + 1 : 0;
    const profile = saveLocal({
      ...p, balance, streak,
      wins: p.wins + (won ? 1 : 0), losses: p.losses + (won ? 0 : 1), bets: p.bets + 1,
      best_streak: Math.max(p.best_streak, streak), best_balance: Math.max(p.best_balance, balance),
    });
    return { events, winner, mult, stake, payout, profile };
  },
};

export const backend = ONLINE ? online : local;
