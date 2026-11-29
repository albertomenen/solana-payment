// Bot del podio de Memecoin Fighters.
//
// Lee las apuestas nuevas registradas en Solana devnet (transacciones con memo
// pagadas por la cuenta patrocinadora), recalcula cada pelea con el mismo motor
// que el juego y escribe el podio en un JSON. El workflow podium.yml lo publica
// en la rama `podium-data`, de donde lo lee el juego.
//
// Uso: BOARD_PATH=leaderboard.json SPONSOR=<dirección> node podium.cjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Connection, ParsedTransactionWithMeta, PublicKey } from "@solana/web3.js";
import {
  BoardFile, applyBet, applyRefill, emptyBoard, newPlayer, parseMemo, rankings, resolveBet,
} from "../app/src/battle/ledger";

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const BOARD_PATH = process.env.BOARD_PATH ?? "leaderboard.json";
const SPONSOR = new PublicKey(process.env.SPONSOR!);
const connection = new Connection(RPC, "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reintenta llamadas al RPC público (a veces responde 429). */
async function retry<T>(fn: () => Promise<T>, tries = 6): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(800 * 2 ** i);
    }
  }
}

/** Firmas nuevas (más antiguas primero) desde el cursor. */
async function newSignatures(cursor: string | null) {
  const out: { signature: string; slot: number; err: unknown }[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await retry(() => connection.getSignaturesForAddress(SPONSOR, { before, until: cursor ?? undefined, limit: 1000 }));
    out.push(...page);
    if (page.length < 1000) break;
    before = page[page.length - 1].signature;
  }
  return out.reverse();
}

function memoOf(tx: ParsedTransactionWithMeta) {
  for (const ix of tx.transaction.message.instructions) {
    if ("parsed" in ix && ix.program === "spl-memo" && typeof ix.parsed === "string") return ix.parsed;
  }
  return null;
}

/** Firmante que no es la cuenta patrocinadora = el jugador. */
function playerOf(tx: ParsedTransactionWithMeta) {
  const k = tx.transaction.message.accountKeys.find((a) => a.signer && !a.pubkey.equals(SPONSOR));
  return k?.pubkey.toBase58() ?? null;
}

const blockhashCache = new Map<number, string>();
async function blockhashOf(slot: number) {
  if (!blockhashCache.has(slot)) {
    const b = await retry(() =>
      connection.getBlock(slot, { commitment: "confirmed", transactionDetails: "none", rewards: false, maxSupportedTransactionVersion: 0 }),
    );
    if (!b) throw new Error(`sin bloque ${slot}`);
    blockhashCache.set(slot, b.blockhash);
  }
  return blockhashCache.get(slot)!;
}

/** Cada nombre es de quien lo usó primero; si ya es de otro, se le añade un sufijo. */
function claimName(board: BoardFile, pk: string, want: string) {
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

async function main() {
  const board: BoardFile = existsSync(BOARD_PATH) ? JSON.parse(readFileSync(BOARD_PATH, "utf8")) : emptyBoard();
  const sigs = (await newSignatures(board.cursor)).filter((s) => !s.err);
  // Orden determinista: por slot y, dentro del mismo slot, por firma.
  sigs.sort((a, b) => a.slot - b.slot || (a.signature < b.signature ? -1 : 1));
  console.log(`Patrocinador ${SPONSOR.toBase58()} · ${sigs.length} transacciones nuevas`);

  let bets = 0, refills = 0, rejected = 0;
  for (const s of sigs) {
    const tx = await retry(() => connection.getParsedTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }));
    if (!tx || tx.meta?.err) continue;
    const text = memoOf(tx);
    const pk = playerOf(tx);
    const memo = text ? parseMemo(text) : null;
    if (!memo || !pk) continue;

    if (memo.kind === "bet") {
      const p = (board.players[pk] ??= newPlayer(memo.name));
      claimName(board, pk, memo.name);
      const r = resolveBet(memo, await blockhashOf(s.slot), s.signature);
      if (applyBet(p, memo, r.payout, s.slot)) bets++;
      else rejected++;
    } else {
      const p = board.players[pk];
      if (p && applyRefill(p, tx.blockTime ?? 0, s.slot)) refills++;
      else rejected++;
    }
  }

  if (sigs.length) {
    board.cursor = sigs[sigs.length - 1].signature;
    board.slot = sigs[sigs.length - 1].slot;
  }
  Object.assign(board, rankings(board.players));
  board.updated = new Date().toISOString();
  writeFileSync(BOARD_PATH, JSON.stringify(board));

  const balance = await connection.getBalance(SPONSOR).catch(() => -1);
  console.log(`✅ ${bets} apuestas, ${refills} recargas, ${rejected} rechazadas · ${Object.keys(board.players).length} jugadores`);
  console.log(`Saldo del patrocinador: ${balance / 1e9} SOL de devnet`);
  if (balance >= 0 && balance < 0.05e9) {
    console.log(`::warning::La cuenta patrocinadora ${SPONSOR.toBase58()} se está quedando sin SOL de devnet: envíale SOL desde faucet.solana.com`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
