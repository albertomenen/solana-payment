// Bot del podio de Memecoin Fighters.
//
// Lee las apuestas nuevas registradas en Solana devnet (transacciones con memo
// pagadas por la cuenta patrocinadora), recalcula cada pelea con el mismo motor
// que el juego y escribe el podio en un JSON. El workflow podium.yml lo publica
// en la rama `podium-data`. El juego también sabe ponerse al día por su cuenta
// (ver app/src/battle/ledgerRpc.ts), así que el bot solo es un atajo.
//
// Uso: BOARD_PATH=leaderboard.json SPONSOR=<dirección> node podium.cjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";
import { BoardFile, emptyBoard } from "../app/src/battle/ledger";
import { catchUp } from "../app/src/battle/ledgerRpc";

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const BOARD_PATH = process.env.BOARD_PATH ?? "leaderboard.json";
const SPONSOR = new PublicKey(process.env.SPONSOR!);
const connection = new Connection(RPC, "confirmed");

async function main() {
  const board: BoardFile = existsSync(BOARD_PATH) ? JSON.parse(readFileSync(BOARD_PATH, "utf8")) : emptyBoard();
  const s = await catchUp(connection, SPONSOR, board);
  board.updated = new Date().toISOString();
  writeFileSync(BOARD_PATH, JSON.stringify(board));

  const balance = await connection.getBalance(SPONSOR).catch(() => -1);
  console.log(`Patrocinador ${SPONSOR.toBase58()} · ${s.found} transacciones nuevas`);
  console.log(`✅ ${s.bets} apuestas, ${s.refills} recargas, ${s.rejected} rechazadas · ${Object.keys(board.players).length} jugadores`);
  console.log(`Saldo del patrocinador: ${balance / 1e9} SOL de devnet`);
  if (balance >= 0 && balance < 0.05e9) {
    console.log(`::warning::La cuenta patrocinadora ${SPONSOR.toBase58()} se está quedando sin SOL de devnet: envíale SOL desde faucet.solana.com`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
