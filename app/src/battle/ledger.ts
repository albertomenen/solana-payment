// Libro de apuestas de Memecoin Fighters, guardado en Solana devnet.
//
// Cada apuesta es una transacción con una nota (memo) firmada por el jugador.
// El resultado sale del hash del bloque en el que entra la transacción, que
// nadie conoce al apostar. Este archivo lo usan igual el juego (para enseñar
// el resultado al momento) y el bot del podio (para recalcular todo y publicar
// el ranking), así que ambos llegan siempre al mismo resultado.
import { Fighter, MonType, hashSeed, payoutMult, simulate, winChance } from "./engine";
import type { BattleEvent } from "./engine";

export const MEMO_TAG = "MF1";
export const START_BALANCE = 1000;
export const MIN_STAKE = 10;
export const REFILL_AMOUNT = 500;
export const REFILL_BELOW = 50;
export const REFILL_EVERY_S = 12 * 3600;
export const MIN_BETS_PODIUM = 5;

const TYPES: MonType[] = ["pump", "ballena", "diamante", "fantasma"];
const NAME_RE = /^[\p{L}\p{N}_. -]{3,16}$/u;
export const validName = (n: string) => NAME_RE.test(n) && n.trim() === n;

/** Luchador tal y como viaja en la nota: [tipo, hp, atk, def, spd, spc, z, olvido, símbolo]. */
export type FighterWire = [MonType, number, number, number, number, number, number, number, string];

export const toWire = (f: Fighter): FighterWire => [
  f.type, f.stats.hp, f.stats.atk, f.stats.def, f.stats.spd, f.stats.spc,
  Math.round(f.z * 1000) / 1000, Math.round(f.forgotten * 1000) / 1000, f.coin.symbol.slice(0, 12),
];

/** Reconstruye el luchador (solo lo que usa el motor) a partir de la nota. */
export const fromWire = (w: FighterWire): Fighter => ({
  type: w[0],
  stats: { hp: w[1], atk: w[2], def: w[3], spd: w[4], spc: w[5] },
  z: w[6],
  forgotten: w[7],
  coin: { symbol: w[8] } as Fighter["coin"],
});

function validWire(w: unknown): w is FighterWire {
  if (!Array.isArray(w) || w.length !== 9 || !TYPES.includes(w[0])) return false;
  const st = w.slice(1, 6);
  if (!st.every((v) => Number.isInteger(v) && v >= 5 && v <= 200)) return false;
  if (st.reduce((s: number, v: number) => s + v, 0) !== 300) return false;
  if (typeof w[6] !== "number" || Math.abs(w[6]) > 4) return false;
  if (typeof w[7] !== "number" || w[7] < 0 || w[7] > 1) return false;
  return typeof w[8] === "string" && w[8].length <= 12;
}

export type Memo =
  | { kind: "bet"; name: string; pick: 0 | 1; stake: number; f0: FighterWire; f1: FighterWire }
  | { kind: "refill" };

export const betMemo = (name: string, pick: 0 | 1, stake: number, f: [Fighter, Fighter]) =>
  JSON.stringify([MEMO_TAG, "b", name, pick, stake, toWire(f[0]), toWire(f[1])]);
export const refillMemo = () => JSON.stringify([MEMO_TAG, "r"]);

export function parseMemo(text: string): Memo | null {
  try {
    const m = JSON.parse(text);
    if (!Array.isArray(m) || m[0] !== MEMO_TAG) return null;
    if (m[1] === "r") return { kind: "refill" };
    if (m[1] !== "b" || m.length !== 7) return null;
    const [, , name, pick, stake, f0, f1] = m;
    if (typeof name !== "string" || !validName(name)) return null;
    if (pick !== 0 && pick !== 1) return null;
    if (!Number.isInteger(stake) || stake < MIN_STAKE) return null;
    if (!validWire(f0) || !validWire(f1)) return null;
    return { kind: "bet", name, pick, stake, f0, f1 };
  } catch {
    return null;
  }
}

/** Pelea decidida por el hash del bloque + la firma de la transacción. */
export function resolveBet(memo: Extract<Memo, { kind: "bet" }>, blockhash: string, signature: string) {
  const f: [Fighter, Fighter] = [fromWire(memo.f0), fromWire(memo.f1)];
  const chance = winChance(f[0], f[1]);
  const mult = payoutMult(memo.pick === 0 ? chance : 1 - chance);
  const events: BattleEvent[] = simulate(f[0], f[1], hashSeed(blockhash, signature));
  const winner = (events[events.length - 1] as Extract<BattleEvent, { kind: "end" }>).winner;
  const payout = winner === memo.pick ? Math.floor(memo.stake * mult) : 0;
  return { events, winner, mult, payout };
}

// ---------- estado de cada jugador ----------

export interface PlayerState {
  name: string;
  balance: number;
  wins: number;
  losses: number;
  streak: number;
  best_streak: number;
  best_balance: number;
  bets: number;
  /** Último slot de una transacción suya ya procesada. */
  last_slot: number;
  /** Momento (unix, s) de la última recarga. */
  last_refill: number | null;
}

export const newPlayer = (name: string): PlayerState => ({
  name, balance: START_BALANCE, wins: 0, losses: 0, streak: 0, best_streak: 0,
  best_balance: START_BALANCE, bets: 0, last_slot: 0, last_refill: null,
});

export const canRefill = (p: PlayerState, nowS: number) =>
  p.balance < REFILL_BELOW && (p.last_refill === null || nowS - p.last_refill >= REFILL_EVERY_S);

/** Aplica una apuesta ya resuelta. Devuelve false si no era válida (sin saldo). */
export function applyBet(p: PlayerState, memo: Extract<Memo, { kind: "bet" }>, payout: number, slot: number): boolean {
  p.last_slot = Math.max(p.last_slot, slot);
  if (memo.stake > p.balance) return false;
  const won = payout > 0;
  p.balance = p.balance - memo.stake + payout;
  p.bets += 1;
  if (won) p.wins += 1;
  else p.losses += 1;
  p.streak = won ? p.streak + 1 : 0;
  p.best_streak = Math.max(p.best_streak, p.streak);
  p.best_balance = Math.max(p.best_balance, p.balance);
  return true;
}

export function applyRefill(p: PlayerState, blockTime: number, slot: number): boolean {
  p.last_slot = Math.max(p.last_slot, slot);
  if (!canRefill(p, blockTime)) return false;
  p.balance = REFILL_AMOUNT;
  p.streak = 0;
  p.last_refill = blockTime;
  return true;
}

// ---------- podio publicado por el bot ----------

export interface BoardRow { name: string; balance: number; wins: number; losses: number; best_streak: number }

export interface BoardFile {
  v: 1;
  updated: string;
  /** Firma más reciente ya procesada. */
  cursor: string | null;
  slot: number;
  players: Record<string, PlayerState>;
  /** nombre en minúsculas → dirección del jugador. */
  names: Record<string, string>;
  top: BoardRow[];
  streaks: BoardRow[];
}

export const emptyBoard = (): BoardFile => ({
  v: 1, updated: new Date(0).toISOString(), cursor: null, slot: 0, players: {}, names: {}, top: [], streaks: [],
});

const row = (p: PlayerState): BoardRow => ({ name: p.name, balance: p.balance, wins: p.wins, losses: p.losses, best_streak: p.best_streak });

export function rankings(players: Record<string, PlayerState>) {
  const all = Object.values(players);
  const top = all
    .filter((p) => p.bets >= MIN_BETS_PODIUM)
    .sort((a, b) => b.balance - a.balance || b.best_streak - a.best_streak)
    .slice(0, 10)
    .map(row);
  const streaks = all
    .filter((p) => p.best_streak > 0)
    .sort((a, b) => b.best_streak - a.best_streak || b.balance - a.balance)
    .slice(0, 10)
    .map(row);
  return { top, streaks };
}

/** Puesto de un saldo entre los que ya pueden entrar al podio. */
export const rankOf = (players: Record<string, PlayerState>, balance: number) =>
  1 + Object.values(players).filter((p) => p.bets >= MIN_BETS_PODIUM && p.balance > balance).length;
