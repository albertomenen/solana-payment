import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { BaseWalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { LAMPORTS_PER_SOL, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getMint } from "@solana/spl-token";
import type React from "react";
import { DEFAULT_MINT, PROGRAM_ID } from "./config";
import { LANG, LOCALE, setLang, tr } from "./i18n";
import { FEEDS, OnchainPrice, PRICE_WINDOW, THRESHOLD_EXPO, feedSymbol, fromHex, pushFeedAddress, readPushPrice, resolveWithPushIx, scaled, toHex } from "./pyth";
import {
  Bet,
  BetStatus,
  Outcome,
  PROGRAM_ERRORS,
  PROGRAM_ERRORS_EN,
  acceptBetIx,
  arbiterResolveIx,
  ata,
  cancelBetIx,
  createBetIx,
  fetchAllBets,
  fetchBet,
  settleIxs,
  submitResultIx,
} from "./wager";

// ================= utilidades =================

const short = (k: PublicKey) => `${k.toBase58().slice(0, 4)}…${k.toBase58().slice(-4)}`;
const now = () => Math.floor(Date.now() / 1000);
const fmtDate = (t: number) =>
  new Date(t * 1000).toLocaleString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function fmtAmount(v: bigint, decimals: number) {
  const s = v.toString().padStart(decimals + 1, "0");
  const int = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "").slice(0, 2);
  return frac ? `${int}${LANG === "en" ? "." : ","}${frac}` : int;
}

function parseAmount(s: string, decimals: number): bigint | null {
  const m = s.trim().replace(",", ".").match(/^(\d+)(?:\.(\d*))?$/);
  if (!m) return null;
  const frac = (m[2] ?? "").slice(0, decimals).padEnd(decimals, "0");
  return BigInt(m[1] + frac);
}

function parseKey(s: string): PublicKey | null | "invalid" {
  if (!s.trim()) return null;
  try {
    return new PublicKey(s.trim());
  } catch {
    return "invalid";
  }
}

function explainError(e: unknown): string {
  const text = String((e as { logs?: string[] })?.logs?.join("\n") ?? "") + String((e as Error)?.message ?? e);
  const hex = text.match(/custom program error: 0x([0-9a-f]+)/i);
  if (hex) {
    const code = parseInt(hex[1], 16);
    const errs = LANG === "en" ? PROGRAM_ERRORS_EN : PROGRAM_ERRORS;
    if (code >= 6000 && errs[code - 6000]) return errs[code - 6000];
    if (code === 1) return tr("Saldo de USDC insuficiente", "Not enough USDC");
    return tr(`Error del programa (código ${code})`, `Program error (code ${code})`);
  }
  if (/User rejected/i.test(text)) return tr("Has cancelado la operación", "You cancelled the request");
  if (/insufficient (funds|lamports)|no record of a prior credit/i.test(text))
    return tr("Necesitas SOL de prueba para la comisión", "You need some test SOL for the fee");
  return (e as Error)?.message ?? String(e);
}

/** Color estable por dirección, para los avatares. */
function avatarStyle(seed: string) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) % 360;
  return { background: `linear-gradient(135deg, hsl(${h} 70% 62%), hsl(${(h + 50) % 360} 70% 48%))` };
}

function Avatar({ seed, label }: { seed: string; label: string }) {
  return <div className="avatar" style={avatarStyle(seed)}>{label}</div>;
}

const initial = (s: string) => (s.trim()[0] ?? "?").toUpperCase();

const ICONS = {
  back: "M15 18l-6-6 6-6",
  plus: "M12 5v14M5 12h14",
  drop: "M12 3s6 6.5 6 11a6 6 0 01-12 0c0-4.5 6-11 6-11z",
  bolt: "M13 2L4 14h7l-1 8 9-12h-7l1-8z",
};
function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => {
      setHash(window.location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

type Msg = { ok: boolean; text: string; sig?: string } | null;

// ---------- animaciones ----------

const SUCCESS_EVENT = "wager:success";
const celebrate = (text: string) => window.dispatchEvent(new CustomEvent(SUCCESS_EVENT, { detail: text }));

/** Pantalla de éxito con un check que se dibuja, como al enviar en una wallet. */
function SuccessOverlay() {
  const [text, setText] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const on = (e: Event) => {
      setText((e as CustomEvent<string>).detail);
      setN((x) => x + 1);
    };
    window.addEventListener(SUCCESS_EVENT, on);
    return () => window.removeEventListener(SUCCESS_EVENT, on);
  }, []);
  useEffect(() => {
    if (!text) return;
    navigator.vibrate?.([12, 60, 18]);
    const t = setTimeout(() => setText(null), 1700);
    return () => clearTimeout(t);
  }, [text, n]);
  if (!text) return null;
  return (
    <div className="success-overlay" key={n} onClick={() => setText(null)}>
      <div className="success-card">
        <svg className="check" viewBox="0 0 52 52">
          <circle cx="26" cy="26" r="24" />
          <path d="M15 27l7 7 15-16" />
        </svg>
        <div className="success-text">{text}</div>
      </div>
    </div>
  );
}

/** Vibración corta al tocar botones (Android) y marca del último botón pulsado. */
function useTapFeedback() {
  useEffect(() => {
    const on = (e: PointerEvent) => {
      const el = (e.target as HTMLElement).closest("button, .action, .row-item, a.btn");
      if (!el) return;
      navigator.vibrate?.(8);
      if (el.classList.contains("btn")) {
        document.querySelectorAll(".btn.last").forEach((b) => b.classList.remove("last"));
        el.classList.add("last");
      }
    };
    document.addEventListener("pointerdown", on);
    return () => document.removeEventListener("pointerdown", on);
  }, []);
}

/** Reproduce una animación de "rebote" cada vez que cambia `value`. */
function useBump<T extends HTMLElement>(value: unknown) {
  const ref = useRef<T>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const el = ref.current;
    if (!el) return;
    el.classList.remove("bump");
    void el.offsetWidth; // reinicia la animación
    el.classList.add("bump");
  }, [value]);
  return ref;
}

function Skeleton({ rows = 2 }: { rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="row-item skeleton">
          <div className="avatar shimmer" />
          <div className="main">
            <div className="line shimmer" style={{ width: "70%" }} />
            <div className="line shimmer" style={{ width: "35%", marginTop: 8 }} />
          </div>
        </div>
      ))}
    </>
  );
}

/** Firma con la wallet, envía y espera confirmación. */
function useSend() {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  /** Ejecuta `fn` mostrando el estado (cargando, éxito o error). */
  const run = useCallback(async (fn: () => Promise<string | undefined>, okText: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const sig = await fn();
      setMsg({ ok: true, text: okText, sig });
      celebrate(okText);
      return true;
    } catch (e) {
      console.error(e);
      setMsg({ ok: false, text: explainError(e) });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const send = useCallback(
    async (ixs: TransactionInstruction[], okText: string) => {
      if (!publicKey) return false;
      return run(async () => {
        const latest = await connection.getLatestBlockhash();
        const tx = new Transaction({ feePayer: publicKey, ...latest }).add(...ixs);
        const sig = await sendTransaction(tx, connection);
        const res = await connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");
        if (res.value.err) {
          const t = await connection.getTransaction(sig, { maxSupportedTransactionVersion: 0 });
          throw { logs: t?.meta?.logMessages ?? [], message: JSON.stringify(res.value.err) };
        }
        return sig;
      }, okText);
    },
    [connection, publicKey, sendTransaction, run],
  );
  return { send, run, busy, msg };
}

function Toast({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p className={`toast ${msg.ok ? "ok" : "err"}`}>
      {msg.text}
      {msg.sig && (
        <>
          {" · "}
          <a target="_blank" rel="noreferrer" href={`https://explorer.solana.com/tx/${msg.sig}?cluster=devnet`}>
            {tr("Ver en el explorador", "View in explorer")}
          </a>
        </>
      )}
    </p>
  );
}

/** Saldo de SOL y del token (por defecto USDC de devnet) de la wallet conectada. */
function useBalances(mintStr: string, refresh: unknown) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [sol, setSol] = useState<number | null>(null);
  const [token, setToken] = useState<bigint | null>(null);
  const [decimals, setDecimals] = useState<number | null>(null);

  useEffect(() => {
    setSol(null);
    setToken(null);
    let mint: PublicKey;
    try {
      mint = new PublicKey(mintStr);
    } catch {
      setDecimals(null);
      return;
    }
    getMint(connection, mint).then((m) => setDecimals(m.decimals)).catch(() => setDecimals(null));
    if (!publicKey) return;
    connection.getBalance(publicKey).then((l) => setSol(l / LAMPORTS_PER_SOL)).catch(() => {});
    connection
      .getTokenAccountBalance(ata(mint, publicKey))
      .then((b) => setToken(BigInt(b.value.amount)))
      .catch(() => setToken(0n));
  }, [connection, publicKey, mintStr, refresh]);

  return { sol, token, decimals };
}

/** Último precio de Pyth publicado on-chain para un feed (se refresca cada 15 s). */
function useLivePrice(feedHex: string | null) {
  const { connection } = useConnection();
  const [price, setPrice] = useState<OnchainPrice | null>(null);
  useEffect(() => {
    setPrice(null);
    if (!feedHex) return;
    let alive = true;
    const load = () => readPushPrice(connection, feedHex).then((p) => alive && setPrice(p)).catch(() => {});
    load();
    const id = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [connection, feedHex]);
  return price;
}

const fmtUsd = (v: number) => {
  const n = v.toLocaleString(LOCALE, { maximumFractionDigits: v >= 1000 ? 0 : 2, minimumFractionDigits: v >= 1000 ? 0 : 2 });
  return LANG === "en" ? `$${n}` : `${n} $`;
};

// ================= app =================

const CONFIRM = tr("Confirma en tu wallet", "Confirm in your wallet");
const LOW_BALANCE = tr("Saldo insuficiente", "Insufficient balance");
const YOU = tr("Tú", "You");
const winsLabel = (name: string) => (LANG === "en" ? `${name} win${name === "You" ? "" : "s"}` : `Gana ${name}`);

const WALLET_LABELS = {
  "change-wallet": tr("Cambiar wallet", "Change wallet"),
  connecting: tr("Conectando…", "Connecting…"),
  "copy-address": tr("Copiar dirección", "Copy address"),
  copied: tr("Copiada", "Copied"),
  disconnect: tr("Desconectar", "Disconnect"),
  "has-wallet": tr("Conectar", "Connect"),
  "no-wallet": tr("Conectar", "Connect"),
};

export function App() {
  const hash = useHashRoute();
  const { wallets } = useWallet();
  const route = hash.startsWith("#/bet/") ? "bet" : hash === "#/new" ? "new" : hash.startsWith("#/battle") ? "battle" : "home";
  const here = window.location.href;
  useTapFeedback();

  // Hacia dentro desliza desde la derecha; al volver al inicio, desde la izquierda.
  // La dirección se fija una vez por navegación para no reiniciar la animación.
  const nav = useRef({ hash, dir: "forward" });
  if (nav.current.hash !== hash) nav.current = { hash, dir: route === "home" ? "back" : "forward" };
  const dir = nav.current.dir;

  return (
    <div className="shell">
      <div className="topbar">
        <div className="left">
          {route !== "home" && (
            <button className="icon-btn" aria-label={tr("Volver", "Back")} onClick={() => (window.location.hash = "#/")}>
              <Icon d={ICONS.back} />
            </button>
          )}
          <span className="title">{route === "new" ? tr("Nueva apuesta", "New bet") : route === "bet" ? tr("Apuesta", "Bet") : route === "battle" ? tr("Batallas", "Battles") : tr("Apuestas", "Bets")}</span>
          {route === "home" && <span className="net-pill">Devnet</span>}
          {route === "home" && (
            <button className="lang-pill" onClick={() => setLang(LANG === "en" ? "es" : "en")} aria-label={tr("Cambiar idioma", "Change language")}>
              {LANG === "en" ? "ES" : "EN"}
            </button>
          )}
        </div>
        <BaseWalletMultiButton labels={WALLET_LABELS} />
      </div>

      {wallets.length === 0 && (
        <div className="notice accent">
          <span className="dot" />
          <div>
            {tr("No se detecta ninguna wallet. En el móvil, abre esta web dentro de Phantom.", "No wallet detected. On your phone, open this site inside Phantom.")}{" "}
            <a href={`https://phantom.app/ul/browse/${encodeURIComponent(here)}?ref=${encodeURIComponent(window.location.origin)}`}>
              {tr("Abrir en Phantom", "Open in Phantom")}
            </a>
          </div>
        </div>
      )}

      <div className={`page ${dir}`} key={hash}>
        {route === "bet" ? <BetView address={hash.slice(6)} /> : route === "new" ? <CreateBet /> : route === "battle" ? <ToBattle /> : <Home />}
      </div>
      <SuccessOverlay />

      <p className="muted center" style={{ fontSize: "0.75rem", marginTop: 28 }}>
        {tr("Red de pruebas: el dinero no es real", "Test network: the money isn't real")} ·{" "}
        <a className="muted" target="_blank" rel="noreferrer"
          href={`https://explorer.solana.com/address/${PROGRAM_ID.toBase58()}?cluster=devnet`}>
          {tr("programa", "program")} {short(PROGRAM_ID)}
        </a>
      </p>
    </div>
  );
}

/** Las batallas viven en su propia página (battle.html): los enlaces antiguos a #/battle redirigen allí. */
function ToBattle() {
  useEffect(() => window.location.replace(`battle.html${window.location.search}`), []);
  return null;
}

// ================= inicio =================

function Home() {
  const { publicKey } = useWallet();
  const { sol, token, decimals } = useBalances(DEFAULT_MINT, null);

  return (
    <>
      <div className="hero">
        {publicKey ? (
          <>
            <div className="label">{tr("Saldo para apostar", "Balance to bet")}</div>
            <div className="big">
              {token === null || decimals === null ? "—" : fmtAmount(token, decimals)}
              <small>USDC</small>
            </div>
            <div className="sub">{sol === null ? " " : `${sol.toLocaleString(LOCALE, { maximumFractionDigits: 3 })} ${tr("SOL para comisiones", "SOL for fees")}`}</div>
          </>
        ) : (
          <>
            <div className="big" style={{ fontSize: "1.9rem" }}>{tr("Apuesta con tus amigos", "Bet with your friends")}</div>
            <div className="sub">{tr("El dinero queda bloqueado en un contrato y se paga solo al ganador.", "The money is locked in a contract and paid to the winner automatically.")}</div>
          </>
        )}
      </div>

      <div className="actions">
        <button className="action" onClick={() => (window.location.hash = "#/new")}>
          <span className="ic"><Icon d={ICONS.plus} /></span>{tr("Nueva apuesta", "New bet")}
        </button>
        <a className="action" target="_blank" rel="noreferrer" href="https://faucet.circle.com">
          <span className="ic"><Icon d={ICONS.drop} /></span>{tr("USDC de prueba", "Test USDC")}
        </a>
        <a className="action" target="_blank" rel="noreferrer" href="https://faucet.solana.com">
          <span className="ic"><Icon d={ICONS.bolt} /></span>{tr("SOL de prueba", "Test SOL")}
        </a>
      </div>

      <a className="promo" href="battle.html">
        <span style={{ fontSize: "2rem" }}>⚔️</span>
        <div style={{ flex: 1 }}>
          <strong>{tr("Batallas de memecoins", "Memecoin battles")}</strong>
          <span className="muted" style={{ fontSize: "0.85rem" }}>{tr("Pon a pelear tus memecoins. Prototipo, sin dinero.", "Make your memecoins fight. Prototype, no money.")}</span>
        </div>
        <Icon d={ICONS.back.replace("M15 18l-6-6 6-6", "M9 18l6-6-6-6")} />
      </a>

      {publicKey && sol === 0 && (
        <div className="notice">
          <span className="dot" />
          <div>{tr("Necesitas un poco de SOL de devnet para pagar las comisiones. Pídelo en", "You need a little devnet SOL to pay fees. Get some at")} <a target="_blank" rel="noreferrer" href="https://faucet.solana.com">faucet.solana.com</a>.</div>
        </div>
      )}

      <BetList />
    </>
  );
}

function statusInfo(b: Bet): { text: string; cls: string } {
  const t = now();
  if (b.status === BetStatus.Open)
    return b.acceptDeadline > t ? { text: tr("Esperando rival", "Waiting for opponent"), cls: "warn" } : { text: tr("Caducada", "Expired"), cls: "" };
  if (b.status === BetStatus.Matched) {
    if (b.resolveDeadline <= t || (b.condition && b.condition.resolveAt + PRICE_WINDOW < t))
      return { text: tr("Plazo vencido", "Deadline passed"), cls: "warn" };
    if (b.condition && b.condition.resolveAt <= t) return { text: tr("Lista para resolver", "Ready to resolve"), cls: "warn" };
    return { text: tr("En juego", "Live"), cls: "live" };
  }
  return { text: tr("Lista para cobrar", "Ready to collect"), cls: "done" };
}

function BetRow({ b, decimals, i }: { b: Bet; decimals: number; i: number }) {
  return (
    <a className="row-item enter" style={{ "--i": i } as React.CSSProperties} href={`#/bet/${b.address.toBase58()}`}>
      <Avatar seed={b.address.toBase58()} label={initial(b.description)} />
      <div className="main">
        <div className="t">{b.description}</div>
        <div className="s">{statusInfo(b).text}</div>
      </div>
      <div className="amt">
        {fmtAmount(b.stake * 2n, decimals)} USDC
        <div className="s">{tr("bote", "pot")}</div>
      </div>
    </a>
  );
}

function BetList() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [bets, setBets] = useState<Bet[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchAllBets(connection)
      .then((b) => setBets(b.sort((x, y) => y.acceptDeadline - x.acceptDeadline)))
      .catch((e) => setError(String(e?.message ?? e)));
  }, [connection]);

  if (error) return <div className="notice"><span className="dot" /><div>{tr("No se pudo conectar con devnet", "Couldn't connect to devnet")}: {error}</div></div>;

  const me = publicKey?.toBase58();
  const mine = (bets ?? []).filter((b) => b.creator.toBase58() === me || b.acceptor.toBase58() === me);
  const open = (bets ?? []).filter(
    (b) =>
      b.status === BetStatus.Open &&
      b.creator.toBase58() !== me &&
      (!b.opponent || b.opponent.toBase58() === me) &&
      b.acceptDeadline > now(),
  );
  // Todas las apuestas de la web usan USDC de devnet (6 decimales).
  const row = (b: Bet, i: number) => <BetRow key={b.address.toBase58()} b={b} decimals={6} i={i} />;

  return (
    <>
      {publicKey && (
        <>
          <div className="section-title">{tr("Mis apuestas", "My bets")} <span>{bets ? mine.length : ""}</span></div>
          <div className="list">
            {bets === null ? <Skeleton />
              : mine.length ? mine.map(row)
              : <div className="empty">{tr("Aún no tienes apuestas. ¡Crea la primera!", "No bets yet. Create your first one!")}</div>}
          </div>
        </>
      )}
      <div className="section-title">{tr("Abiertas para ti", "Open for you")} <span>{bets ? open.length : ""}</span></div>
      <div className="list">
        {bets === null ? <Skeleton />
          : open.length ? open.map(row)
          : <div className="empty">{tr("No hay apuestas abiertas ahora mismo.", "No open bets right now.")}</div>}
      </div>
    </>
  );
}

// ================= crear =================

const T_10M = { label: "10 min", s: 600 };
const T_1H = { label: tr("1 hora", "1 hour"), s: 3600 };
const T_1D = { label: tr("1 día", "1 day"), s: 86400 };
const T_1W = { label: tr("1 semana", "1 week"), s: 604800 };
const T_1MO = { label: tr("1 mes", "1 month"), s: 2592000 };
const ACCEPT_OPTS = [T_10M, T_1H, T_1D, T_1W];
const RESOLVE_OPTS = [T_1H, T_1D, T_1W, T_1MO, { label: tr("6 meses", "6 months"), s: 15552000 }];
const QUICK_AMOUNTS = ["1", "5", "10", "25"];
const PRICE_AT_OPTS = [T_10M, T_1H, T_1D, T_1W, T_1MO];
const DAY = 86400;

function CreateBet() {
  const { publicKey } = useWallet();
  const { send, busy, msg } = useSend();
  const [amount, setAmount] = useState("5");
  const [description, setDescription] = useState("");
  const [mode, setMode] = useState<"anyone" | "friend">("anyone");
  const [opponent, setOpponent] = useState("");
  const [arbiter, setArbiter] = useState("");
  const [acceptS, setAcceptS] = useState(86400);
  const [resolveS, setResolveS] = useState(2592000);
  const [mintStr, setMintStr] = useState(DEFAULT_MINT);
  const { token, decimals } = useBalances(mintStr, msg);
  // Apuesta de precio (oráculo de Pyth).
  const [kind, setKind] = useState<"vote" | "price">("vote");
  const [feed, setFeed] = useState<(typeof FEEDS)[number]>(FEEDS[0]);
  const [above, setAbove] = useState(true);
  const [thresholdStr, setThresholdStr] = useState("");
  const [priceAtS, setPriceAtS] = useState(86400);
  const livePrice = useLivePrice(kind === "price" ? feed.id : null);
  const isPrice = kind === "price";
  const threshold = Number(thresholdStr.replace(",", "."));

  // Al cambiar de activo, proponer una vez el precio actual como umbral
  // (sin volver a rellenarlo si el usuario borra el campo para escribir).
  const prefilledFor = useRef<string | null>(null);
  useEffect(() => {
    if (livePrice !== null && livePrice.address.equals(pushFeedAddress(feed.id)) && prefilledFor.current !== feed.id) {
      prefilledFor.current = feed.id;
      setThresholdStr(String(Math.round(livePrice.price)));
    }
  }, [livePrice, feed]);
  // En apuestas de precio, aceptar siempre antes de que se mire el precio.
  useEffect(() => {
    if (isPrice && acceptS > priceAtS) setAcceptS([...ACCEPT_OPTS].reverse().find((o) => o.s <= priceAtS)!.s);
  }, [isPrice, acceptS, priceAtS]);

  const dec = decimals ?? 6;
  const stake = parseAmount(amount || "0", dec);
  const fmt = (v: bigint) => fmtAmount(v, dec);

  const opp = mode === "friend" ? parseKey(opponent) : null;
  const arb = parseKey(arbiter);

  // Mantener "resolver" siempre después de "aceptar".
  useEffect(() => {
    if (resolveS <= acceptS) setResolveS(RESOLVE_OPTS.find((o) => o.s > acceptS)!.s);
  }, [acceptS, resolveS]);

  let blocker = "";
  if (!publicKey) blocker = tr("Conecta tu wallet", "Connect your wallet");
  else if (!stake || stake <= 0n) blocker = tr("Introduce un importe", "Enter an amount");
  else if (decimals === null) blocker = tr("Token no válido", "Invalid token");
  else if (token !== null && stake > token) blocker = LOW_BALANCE;
  else if (isPrice && !(threshold > 0)) blocker = tr("Indica el precio", "Enter the price");
  else if (!isPrice && !description.trim()) blocker = tr("Escribe qué apostáis", "Describe the bet");
  else if (mode === "friend" && (opp === null || opp === "invalid")) blocker = tr("Dirección del amigo no válida", "Invalid friend address");
  else if (!isPrice && arb === "invalid") blocker = tr("Dirección del árbitro no válida", "Invalid arbiter address");

  const priceSentence = (t: number) =>
    LANG === "en"
      ? `${feed.symbol} ${above ? "above" : "below"} ${fmtUsd(threshold || 0)} on ${fmtDate(t + priceAtS)}`
      : `${feed.symbol} ${above ? "por encima de" : "por debajo de"} ${fmtUsd(threshold || 0)} el ${fmtDate(t + priceAtS)}`;

  const amountRef = useBump<HTMLDivElement>(amount);
  const winRef = useBump<HTMLElement>(amount);

  async function paste(set: (v: string) => void) {
    try {
      set((await navigator.clipboard.readText()).trim());
    } catch {
      /* sin permiso */
    }
  }

  async function submit() {
    if (blocker || !publicKey || !stake) return;
    const betId = crypto.getRandomValues(new BigUint64Array(1))[0];
    const t = now();
    const { bet, ix } = createBetIx({
      creator: publicKey,
      mint: new PublicKey(mintStr),
      betId,
      description: isPrice ? priceSentence(t) : description.trim(),
      stake,
      opponent: opp instanceof PublicKey ? opp : null,
      arbiter: !isPrice && arb instanceof PublicKey ? arb : null,
      acceptDeadline: t + acceptS,
      resolveDeadline: isPrice ? t + priceAtS + DAY : t + resolveS,
      condition: isPrice
        ? {
            feedId: fromHex(feed.id),
            threshold: BigInt(Math.round(threshold * 10 ** -THRESHOLD_EXPO)),
            expo: THRESHOLD_EXPO,
            above,
            resolveAt: t + priceAtS,
          }
        : null,
    });
    if (await send([ix], tr("¡Apuesta creada!", "Bet created!"))) window.location.hash = `#/bet/${bet.toBase58()}`;
  }

  return (
    <>
      <div className="amount-box">
        <div className="amount-input" ref={amountRef}>
          <input
            inputMode="decimal"
            aria-label={tr("Importe", "Amount")}
            value={amount}
            style={{ width: `${Math.max(1, amount.length)}ch` }}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ""))}
          />
          <span className="unit">USDC</span>
        </div>
        <div className="balance-line">
          {publicKey && token !== null ? <>{tr("Disponible", "Available")}: {fmt(token)} USDC</> : tr("Lo que pone cada uno", "What each of you puts in")}
          {publicKey && token !== null && token > 0n && (
            <button className="max-btn" onClick={() => setAmount(fmtAmount(token, dec).replace(",", "."))}>{tr("MÁX", "MAX")}</button>
          )}
        </div>
        <div className="chips">
          {QUICK_AMOUNTS.map((a) => (
            <button key={a} className={`chip ${amount === a ? "on" : ""}`} onClick={() => setAmount(a)}>{a}</button>
          ))}
        </div>
      </div>

      {stake !== null && stake > 0n && (
        <div className="summary">
          <div className="line"><span>{tr("Tú pones", "You put in")}</span><strong>{fmt(stake)} USDC</strong></div>
          <div className="line"><span>{tr("Tu rival pone", "Your opponent puts in")}</span><strong>{fmt(stake)} USDC</strong></div>
          <div className="line"><span>{tr("Si ganas te llevas", "If you win you get")}</span><strong className="win" ref={winRef}>{fmt(stake * 2n)} USDC</strong></div>
        </div>
      )}

      <div className="field">
        <label>{tr("¿Cómo se decide?", "How is it decided?")}</label>
        <div className="segmented" data-pos={isPrice ? 1 : 0}>
          <button className={!isPrice ? "on" : ""} onClick={() => setKind("vote")}>{tr("Lo votáis vosotros", "You both vote")}</button>
          <button className={isPrice ? "on" : ""} onClick={() => setKind("price")}>{tr("Precio cripto · Pyth", "Crypto price · Pyth")}</button>
        </div>
      </div>

      {!isPrice ? (
        <div className="field reveal" key="vote">
          <label>{tr("¿Qué apostáis?", "What are you betting on?")}</label>
          <input className="input" value={description} maxLength={200}
            placeholder={tr("El Real Madrid gana la Champions", "Real Madrid wins the Champions League")} onChange={(e) => setDescription(e.target.value)} />
          <p className="hint">{tr("Tú apuestas a que ocurre; tu rival, a que no.", "You bet it happens; your opponent bets it doesn't.")}</p>
        </div>
      ) : (
        <div className="reveal" key="price">
          <div className="field">
            <label>{tr("Activo", "Asset")}</label>
            <div className="chips left">
              {FEEDS.map((f) => (
                <button key={f.id} className={`chip ${feed.id === f.id ? "on" : ""}`} onClick={() => setFeed(f)}>{f.symbol}</button>
              ))}
            </div>
            <p className="hint">{livePrice === null ? tr("Consultando precio en Pyth…", "Fetching price from Pyth…") : `${tr("Ahora", "Now")}: ${fmtUsd(livePrice.price)} (Pyth)`}</p>
          </div>
          <div className="field">
            <label>{tr(`Tú apuestas a que ${feed.symbol} estará…`, `You bet ${feed.symbol} will be…`)}</label>
            <div className="segmented" data-pos={above ? 0 : 1}>
              <button className={above ? "on" : ""} onClick={() => setAbove(true)}>{tr("Por encima de", "Above")}</button>
              <button className={!above ? "on" : ""} onClick={() => setAbove(false)}>{tr("Por debajo de", "Below")}</button>
            </div>
            <div className="input-wrap" style={{ marginTop: 8 }}>
              <input className="input" inputMode="decimal" value={thresholdStr}
                onChange={(e) => setThresholdStr(e.target.value.replace(/[^\d.,]/g, ""))} />
              <span className="paste" style={{ pointerEvents: "none" }}>USD</span>
            </div>
          </div>
          <div className="field">
            <label>{tr("Se mira el precio dentro de", "Price is checked in")}</label>
            <div className="chips left">
              {PRICE_AT_OPTS.map((o) => (
                <button key={o.s} className={`chip ${priceAtS === o.s ? "on" : ""}`} onClick={() => setPriceAtS(o.s)}>{o.label}</button>
              ))}
            </div>
          </div>
          <div className="notice accent">
            <span className="dot" />
            <div>
              {tr("Ganas tú si", "You win if")} <strong>{priceSentence(now())}</strong>. {tr("Si no, gana tu rival.", "Otherwise, your opponent wins.")}{" "}
              {tr("Lo decide el primer precio oficial de Pyth publicado a partir de esa hora: nadie tiene que votar.", "It's decided by the first official Pyth price published from that time on: no one has to vote.")}
            </div>
          </div>
        </div>
      )}

      <div className="field">
        <label>{tr("¿Contra quién?", "Against whom?")}</label>
        <div className="segmented" data-pos={mode === "friend" ? 1 : 0}>
          <button className={mode === "anyone" ? "on" : ""} onClick={() => setMode("anyone")}>{tr("Quien tenga el enlace", "Anyone with the link")}</button>
          <button className={mode === "friend" ? "on" : ""} onClick={() => setMode("friend")}>{tr("Un amigo concreto", "A specific friend")}</button>
        </div>
        {mode === "friend" && (
          <div className="input-wrap reveal" style={{ marginTop: 8 }}>
            <input className="input" value={opponent} placeholder={tr("Dirección de Solana de tu amigo", "Your friend's Solana address")}
              onChange={(e) => setOpponent(e.target.value)} />
            <button className="paste" onClick={() => paste(setOpponent)}>{tr("Pegar", "Paste")}</button>
          </div>
        )}
      </div>

      <div className="field">
        <label>{tr("Tiempo para aceptar", "Time to accept")}</label>
        <div className="chips left">
          {ACCEPT_OPTS.filter((o) => !isPrice || o.s <= priceAtS).map((o) => (
            <button key={o.s} className={`chip ${acceptS === o.s ? "on" : ""}`} onClick={() => setAcceptS(o.s)}>{o.label}</button>
          ))}
        </div>
      </div>

      {!isPrice && <div className="field">
        <label>{tr("Se decide antes de", "Decided within")}</label>
        <div className="chips left">
          {RESOLVE_OPTS.filter((o) => o.s > acceptS).map((o) => (
            <button key={o.s} className={`chip ${resolveS === o.s ? "on" : ""}`} onClick={() => setResolveS(o.s)}>{o.label}</button>
          ))}
        </div>
        <p className="hint">{tr("Si para entonces no hay resultado, cada uno recupera su dinero.", "If there's no result by then, everyone gets their money back.")}</p>
      </div>}

      <details className="adv">
        <summary>{tr("Opciones avanzadas", "Advanced options")}</summary>
        {!isPrice && <div className="field">
          <label>{tr("Árbitro (opcional)", "Arbiter (optional)")}</label>
          <div className="input-wrap">
            <input className="input" value={arbiter} placeholder={tr("Decide si no os ponéis de acuerdo", "Decides if you can't agree")}
              onChange={(e) => setArbiter(e.target.value)} />
            <button className="paste" onClick={() => paste(setArbiter)}>{tr("Pegar", "Paste")}</button>
          </div>
        </div>}
        <div className="field">
          <label>Token</label>
          <input className="input" value={mintStr} onChange={(e) => setMintStr(e.target.value.trim())} />
        </div>
      </details>

      <div className="cta-bar">
        <div className="inner">
          <button data-busy={busy || undefined} className="btn" disabled={!!blocker || busy} onClick={submit}>
            {busy ? CONFIRM : blocker || tr(`Apostar ${fmt(stake!)} USDC`, `Bet ${fmt(stake!)} USDC`)}
          </button>
          {blocker === LOW_BALANCE && (
            <p className="toast"><a target="_blank" rel="noreferrer" href="https://faucet.circle.com">{tr("Conseguir USDC de prueba", "Get test USDC")}</a></p>
          )}
          <Toast msg={msg} />
        </div>
      </div>
    </>
  );
}

// ================= detalle =================

function BetView({ address }: { address: string }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { send, run, busy, msg } = useSend();
  const [bet, setBet] = useState<Bet | null | undefined>(undefined);
  const [loadError, setLoadError] = useState("");
  const [decimals, setDecimals] = useState(6);
  const [choice, setChoice] = useState<Outcome | null>(null);
  const [copied, setCopied] = useState(false);
  const [settled, setSettled] = useState(false);

  const key = useMemo(() => {
    try {
      return new PublicKey(address);
    } catch {
      return null;
    }
  }, [address]);

  const reload = useCallback(async () => {
    if (!key) return setBet(null);
    let b: Bet | null;
    try {
      b = await fetchBet(connection, key);
      setLoadError("");
    } catch (e) {
      return setLoadError(String((e as Error)?.message ?? e));
    }
    setBet(b);
    if (b) getMint(connection, b.mint).then((m) => setDecimals(m.decimals)).catch(() => {});
  }, [connection, key]);

  useEffect(() => {
    reload();
  }, [reload]);

  const { token } = useBalances(bet?.mint.toBase58() ?? DEFAULT_MINT, msg);
  const livePrice = useLivePrice(bet?.condition ? toHex(bet.condition.feedId) : null);

  if (loadError) return <div className="notice"><span className="dot" /><div>{tr("No se pudo conectar con devnet", "Couldn't connect to devnet")}: {loadError}</div></div>;
  if (bet === undefined)
    return (
      <div className="bet-head">
        <div className="line shimmer" style={{ width: 110, height: 22, margin: "0 auto", borderRadius: 99 }} />
        <div className="line shimmer" style={{ width: "80%", height: 26, margin: "16px auto 0" }} />
        <div className="line shimmer" style={{ width: 140, height: 48, margin: "16px auto 0" }} />
      </div>
    );
  if (bet === null)
    return (
      <div className="bet-head">
        <p className="desc">{settled ? tr("¡Apuesta liquidada!", "Bet settled!") : tr("Esta apuesta ya no existe", "This bet no longer exists")}</p>
        <p className="muted">{settled ? tr("El dinero ya está en vuestras wallets.", "The money is already in your wallets.") : tr("Puede que ya se haya pagado: al liquidar, la apuesta se cierra.", "It may already have been paid: settling closes the bet.")}</p>
        <Toast msg={msg} />
        <div className="spacer" />
        <a className="btn ghost" href="#/">{tr("Volver al inicio", "Back to home")}</a>
      </div>
    );

  const me = publicKey?.toBase58();
  const isCreator = me === bet.creator.toBase58();
  const matched = bet.status !== BetStatus.Open;
  const isAcceptor = matched && me === bet.acceptor.toBase58();
  const isArbiter = !!bet.arbiter && me === bet.arbiter.toBase58();
  const who = (k: PublicKey) => (k.toBase58() === me ? YOU : short(k));
  const t = now();
  const fmt = (v: bigint) => fmtAmount(v, decimals);
  const status = statusInfo(bet);

  const cond = bet.condition;
  const condSym = cond ? feedSymbol(cond.feedId) : "";
  const condPrice = cond ? fmtUsd(scaled(cond.threshold, cond.expo)) : "";
  const creatorSays = cond ? `${cond.above ? ">" : "<"} ${condPrice}` : tr("sí ocurre", "it happens");
  const acceptorSays = cond ? `${cond.above ? "≤" : "≥"} ${condPrice}` : tr("no ocurre", "it doesn't");

  const outcomeLabel = (o: Outcome) =>
    o === Outcome.CreatorWins ? `${winsLabel(who(bet.creator))} (${creatorSays})`
      : o === Outcome.AcceptorWins ? `${winsLabel(matched ? who(bet.acceptor) : tr("el rival", "the opponent"))} (${acceptorSays})`
      : tr("Empate / anulada", "Draw / void");
  const voteText = (o: Outcome | null) =>
    o === null ? tr("Sin votar", "Not voted") : o === Outcome.CreatorWins ? tr("Vota: sí", "Votes: yes") : o === Outcome.AcceptorWins ? tr("Vota: no", "Votes: no") : tr("Vota: empate", "Votes: draw");

  const act = async (ixs: TransactionInstruction[], ok: string) => {
    const done = await send(ixs, ok);
    if (done) {
      setChoice(null);
      await reload();
    }
    return done;
  };

  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) await navigator.share({ title: tr(`Te apuesto ${fmt(bet.stake)} USDC: ${bet.description}`, `I bet you ${fmt(bet.stake)} USDC: ${bet.description}`), url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
      }
    } catch {
      /* cancelado */
    }
  };

  const canAccept =
    !!publicKey && bet.status === BetStatus.Open && !isCreator && !isArbiter && t < bet.acceptDeadline &&
    (!bet.opponent || bet.opponent.toBase58() === me);
  const canVote = !cond && (isCreator || isAcceptor) && bet.status === BetStatus.Matched && t <= bet.resolveDeadline;
  const canArbitrate = !cond && isArbiter && bet.status === BetStatus.Matched && t <= bet.resolveDeadline;
  const windowEnd = cond ? cond.resolveAt + PRICE_WINDOW : 0;
  const inWindow = !!cond && bet.status === BetStatus.Matched && t >= cond.resolveAt && t <= windowEnd;
  const priceReady =
    !!livePrice && !!cond && livePrice.publishTime >= cond.resolveAt && livePrice.publishTime <= windowEnd;
  const refundable = t > bet.resolveDeadline || (!!cond && t > windowEnd);
  const myVote = isCreator ? bet.creatorVote : isAcceptor ? bet.acceptorVote : null;
  const lowBalance = token !== null && token < bet.stake;
  const iWon =
    (bet.outcome === Outcome.CreatorWins && isCreator) || (bet.outcome === Outcome.AcceptorWins && isAcceptor);

  return (
    <>
      <div className="bet-head">
        <span className={`status-pill ${status.cls}`}>{status.text}</span>
        <p className="desc">{bet.description}</p>
        <div className="hero" style={{ padding: "6px 0 0" }}>
          <div className="big">{fmt(bet.stake * 2n)}<small>USDC</small></div>
          <div className="sub">{tr("bote", "pot")} · {fmt(bet.stake)} USDC {tr("cada uno", "each")}</div>
        </div>
      </div>

      <div className="versus">
        <div className={`side ${bet.outcome === Outcome.CreatorWins ? "win" : ""}`}>
          <Avatar seed={bet.creator.toBase58()} label={isCreator ? YOU : initial(bet.creator.toBase58())} />
          <strong>{who(bet.creator)}</strong>
          <span className="vote">{cond ? `${tr("Dice", "Says")} ${creatorSays}` : matched ? voteText(bet.creatorVote) : tr("Dice que sí", "Says yes")}</span>
        </div>
        <span className="vs">VS</span>
        <div className={`side ${bet.outcome === Outcome.AcceptorWins ? "win" : ""}`}>
          {matched ? (
            <>
              <Avatar seed={bet.acceptor.toBase58()} label={isAcceptor ? YOU : initial(bet.acceptor.toBase58())} />
              <strong>{who(bet.acceptor)}</strong>
              <span className="vote">{cond ? `${tr("Dice", "Says")} ${acceptorSays}` : voteText(bet.acceptorVote)}</span>
            </>
          ) : (
            <>
              <div className="avatar" style={{ background: "var(--surface-2)" }}>?</div>
              <strong>{bet.opponent ? who(bet.opponent) : tr("Cualquiera", "Anyone")}</strong>
              <span className="vote">{cond ? `${tr("Diría", "Would say")} ${acceptorSays}` : tr("Diría que no", "Would say no")}</span>
            </>
          )}
        </div>
      </div>

      <div className="summary">
        {bet.status === BetStatus.Open && <div className="line"><span>{tr("Aceptar antes de", "Accept before")}</span><strong>{fmtDate(bet.acceptDeadline)}</strong></div>}
        {cond ? (
          <>
            <div className="line"><span>{tr("Decide", "Decided by")}</span><strong>{tr("Oráculo Pyth", "Pyth oracle")} · {condSym}/USD</strong></div>
            <div className="line"><span>{tr("Se mira el precio", "Price checked at")}</span><strong>{fmtDate(cond.resolveAt)}</strong></div>
            <div className="line"><span>{tr("Último precio de Pyth", "Latest Pyth price")}</span><strong>{livePrice === null ? "…" : fmtUsd(livePrice.price)}</strong></div>
          </>
        ) : (
          <div className="line"><span>{tr("Se decide antes de", "Decided before")}</span><strong>{fmtDate(bet.resolveDeadline)}</strong></div>
        )}
        {bet.arbiter && <div className="line"><span>{tr("Árbitro", "Arbiter")}</span><strong>{who(bet.arbiter)}</strong></div>}
        {bet.outcome !== null && <div className="line"><span>{tr("Resultado", "Result")}</span><strong className="win">{outcomeLabel(bet.outcome)}</strong></div>}
      </div>

      {bet.status === BetStatus.Open && (isCreator || !publicKey) && (
        <button data-busy={busy || undefined} className="btn" onClick={share}>{copied ? tr("¡Enlace copiado!", "Link copied!") : tr("Compartir con tu amigo", "Share with your friend")}</button>
      )}

      {canAccept && (
        <>
          <button data-busy={busy || undefined} className="btn" disabled={busy || lowBalance}
            onClick={() => act([acceptBetIx(bet, publicKey!)], tr("¡Apuesta aceptada!", "Bet accepted!"))}>
            {busy ? CONFIRM : lowBalance ? LOW_BALANCE : tr(`Aceptar y apostar ${fmt(bet.stake)} USDC`, `Accept and bet ${fmt(bet.stake)} USDC`)}
          </button>
          <p className="hint center">{tr("Apuestas a que no ocurre. Si aciertas te llevas", "You bet it won't happen. If you're right you get")} {fmt(bet.stake * 2n)} USDC.</p>
        </>
      )}

      {isCreator && bet.status === BetStatus.Open && (
        <button data-busy={busy || undefined} className="btn danger" disabled={busy}
          onClick={() => act([cancelBetIx(bet)], tr("Apuesta cancelada. Te hemos devuelto el dinero.", "Bet cancelled. Your money is back."))}>
          {tr("Cancelar y recuperar", "Cancel and get back")} {fmt(bet.stake)} USDC
        </button>
      )}

      {(canVote || canArbitrate) && (
        <>
          <div className="section-title">
            {canArbitrate ? tr("Decide como árbitro", "Decide as arbiter") : tr("¿Qué ha pasado?", "What happened?")}
            {canVote && myVote !== null && <span>{voteText(myVote)}</span>}
          </div>
          {canVote && <p className="hint" style={{ marginTop: -4 }}>{tr("Si los dos votáis lo mismo, la apuesta se resuelve.", "If you both vote the same, the bet is resolved.")}</p>}
          <div className="options">
            {[Outcome.CreatorWins, Outcome.AcceptorWins, Outcome.Draw].map((o) => (
              <button key={o} className={`option ${(choice ?? myVote) === o ? "on" : ""}`} onClick={() => setChoice(o)} disabled={busy}>
                <span className="radio" />
                {outcomeLabel(o)}
              </button>
            ))}
          </div>
          <div className="spacer" />
          <button data-busy={busy || undefined} className="btn" disabled={busy || choice === null || (canVote && choice === myVote)}
            onClick={() =>
              choice !== null &&
              act(
                [canArbitrate ? arbiterResolveIx(bet, publicKey!, choice) : submitResultIx(bet, publicKey!, choice)],
                canArbitrate ? tr("Resultado decidido", "Result decided") : tr("Voto registrado", "Vote recorded"),
              )
            }>
            {busy ? CONFIRM : canArbitrate ? tr("Confirmar decisión", "Confirm decision") : tr("Confirmar voto", "Confirm vote")}
          </button>
        </>
      )}

      {cond && bet.status === BetStatus.Matched && t < cond.resolveAt && (
        <p className="hint center">
          {tr(`A partir del ${fmtDate(cond.resolveAt)} vale el primer precio de ${condSym} que publique Pyth. Un bot la resuelve y la paga solo; también puedes hacerlo tú desde aquí.`,
            `From ${fmtDate(cond.resolveAt)}, the first ${condSym} price Pyth publishes counts. A bot resolves and pays it automatically; you can also do it here.`)}
        </p>
      )}

      {inWindow && (
        <>
          <button data-busy={busy || undefined} className="btn" disabled={busy || !publicKey || !priceReady}
            onClick={() => act([resolveWithPushIx(bet)], tr("Resuelta con el precio de Pyth", "Resolved with Pyth's price"))}>
            {busy ? CONFIRM : priceReady ? `${tr("Resolver con", "Resolve at")} ${fmtUsd(livePrice!.price)}` : tr("Esperando el siguiente precio de Pyth…", "Waiting for the next Pyth price…")}
          </button>
          <p className="hint center">{tr(`El primer precio registrado es definitivo. Si nadie resuelve antes del ${fmtDate(windowEnd)}, se devuelve el dinero.`, `The first recorded price is final. If nobody resolves before ${fmtDate(windowEnd)}, the money is returned.`)}</p>
        </>
      )}

      {publicKey && bet.status === BetStatus.Resolved && (
        <button data-busy={busy || undefined} className="btn" disabled={busy}
          onClick={async () => setSettled(await act(settleIxs(bet, publicKey, false), tr("¡Pagado!", "Paid!")))}>
          {busy ? CONFIRM : iWon ? tr(`Cobrar ${fmt(bet.stake * 2n)} USDC`, `Collect ${fmt(bet.stake * 2n)} USDC`) : tr("Liquidar apuesta", "Settle bet")}
        </button>
      )}

      {publicKey && bet.status === BetStatus.Matched && refundable && (
        <button data-busy={busy || undefined} className="btn" disabled={busy}
          onClick={async () => setSettled(await act(settleIxs(bet, publicKey, true), tr("Dinero devuelto a los dos", "Money returned to both")))}>
          {tr("Recuperar mi dinero", "Get my money back")}
        </button>
      )}

      {!publicKey && <p className="hint center">{tr("Conecta tu wallet para participar.", "Connect your wallet to take part.")}</p>}
      <Toast msg={msg} />
    </>
  );
}
