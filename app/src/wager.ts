// Cliente mínimo del programa `wager`: codifica instrucciones y decodifica
// cuentas con el mismo formato (Borsh) que genera Anchor.
import { Buffer } from "buffer";
import {
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import bs58 from "bs58";
import { PROGRAM_ID } from "./config";

export enum Outcome {
  CreatorWins = 0,
  AcceptorWins = 1,
  Draw = 2,
}

export enum BetStatus {
  Open = 0,
  Matched = 1,
  Resolved = 2,
}

// sha256("global:<instrucción>")[0..8] y sha256("account:Bet")[0..8].
const IX = {
  createBet: [197, 42, 153, 2, 59, 63, 143, 246],
  acceptBet: [251, 25, 85, 221, 41, 69, 191, 252],
  cancelBet: [17, 248, 130, 128, 153, 227, 231, 9],
  submitResult: [240, 42, 89, 180, 10, 239, 9, 214],
  arbiterResolve: [72, 74, 145, 98, 97, 32, 107, 5],
  settle: [175, 42, 185, 87, 144, 131, 102, 212],
  refundExpired: [118, 153, 164, 244, 40, 128, 242, 250],
  resolveWithPrice: [147, 185, 42, 9, 42, 21, 90, 38],
};
const BET_DISCRIMINATOR = new Uint8Array([147, 23, 35, 59, 15, 75, 155, 32]);
/** Tamaño de la cuenta Bet (8 + Bet::INIT_SPACE). Las de versiones anteriores no coinciden. */
const BET_SIZE = 469;

/** Mensajes de `programs/wager/src/errors.rs` (códigos 6000+). */
export const PROGRAM_ERRORS = [
  "El importe debe ser mayor que cero",
  "La descripción es demasiado larga",
  "Fechas límite inválidas",
  "La apuesta no está en el estado requerido",
  "El plazo para aceptar la apuesta ha terminado",
  "Esta apuesta está reservada para otra wallet",
  "No puedes aceptar tu propia apuesta",
  "Solo los participantes pueden votar el resultado",
  "El plazo para resolver la apuesta ha terminado",
  "El plazo para resolver la apuesta todavía no ha terminado",
  "Esta apuesta no tiene árbitro o no eres tú",
  "El árbitro no puede ser uno de los participantes",
  "Cuenta de token incorrecta",
  "Desbordamiento aritmético",
  "Esta apuesta la resuelve el oráculo, no se vota",
  "Esta apuesta no tiene condición de precio",
  "El precio no corresponde al momento acordado",
  "El precio no es del activo acordado",
  "El precio de Pyth no está totalmente verificado",
  "Condición de precio inválida",
];

/** Los mismos mensajes, en inglés. */
export const PROGRAM_ERRORS_EN = [
  "The amount must be greater than zero",
  "The description is too long",
  "Invalid deadlines",
  "The bet isn't in the required state",
  "The time to accept this bet is over",
  "This bet is reserved for another wallet",
  "You can't accept your own bet",
  "Only the participants can vote on the result",
  "The time to resolve this bet is over",
  "The time to resolve this bet hasn't ended yet",
  "This bet has no arbiter, or it isn't you",
  "The arbiter can't be one of the participants",
  "Wrong token account",
  "Arithmetic overflow",
  "This bet is resolved by the oracle, not by votes",
  "This bet has no price condition",
  "The price isn't from the agreed time",
  "The price isn't for the agreed asset",
  "The Pyth price isn't fully verified",
  "Invalid price condition",
];

/** Condición de precio que resuelve el oráculo de Pyth. */
export interface PriceCondition {
  feedId: Uint8Array; // 32 bytes
  threshold: bigint; // precio = threshold * 10^expo
  expo: number;
  above: boolean; // true: gana el creador si el precio es mayor que el umbral
  resolveAt: number; // unix
}

// ---------- Borsh ----------

class Writer {
  private bytes: number[] = [];
  raw(b: ArrayLike<number>) {
    for (let i = 0; i < b.length; i++) this.bytes.push(b[i]);
    return this;
  }
  u8(v: number) {
    return this.raw([v]);
  }
  u64(v: bigint) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, v, true);
    return this.raw(b);
  }
  i32(v: number) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v, true);
    return this.raw(b);
  }
  bool(v: boolean) {
    return this.u8(v ? 1 : 0);
  }
  optCondition(c: PriceCondition | null) {
    if (!c) return this.u8(0);
    return this.u8(1).raw(c.feedId).i64(c.threshold).i32(c.expo).bool(c.above).i64(BigInt(c.resolveAt));
  }
  i64(v: bigint) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, v, true);
    return this.raw(b);
  }
  string(s: string) {
    const b = new TextEncoder().encode(s);
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, b.length, true);
    return this.raw(len).raw(b);
  }
  optPubkey(k: PublicKey | null) {
    return k ? this.u8(1).raw(k.toBytes()) : this.u8(0);
  }
  done() {
    return Buffer.from(this.bytes);
  }
}

class Reader {
  private o = 0;
  private view: DataView;
  constructor(private b: Uint8Array) {
    this.view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  u8() {
    return this.b[this.o++];
  }
  u64() {
    const v = this.view.getBigUint64(this.o, true);
    this.o += 8;
    return v;
  }
  i32() {
    const v = this.view.getInt32(this.o, true);
    this.o += 4;
    return v;
  }
  bytes(n: number) {
    const v = this.b.slice(this.o, this.o + n);
    this.o += n;
    return v;
  }
  optCondition(): PriceCondition | null {
    if (!this.u8()) return null;
    return {
      feedId: this.bytes(32),
      threshold: this.i64(),
      expo: this.i32(),
      above: this.u8() === 1,
      resolveAt: Number(this.i64()),
    };
  }
  i64() {
    const v = this.view.getBigInt64(this.o, true);
    this.o += 8;
    return v;
  }
  pubkey() {
    const k = new PublicKey(this.b.slice(this.o, this.o + 32));
    this.o += 32;
    return k;
  }
  optPubkey() {
    return this.u8() ? this.pubkey() : null;
  }
  optU8() {
    return this.u8() ? this.u8() : null;
  }
  string() {
    const len = this.view.getUint32(this.o, true);
    this.o += 4;
    const s = new TextDecoder().decode(this.b.slice(this.o, this.o + len));
    this.o += len;
    return s;
  }
}

// ---------- Cuentas ----------

export interface Bet {
  address: PublicKey;
  creator: PublicKey;
  opponent: PublicKey | null;
  acceptor: PublicKey;
  arbiter: PublicKey | null;
  mint: PublicKey;
  stake: bigint;
  betId: bigint;
  acceptDeadline: number;
  resolveDeadline: number;
  creatorVote: Outcome | null;
  acceptorVote: Outcome | null;
  outcome: Outcome | null;
  status: BetStatus;
  condition: PriceCondition | null;
  description: string;
}

export function decodeBet(address: PublicKey, data: Uint8Array): Bet {
  for (let i = 0; i < 8; i++) {
    if (data[i] !== BET_DISCRIMINATOR[i]) throw new Error("No es una cuenta Bet");
  }
  if (data.length !== BET_SIZE) throw new Error("Apuesta de una versión anterior del programa");
  const r = new Reader(data.subarray(8));
  const bet = {
    address,
    creator: r.pubkey(),
    opponent: r.optPubkey(),
    acceptor: r.pubkey(),
    arbiter: r.optPubkey(),
    mint: r.pubkey(),
    stake: r.u64(),
    betId: r.u64(),
    acceptDeadline: Number(r.i64()),
    resolveDeadline: Number(r.i64()),
    creatorVote: r.optU8(),
    acceptorVote: r.optU8(),
    outcome: r.optU8(),
    status: r.u8(),
  };
  r.u8(); // bump
  r.u8(); // vault_bump
  const condition = r.optCondition();
  return { ...bet, condition, description: r.string() };
}

export async function fetchBet(conn: Connection, address: PublicKey) {
  const info = await conn.getAccountInfo(address);
  return info ? decodeBet(address, info.data) : null;
}

export async function fetchAllBets(conn: Connection): Promise<Bet[]> {
  const accounts = await conn.getProgramAccounts(PROGRAM_ID, {
    filters: [{ dataSize: BET_SIZE }, { memcmp: { offset: 0, bytes: bs58.encode(BET_DISCRIMINATOR) } }],
  });
  // Las apuestas creadas con versiones antiguas del programa se ignoran.
  return accounts.flatMap((a) => {
    try {
      return [decodeBet(a.pubkey, a.account.data)];
    } catch {
      return [];
    }
  });
}

// ---------- PDAs ----------

export function betPda(creator: PublicKey, betId: bigint) {
  const id = new Uint8Array(8);
  new DataView(id.buffer).setBigUint64(0, betId, true);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bet"), creator.toBuffer(), id],
    PROGRAM_ID,
  )[0];
}

export function vaultPda(bet: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), bet.toBuffer()],
    PROGRAM_ID,
  )[0];
}

export const ata = (mint: PublicKey, owner: PublicKey) =>
  getAssociatedTokenAddressSync(mint, owner);

// ---------- Instrucciones ----------

const m = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({
  pubkey,
  isSigner,
  isWritable,
});

const ix = (keys: ReturnType<typeof m>[], data: Buffer) =>
  new TransactionInstruction({ programId: PROGRAM_ID, keys, data });

export interface CreateBetParams {
  creator: PublicKey;
  mint: PublicKey;
  betId: bigint;
  description: string;
  stake: bigint;
  opponent: PublicKey | null;
  arbiter: PublicKey | null;
  acceptDeadline: number;
  resolveDeadline: number;
  condition: PriceCondition | null;
}

export function createBetIx(p: CreateBetParams) {
  const bet = betPda(p.creator, p.betId);
  const data = new Writer()
    .raw(IX.createBet)
    .u64(p.betId)
    .string(p.description)
    .u64(p.stake)
    .optPubkey(p.opponent)
    .optPubkey(p.arbiter)
    .i64(BigInt(p.acceptDeadline))
    .i64(BigInt(p.resolveDeadline))
    .optCondition(p.condition)
    .done();
  return {
    bet,
    ix: ix(
      [
        m(p.creator, true, true),
        m(p.mint, false, false),
        m(ata(p.mint, p.creator), false, true),
        m(bet, false, true),
        m(vaultPda(bet), false, true),
        m(TOKEN_PROGRAM_ID, false, false),
        m(SystemProgram.programId, false, false),
      ],
      data,
    ),
  };
}

export function acceptBetIx(bet: Bet, acceptor: PublicKey) {
  return ix(
    [
      m(acceptor, true, false),
      m(bet.address, false, true),
      m(bet.mint, false, false),
      m(ata(bet.mint, acceptor), false, true),
      m(vaultPda(bet.address), false, true),
      m(TOKEN_PROGRAM_ID, false, false),
    ],
    new Writer().raw(IX.acceptBet).done(),
  );
}

export function cancelBetIx(bet: Bet) {
  return ix(
    [
      m(bet.creator, true, true),
      m(bet.address, false, true),
      m(bet.mint, false, false),
      m(ata(bet.mint, bet.creator), false, true),
      m(vaultPda(bet.address), false, true),
      m(TOKEN_PROGRAM_ID, false, false),
    ],
    new Writer().raw(IX.cancelBet).done(),
  );
}

export function submitResultIx(bet: Bet, voter: PublicKey, outcome: Outcome) {
  return ix(
    [m(voter, true, false), m(bet.address, false, true)],
    new Writer().raw(IX.submitResult).u8(outcome).done(),
  );
}

export function arbiterResolveIx(bet: Bet, arbiter: PublicKey, outcome: Outcome) {
  return ix(
    [m(arbiter, true, false), m(bet.address, false, true)],
    new Writer().raw(IX.arbiterResolve).u8(outcome).done(),
  );
}

/** Resuelve una apuesta de precio con una cuenta de precio de Pyth ya publicada. */
export function resolveWithPriceIx(bet: Bet, priceUpdate: PublicKey) {
  return ix(
    [m(bet.address, false, true), m(priceUpdate, false, false)],
    new Writer().raw(IX.resolveWithPrice).done(),
  );
}

/** `settle` o `refund_expired`. Crea antes las cuentas de token si faltan. */
export function settleIxs(bet: Bet, payer: PublicKey, refund: boolean) {
  const creatorAta = ata(bet.mint, bet.creator);
  const acceptorAta = ata(bet.mint, bet.acceptor);
  return [
    createAssociatedTokenAccountIdempotentInstruction(payer, creatorAta, bet.creator, bet.mint),
    createAssociatedTokenAccountIdempotentInstruction(payer, acceptorAta, bet.acceptor, bet.mint),
    ix(
      [
        m(bet.creator, false, true),
        m(bet.address, false, true),
        m(bet.mint, false, false),
        m(creatorAta, false, true),
        m(acceptorAta, false, true),
        m(vaultPda(bet.address), false, true),
        m(TOKEN_PROGRAM_ID, false, false),
      ],
      new Writer().raw(refund ? IX.refundExpired : IX.settle).done(),
    ),
  ];
}
