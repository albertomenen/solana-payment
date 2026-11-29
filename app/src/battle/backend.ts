// Fichas, apuestas y podio de Memecoin Fighters — gratis y sin servidores:
//
// - Cada apuesta se registra en Solana devnet (ver ledger.ts y chain.ts) y el
//   resultado sale del bloque en el que entra, así que nadie puede hacer trampa.
// - El juego enseña el resultado al momento y guarda tu saldo en este móvil.
// - Un bot de GitHub Actions (keeper/podium.ts) relee todas las apuestas cada
//   pocos minutos, las recalcula y publica el podio en la rama `podium-data`.
import type { BattleEvent, Fighter } from "./engine";
import {
  BoardFile, BoardRow, MIN_STAKE, PlayerState, REFILL_EVERY_S, applyBet, emptyBoard, applyRefill,
  betMemo, canRefill, newPlayer, parseMemo, rankOf, refillMemo, resolveBet, validName,
} from "./ledger";
import { tr } from "../i18n";

export { MIN_STAKE, MIN_BETS_PODIUM, START_BALANCE } from "./ledger";
export type { BoardRow } from "./ledger";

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
  signature: string;
}

export interface Board { top: BoardRow[]; streaks: BoardRow[]; players: number; updated: string | null }

/** Dónde publica el bot el podio. */
const BOARD_URL =
  (import.meta.env.VITE_BOARD_URL as string | undefined) ||
  "https://raw.githubusercontent.com/albertomenen/solana-payment/podium-data/leaderboard.json";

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

// ---------- errores ----------

const ERRORS: Record<string, string> = {
  name_taken: tr("Ese nombre ya está cogido. Prueba otro.", "That name is taken. Try another one."),
  bad_name: tr("El nombre debe tener de 3 a 16 letras o números.", "Names must be 3–16 letters or numbers."),
  bad_stake: tr("Apuesta no válida.", "Invalid bet."),
  refill_wait: tr("Aún no puedes recargar fichas.", "You can't refill yet."),
  no_player: tr("Primero elige tu nombre.", "Choose your name first."),
  sponsor_empty: tr(
    "Apuestas en pausa: la cuenta que paga las comisiones de devnet se ha quedado sin SOL. Puedes pelear sin apostar.",
    "Bets paused: the account that pays devnet fees ran out of SOL. You can still fight without betting.",
  ),
  tx_slow: tr("Solana devnet va lento ahora mismo. Inténtalo de nuevo.", "Solana devnet is slow right now. Try again."),
  storage: tr("Este navegador no permite guardar datos.", "This browser can't store data."),
};
const fail = (code: string): never => {
  throw new Error(ERRORS[code] ?? tr("No se pudo conectar con Solana. Inténtalo de nuevo.", "Couldn't reach Solana. Try again."));
};

// ---------- estado local ----------

const KEY = "mf-player";
function load(): PlayerState | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as PlayerState) : null;
  } catch {
    return null;
  }
}
function save(p: PlayerState) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    fail("storage");
  }
  return p;
}
/** Dirección del jugador (se guarda al crear su clave en chain.ts). */
const myAddress = () => {
  try {
    return localStorage.getItem("mf-pk");
  } catch {
    return null;
  }
};

let boardCache: { at: number; data: BoardFile; synced: boolean } | null = null;
let syncing: Promise<BoardFile> | null = null;

const loadCachedBoard = (): BoardFile | null => {
  try {
    const raw = localStorage.getItem("mf-board");
    return raw ? (JSON.parse(raw) as BoardFile) : null;
  } catch {
    return null;
  }
};
const saveCachedBoard = (b: BoardFile) => {
  try {
    localStorage.setItem("mf-board", JSON.stringify(b));
  } catch {
    /* sin espacio: no pasa nada, se recalcula */
  }
};

/** Podio publicado por el bot (si lo hay). */
async function fetchPublished(): Promise<BoardFile | null> {
  try {
    const r = await fetch(`${BOARD_URL}?t=${Math.floor(Date.now() / 60_000)}`, { cache: "no-store" });
    return r.ok ? ((await r.json()) as BoardFile) : null;
  } catch {
    return null;
  }
}

/**
 * Podio actual: el más avanzado entre el publicado por el bot y el guardado en
 * este móvil, puesto al día leyendo directamente de devnet (`sync`).
 */
async function fetchBoard(sync = false): Promise<BoardFile | null> {
  if (boardCache && (boardCache.synced || !sync) && Date.now() - boardCache.at < (sync ? 15_000 : 60_000)) return boardCache.data;
  if (syncing) return syncing.catch(() => boardCache?.data ?? null);
  const run = (async () => {
    const [published, cached] = [await fetchPublished(), loadCachedBoard()];
    let board = [published, cached, boardCache?.data].filter(Boolean).sort((a, b) => b!.slot - a!.slot)[0] ?? emptyBoard();
    board = JSON.parse(JSON.stringify(board)) as BoardFile;
    if (sync) {
      const chain = await import("./chain");
      await chain.syncBoard(board);
    }
    boardCache = { at: Date.now(), data: board, synced: sync };
    saveCachedBoard(board);
    return board;
  })();
  syncing = run;
  try {
    return await run;
  } catch {
    return boardCache?.data ?? loadCachedBoard();
  } finally {
    syncing = null;
  }
}

const toProfile = (p: PlayerState, board: BoardFile | null): Profile => ({
  name: p.name, balance: p.balance, wins: p.wins, losses: p.losses, streak: p.streak,
  best_streak: p.best_streak, best_balance: p.best_balance, bets: p.bets,
  rank: board ? rankOf(board.players, p.balance) : null,
  refill_at: p.last_refill === null ? null : new Date((p.last_refill + REFILL_EVERY_S) * 1000).toISOString(),
});

/** Tu perfil: el del podio si ya incluye todas tus apuestas; si no, el de este móvil. */
async function me(): Promise<Profile | null> {
  const local = load();
  const board = await fetchBoard();
  const pk = myAddress();
  const remote = pk && board ? board.players[pk] : undefined;
  if (remote && (!local || remote.last_slot >= local.last_slot)) {
    // Tu nombre local, salvo que en el podio sea de otro jugador.
    const taken = local && board!.names[local.name.toLowerCase()] && board!.names[local.name.toLowerCase()] !== pk;
    const merged = save({ ...remote, name: local && !taken ? local.name : remote.name });
    return toProfile(merged, board);
  }
  return local ? toProfile(local, board) : null;
}

async function register(name: string): Promise<Profile> {
  const n = name.trim();
  if (!validName(n)) fail("bad_name");
  const board = await fetchBoard(true);
  const owner = board?.names[n.toLowerCase()];
  if (owner && owner !== myAddress()) fail("name_taken");
  const p = load();
  return toProfile(save(p ? { ...p, name: n } : newPlayer(n)), board);
}

async function bet(f: [Fighter, Fighter], pick: 0 | 1, stake: number): Promise<BetResult> {
  const p = load() ?? fail("no_player");
  if (!(Number.isInteger(stake) && stake >= MIN_STAKE && stake <= p.balance)) fail("bad_stake");
  const text = betMemo(p.name, pick, stake, f);
  const memo = parseMemo(text);
  if (!memo || memo.kind !== "bet") return fail("bad_stake");
  const chain = await import("./chain");
  let landed;
  try {
    landed = await chain.sendMemo(text);
  } catch (e) {
    return fail((e as Error).message);
  }
  const r = resolveBet(memo, landed.blockhash, landed.signature);
  applyBet(p, memo, r.payout, landed.slot);
  save(p);
  return { events: r.events, winner: r.winner, mult: r.mult, stake, payout: r.payout, signature: landed.signature, profile: toProfile(p, await fetchBoard()) };
}

async function refill(): Promise<Profile> {
  const p = load() ?? fail("no_player");
  if (!canRefill(p, Math.floor(Date.now() / 1000))) fail("refill_wait");
  const chain = await import("./chain");
  let landed;
  try {
    landed = await chain.sendMemo(refillMemo());
  } catch (e) {
    return fail((e as Error).message);
  }
  applyRefill(p, landed.blockTime, landed.slot);
  return toProfile(save(p), await fetchBoard());
}

async function leaderboard(): Promise<Board> {
  const b = await fetchBoard(true);
  if (!b) throw new Error(tr("No se pudo leer el podio de Solana. Inténtalo de nuevo.", "Couldn't read the podium from Solana. Try again."));
  return { top: b.top, streaks: b.streaks, players: Object.keys(b.players).length, updated: b.updated };
}

export const backend = { me, register, bet, refill, leaderboard };
