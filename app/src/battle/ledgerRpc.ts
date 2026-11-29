// Lee de Solana devnet las apuestas nuevas y las aplica al podio.
// Lo usan igual el juego (para ponerse al día sin depender del bot) y el bot.
import { Connection, ParsedTransactionWithMeta, PublicKey } from "@solana/web3.js";
import { BoardFile, applyBet, applyRefill, newPlayer, parseMemo, rankings, resolveBet } from "./ledger";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reintenta llamadas al RPC público (a veces responde 429). */
async function retry<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(600 * 2 ** i);
    }
  }
}

/** Ejecuta `fn` sobre `items` con como mucho `n` a la vez. */
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  }));
  return out;
}

const memoOf = (tx: ParsedTransactionWithMeta) => {
  for (const ix of tx.transaction.message.instructions)
    if ("parsed" in ix && ix.program === "spl-memo" && typeof ix.parsed === "string") return ix.parsed;
  return null;
};

/** Cada nombre es de quien lo usó primero; si ya es de otro, se le añade un sufijo. */
export function claimName(board: BoardFile, pk: string, want: string) {
  const p = board.players[pk];
  const owner = board.names[want.toLowerCase()];
  if (!owner || owner === pk) {
    if (board.names[p.name.toLowerCase()] === pk && p.name.toLowerCase() !== want.toLowerCase()) delete board.names[p.name.toLowerCase()];
    p.name = want;
    board.names[want.toLowerCase()] = pk;
  } else if (board.names[p.name.toLowerCase()] !== pk) {
    p.name = `${want.slice(0, 11)}-${pk.slice(0, 4)}`;
    board.names[p.name.toLowerCase()] = pk;
  }
}

/**
 * Pone el podio al día con las transacciones del patrocinador posteriores a
 * `board.cursor`. Modifica `board` y devuelve un resumen.
 */
export async function catchUp(connection: Connection, sponsor: PublicKey, board: BoardFile, onProgress?: (done: number, total: number) => void) {
  // 1) Firmas nuevas (la API las da de más nueva a más antigua, por páginas).
  const sigs: { signature: string; slot: number }[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await retry(() => connection.getSignaturesForAddress(sponsor, { before, until: board.cursor ?? undefined, limit: 1000 }));
    sigs.push(...page.filter((s) => !s.err));
    if (page.length < 1000) break;
    before = page[page.length - 1].signature;
  }
  // Orden determinista: por slot y, dentro del mismo slot, por firma.
  sigs.sort((a, b) => a.slot - b.slot || (a.signature < b.signature ? -1 : 1));
  const stats = { found: sigs.length, bets: 0, refills: 0, rejected: 0 };
  if (!sigs.length) return stats;

  // 2) Transacciones (en lotes) y hash de cada bloque.
  // Ojo: el RPC puede devolver los lotes desordenados, así que se emparejan por firma.
  const bySig = new Map<string, ParsedTransactionWithMeta>();
  for (let i = 0; i < sigs.length; i += 25) {
    const chunk = sigs.slice(i, i + 25).map((s) => s.signature);
    const got = await retry(() => connection.getParsedTransactions(chunk, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }));
    for (const tx of got) if (tx) bySig.set(tx.transaction.signatures[0], tx);
    onProgress?.(Math.min(i + 25, sigs.length), sigs.length);
  }
  const txs = sigs.map((s) => bySig.get(s.signature) ?? null);
  if (txs.some((t) => !t)) throw new Error("transacciones incompletas: se reintentará");
  const isBet = (k: number) => {
    const m = txs[k] && memoOf(txs[k]!);
    return m ? parseMemo(m)?.kind === "bet" : false;
  };
  const betSlots = [...new Set(sigs.filter((_, k) => isBet(k)).map((s) => s.slot))];
  const hashes = new Map<number, string>();
  await pool(betSlots, 4, async (slot) => {
    const b = await retry(() => connection.getBlock(slot, { commitment: "confirmed", transactionDetails: "none", rewards: false, maxSupportedTransactionVersion: 0 }));
    if (b) hashes.set(slot, b.blockhash);
  });

  // 3) Aplicar en orden.
  sigs.forEach((s, k) => {
    const tx = txs[k];
    if (!tx || tx.meta?.err) return;
    const text = memoOf(tx);
    const signer = tx.transaction.message.accountKeys.find((a) => a.signer && !a.pubkey.equals(sponsor));
    const pk = signer?.pubkey.toBase58();
    const memo = text ? parseMemo(text) : null;
    if (!memo || !pk) return;
    if (memo.kind === "bet") {
      const hash = hashes.get(s.slot);
      if (!hash) throw new Error(`sin bloque ${s.slot}`);
      const p = (board.players[pk] ??= newPlayer(memo.name));
      claimName(board, pk, memo.name);
      const r = resolveBet(memo, hash, s.signature);
      if (applyBet(p, memo, r.payout, s.slot)) stats.bets++;
      else stats.rejected++;
    } else {
      const p = board.players[pk];
      if (p && applyRefill(p, tx.blockTime ?? 0, s.slot)) stats.refills++;
      else stats.rejected++;
    }
  });

  board.cursor = sigs[sigs.length - 1].signature;
  board.slot = sigs[sigs.length - 1].slot;
  Object.assign(board, rankings(board.players));
  board.updated = new Date().toISOString();
  return stats;
}
