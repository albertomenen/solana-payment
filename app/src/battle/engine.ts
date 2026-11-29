// Motor de batalla de memecoins: estadísticas a partir de datos de mercado y
// combate por turnos determinista (misma semilla => misma batalla).
import type { CoinData } from "./data";
import { tr } from "../i18n";

export type MonType = "pump" | "ballena" | "diamante" | "fantasma";

export const TYPE_INFO: Record<MonType, { label: string; emoji: string; beats: MonType }> = {
  pump: { label: "Pump", emoji: "🔥", beats: "ballena" },
  ballena: { label: tr("Ballena", "Whale"), emoji: "🐋", beats: "diamante" },
  diamante: { label: tr("Diamante", "Diamond"), emoji: "💎", beats: "fantasma" },
  fantasma: { label: tr("Fantasma", "Ghost"), emoji: "👻", beats: "pump" },
};

export interface Stats {
  hp: number;
  atk: number;
  def: number;
  spd: number;
  spc: number; // especial: "remontada" de las olvidadas
}

export interface Fighter {
  coin: CoinData;
  type: MonType;
  stats: Stats;
  /** Puntuación z del movimiento reciente (24 h) frente a su volatilidad. */
  z: number;
  /** 0..1: lo "olvidada" que está (caída desde máximos, poco movimiento). */
  forgotten: number;
}

/** Puntos totales iguales para todas: lo que cambia es el reparto. */
const BUDGET = 300;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
/** Mapea log10(v) del rango [lo, hi] a 0..1. */
const logScale = (v: number, lo: number, hi: number) =>
  clamp((Math.log10(Math.max(v, 1e-12)) - lo) / (hi - lo), 0, 1);

/** Volatilidad diaria típica (fracción): histórico si existe, si no, estimada. */
export function dailyVol(c: CoinData) {
  if (c.history?.dailyVol) return clamp(c.history.dailyVol, 0.005, 2);
  const { h1, h6, h24 } = c.change;
  // Escalado tipo raíz del tiempo de los movimientos recientes.
  const est = Math.max(Math.abs(h24), Math.abs(h6) * 2, Math.abs(h1) * 4.9) / 100;
  return clamp(est, 0.02, 2);
}

export function makeFighter(c: CoinData): Fighter {
  const vol = dailyVol(c);
  const z = clamp(c.change.h24 / 100 / vol, -4, 4);
  const turnover = c.volume24 / Math.max(c.marketCap, 1);
  const drawdown = c.history?.drawdown ?? 0;
  const daysSinceAth = c.history?.daysSinceAth ?? 0;
  const forgotten = clamp(
    0.55 * drawdown + 0.25 * clamp(daysSinceAth / 365, 0, 1) + 0.2 * (1 - logScale(turnover, -3.5, 0)),
    0,
    1,
  );

  // Puntuaciones 0..1 de cada faceta.
  const momentum = sigmoid(z * 1.2);
  const stability = clamp(1 - Math.log10(vol * 100) / 2.3, 0, 1) * 0.6 + logScale(c.liquidity / Math.max(c.marketCap, 1), -3, -0.5) * 0.4;
  const speed = logScale(turnover, -3, 0.3);
  const size = logScale(c.marketCap, 4, 10);
  const age = clamp((Date.now() - (c.createdAt || Date.now())) / (86400_000 * 730), 0, 1);

  // Reparto del presupuesto: base fija + parte proporcional al perfil.
  const w = {
    hp: 0.6 + 0.6 * size + 0.4 * age,
    atk: 0.6 + 1.2 * momentum,
    def: 0.6 + 1.0 * stability,
    spd: 0.6 + 1.0 * speed,
    spc: 0.4 + 1.4 * forgotten,
  };
  const total = w.hp + w.atk + w.def + w.spd + w.spc;
  // Reparto exacto del presupuesto (método del mayor resto): la suma siempre es BUDGET.
  const keys = ["hp", "atk", "def", "spd", "spc"] as const;
  const raw = keys.map((k) => (w[k] / total) * BUDGET);
  const pts = raw.map(Math.floor);
  let left = BUDGET - pts.reduce((s, v) => s + v, 0);
  for (const i of raw.map((v, i) => i).sort((a, b) => (raw[b] % 1) - (raw[a] % 1))) {
    if (left-- <= 0) break;
    pts[i]++;
  }
  const stats: Stats = { hp: pts[0], atk: pts[1], def: pts[2], spd: pts[3], spc: pts[4] };

  const type: MonType =
    forgotten > 0.6 ? "fantasma"
      : momentum > 0.7 ? "pump"
      : c.marketCap > 3e8 ? "ballena"
      : stability > 0.55 ? "diamante"
      : momentum >= 0.5 ? "pump"
      : "fantasma";

  return { coin: c, type, stats, z, forgotten };
}

// ---------------- combate ----------------

/** PRNG determinista (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(...parts: string[]) {
  let h = 2166136261;
  for (const c of parts.join("|")) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

const MOVES: Record<MonType, { name: string; power: number }[]> = {
  pump: [{ name: tr("Vela verde", "Green candle"), power: 1 }, { name: "To the moon", power: 1.35 }],
  ballena: [{ name: tr("Coletazo", "Tail slap"), power: 1 }, { name: tr("Tsunami de liquidez", "Liquidity tsunami"), power: 1.3 }],
  diamante: [{ name: tr("Manos de diamante", "Diamond hands"), power: 0.9 }, { name: tr("Brillo cortante", "Razor shine"), power: 1.25 }],
  fantasma: [{ name: tr("Susurro", "Whisper"), power: 0.95 }, { name: tr("Remontada", "Comeback"), power: 1.45 }],
};

/** Nombre del ataque (normal o especial) de cada tipo. */
export const moveName = (type: MonType, special: boolean) => MOVES[type][special ? 1 : 0].name;

/** Probabilidad (0..1) de que gane `a`, simulando muchas peleas. */
export function winChance(a: Fighter, b: Fighter, n = 1000) {
  let w = 0;
  for (let i = 0; i < n; i++) {
    const ev = simulate(a, b, hashSeed("odds", String(i)));
    if ((ev[ev.length - 1] as { winner: number }).winner === 0) w++;
  }
  return w / n;
}

/** Multiplicador del premio: 5 % de margen, entre x1.05 y x8 (igual que el servidor). */
export const payoutMult = (p: number) => Math.min(8, Math.max(1.05, Math.round((0.95 / Math.max(p, 0.01)) * 100) / 100));

export type BattleEvent =
  | { kind: "attack"; by: 0 | 1; move: string; special: boolean; damage: number; crit: boolean; effective: boolean; hp: [number, number] }
  | { kind: "miss"; by: 0 | 1; move: string; special: boolean }
  | { kind: "revive"; by: 0 | 1; hp: [number, number] }
  | { kind: "end"; winner: 0 | 1; turns: number };

/** Parámetros del combate (ajustados con miles de batallas entre memecoins reales). */
export const TUNING = { hpBase: 90, hpMult: 1.2, baseDmg: 25, missBase: 0.1, dodge: 0.25, critBase: 0.06, critDiv: 900, typeMult: 1.1, varLo: 0.65, varSpan: 0.7, revive: 0.12, reviveF: 0.2 };

const maxHp = (f: Fighter) => Math.round(TUNING.hpBase + f.stats.hp * TUNING.hpMult);

/** Simula la batalla completa. `seed` la hace reproducible. */
export function simulate(a: Fighter, b: Fighter, seed: number): BattleEvent[] {
  const r = rng(seed);
  const f = [a, b] as const;
  const hp: [number, number] = [maxHp(a), maxHp(b)];
  const revived = [false, false];
  const events: BattleEvent[] = [];

  for (let turn = 1; turn <= 40; turn++) {
    // Más velocidad => más probabilidad de golpear primero.
    const first: 0 | 1 = r() < f[0].stats.spd / (f[0].stats.spd + f[1].stats.spd) ? 0 : 1;
    for (const by of [first, (1 - first) as 0 | 1]) {
      const me = f[by];
      const foe = f[1 - by];
      const myHpFrac = hp[by] / maxHp(me);
      const moves = MOVES[me.type];
      const special = r() < 0.3;
      const move = special ? moves[1] : moves[0];

      // Fallo: base + esquiva si el rival es más rápido.
      const dodge = TUNING.dodge * Math.max(0, (foe.stats.spd - me.stats.spd) / (foe.stats.spd + me.stats.spd));
      if (r() < TUNING.missBase + dodge) {
        events.push({ kind: "miss", by, move: move.name, special });
        continue;
      }
      // Críticos: base + especial; las olvidadas aún más cuanto peor van.
      let critChance = TUNING.critBase + me.stats.spc / TUNING.critDiv;
      if (me.type === "fantasma") critChance += (1 - myHpFrac) * 0.15 * (0.5 + me.forgotten);
      const crit = r() < critChance;
      const effective = TYPE_INFO[me.type].beats === foe.type;
      // "Furia": moverse mucho respecto a lo normal da un pequeño extra.
      const fury = 1 + clamp(me.z, 0, 3) * 0.04;
      const base = TUNING.baseDmg * move.power * (me.stats.atk / (me.stats.atk + foe.stats.def)) * 2;
      const damage = Math.max(
        1,
        Math.round(base * fury * (effective ? TUNING.typeMult : 1) * (crit ? 1.8 : 1) * (TUNING.varLo + r() * TUNING.varSpan)),
      );
      hp[1 - by] = Math.max(0, hp[1 - by] - damage);
      events.push({ kind: "attack", by, move: move.name, special, damage, crit, effective, hp: [hp[0], hp[1]] });

      if (hp[1 - by] === 0) {
        // Las fantasma pueden resucitar una vez.
        const loser = (1 - by) as 0 | 1;
        if (f[loser].type === "fantasma" && !revived[loser] && r() < TUNING.revive + TUNING.reviveF * f[loser].forgotten) {
          revived[loser] = true;
          hp[loser] = Math.round(maxHp(f[loser]) * 0.25);
          events.push({ kind: "revive", by: loser, hp: [hp[0], hp[1]] });
          continue;
        }
        events.push({ kind: "end", winner: by, turns: turn });
        return events;
      }
    }
  }
  // Sin KO: gana quien conserve más vida proporcional.
  const winner: 0 | 1 = hp[0] / maxHp(a) >= hp[1] / maxHp(b) ? 0 : 1;
  events.push({ kind: "end", winner, turns: 40 });
  return events;
}

export { maxHp };
