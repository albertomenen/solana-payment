// Envío de apuestas a Solana devnet (se carga solo al apostar).
//
// Las comisiones (0,000005 SOL de devnet por apuesta) las paga una cuenta
// "patrocinadora" para que los jugadores no necesiten wallet ni SOL.
// Su clave es pública A PROPÓSITO: solo tiene SOL de devnet, que no vale dinero.
// Cada jugador firma sus apuestas con su propia clave, guardada en su móvil.
import { Buffer } from "buffer";
(globalThis as unknown as { Buffer: typeof Buffer }).Buffer ??= Buffer;
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { RPC_URL } from "../config";
import type { BoardFile } from "./ledger";

const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const SPONSOR = Keypair.fromSecretKey(Uint8Array.from([171,254,224,37,166,140,73,77,139,218,131,91,41,21,62,249,74,91,167,91,192,114,30,133,47,110,0,29,44,21,39,211,244,205,251,129,231,207,35,47,116,107,33,138,100,143,134,118,59,114,102,123,17,44,80,85,239,159,193,38,38,15,30,197]));
export const SPONSOR_ADDRESS = SPONSOR.publicKey.toBase58();

const connection = new Connection(RPC_URL, "confirmed");

/** Clave del jugador (se crea la primera vez y se guarda en este dispositivo). */
export function playerKey(): Keypair {
  const raw = localStorage.getItem("mf-key");
  const kp = raw ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw))) : Keypair.generate();
  if (!raw) localStorage.setItem("mf-key", JSON.stringify(Array.from(kp.secretKey)));
  localStorage.setItem("mf-pk", kp.publicKey.toBase58());
  return kp;
}

export const playerAddress = () => playerKey().publicKey.toBase58();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Landed { signature: string; slot: number; blockTime: number; blockhash: string }

/** Envía la nota firmada por el jugador y espera al bloque en el que entra. */
export async function sendMemo(text: string): Promise<Landed> {
  const player = playerKey();
  const ix = new TransactionInstruction({
    programId: MEMO_PROGRAM,
    keys: [{ pubkey: player.publicKey, isSigner: true, isWritable: false }],
    data: Buffer.from(text, "utf8"),
  });
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  void lastValidBlockHeight;
  const tx = new Transaction({ feePayer: SPONSOR.publicKey, blockhash, lastValidBlockHeight }).add(ix);
  tx.sign(SPONSOR, player);
  let signature: string;
  try {
    signature = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 5 });
  } catch (e) {
    const msg = String((e as Error).message);
    if (/insufficient|no record of a prior credit|0x1\b/i.test(msg)) throw new Error("sponsor_empty");
    throw e;
  }
  // Espera a que se confirme consultando cada medio segundo (sin WebSocket: más fiable en móviles).
  let slot = 0;
  for (let i = 0; i < 90 && !slot; i++) {
    const st = (await connection.getSignatureStatuses([signature]).catch(() => null))?.value[0];
    if (st?.err) throw new Error("tx_failed");
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) slot = st.slot;
    else await sleep(500);
  }
  if (!slot) throw new Error("tx_slow");

  // Hash del bloque que contiene la apuesta (puede tardar un momento en estar disponible).
  for (let i = 0; i < 20; i++) {
    const t = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    if (t?.slot) {
      const b = await connection
        .getBlock(t.slot, { commitment: "confirmed", transactionDetails: "none", rewards: false, maxSupportedTransactionVersion: 0 })
        .catch(() => null);
      if (b?.blockhash) return { signature, slot: t.slot, blockTime: t.blockTime ?? b.blockTime ?? Math.floor(Date.now() / 1000), blockhash: b.blockhash };
    }
    await sleep(700);
  }
  throw new Error("tx_slow");
}

export const sponsorBalance = () => connection.getBalance(SPONSOR.publicKey);

/** Pone el podio al día leyendo directamente de devnet. */
export async function syncBoard(board: BoardFile) {
  const { catchUp } = await import("./ledgerRpc");
  return catchUp(connection, SPONSOR.publicKey, board);
}
