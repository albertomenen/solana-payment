// Pantalla de apuesta: eliges quién gana y cuántas fichas te juegas.
import { CSSProperties, useMemo, useState } from "react";
import { Fighter, TYPE_INFO, payoutMult, winChance } from "../engine";
import { BetResult, MIN_STAKE, Profile, backend, tierOf } from "../backend";
import { LOCALE, tr } from "../../i18n";
import { audio } from "./audio";

type Side = 0 | 1;
export const fmtChips = (n: number) => Math.round(n).toLocaleString(LOCALE);
export const Chip = () => <span className="chip-ico" aria-hidden>🪙</span>;

/** Saldo, rango, racha y progreso al siguiente rango. */
export function PlayerStrip({ profile, onPodium }: { profile: Profile; onPodium: () => void }) {
  const tier = tierOf(profile.balance);
  return (
    <div className="pstrip" style={{ "--tier": tier.color } as CSSProperties}>
      <div className="pstrip-row">
        <div className="pstrip-tier" title={tier.name}>{tier.icon}</div>
        <div className="pstrip-main">
          <div className="pstrip-name">{profile.name}{profile.rank ? <em>#{profile.rank}</em> : null}</div>
          <div className="pstrip-bal"><Chip />{fmtChips(profile.balance)}</div>
        </div>
        {profile.streak >= 2 && <div className="pstrip-streak">🔥{profile.streak}</div>}
        <button className="podium-btn" onClick={onPodium} aria-label={tr("Podio", "Podium")}>🏆</button>
      </div>
      <div className="tier-bar">
        <i style={{ width: `${tier.progress * 100}%` }} />
        <span>
          {tier.next
            ? tr(`${tier.name} → ${tier.next.icon} ${tier.next.name}: faltan ${fmtChips(tier.next.min - profile.balance)}`,
                 `${tier.name} → ${tier.next.icon} ${tier.next.name}: ${fmtChips(tier.next.min - profile.balance)} to go`)
            : tr("¡Rango máximo!", "Top rank!")}
        </span>
      </div>
    </div>
  );
}

/** Elegir nombre para el podio (primera vez). */
export function NameForm({ onDone }: { onDone: (p: Profile) => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async () => {
    setBusy(true);
    setErr("");
    try {
      const p = await backend.register(name);
      audio.sfx("win");
      onDone(p);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="name-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div className="name-gift"><Chip /> 1.000</div>
      <p>{tr("Empiezas con 1.000 fichas gratis. Elige tu nombre de luchador para el podio:", "You start with 1,000 free chips. Pick your fighter name for the podium:")}</p>
      <input value={name} onChange={(e) => setName(e.target.value)} maxLength={16} placeholder={tr("Tu nombre", "Your name")}
        autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="go" />
      {err && <div className="bet-err">{err}</div>}
      <button className="fight-btn" disabled={busy || name.trim().length < 3}>{busy ? "…" : tr("¡ENTRAR!", "JOIN!")}</button>
      <small>{tr("Fichas virtuales sin valor real. Tus apuestas quedan registradas en Solana devnet.", "Virtual chips with no real value. Your bets are recorded on Solana devnet.")}</small>
    </form>
  );
}

export function Bet({ f, sprites, profile, setProfile, onBet, onFree, onPodium, onBack }: {
  f: [Fighter, Fighter];
  sprites: [string, string];
  profile: Profile | null | undefined;
  setProfile: (p: Profile) => void;
  onBet: (r: BetResult & { pick: Side; before: Profile }) => void;
  onFree: () => void;
  onPodium: () => void;
  onBack: () => void;
}) {
  const chance = useMemo(() => winChance(f[0], f[1]), [f]);
  const odds: [number, number] = [chance, 1 - chance];
  const mults: [number, number] = [payoutMult(odds[0]), payoutMult(odds[1])];
  const [pick, setPick] = useState<Side | null>(null);
  const bal = profile?.balance ?? 0;
  const [stake, setStake] = useState(() => Math.max(MIN_STAKE, Math.min(bal, Math.round(bal * 0.1 / 10) * 10)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const s = Math.min(Math.max(stake, MIN_STAKE), Math.max(bal, MIN_STAKE));
  const broke = profile != null && bal < MIN_STAKE;

  const place = async () => {
    if (pick === null || !profile) return;
    setBusy(true);
    setErr("");
    try {
      const r = await backend.bet(f, pick, s);
      onBet({ ...r, pick, before: profile });
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const refill = async () => {
    setErr("");
    try {
      setProfile(await backend.refill());
      audio.sfx("revive");
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const step = (d: number) => { audio.sfx("blip"); setStake((v) => Math.min(bal, Math.max(MIN_STAKE, v + d))); };
  const preset = (frac: number) => { audio.sfx("blip"); setStake(Math.max(MIN_STAKE, Math.floor(bal * frac))); };

  return (
    <div className="bet">
      <button className="back-btn" onClick={onBack} aria-label={tr("Volver", "Back")}>‹</button>
      <h1 className="sel-title">{tr("HAZ TU APUESTA", "PLACE YOUR BET")}</h1>

      {profile === undefined && <div className="bet-loading"><div className="spinner" /></div>}
      {profile === null && <NameForm onDone={setProfile} />}
      {profile && (
        <>
          <PlayerStrip profile={profile} onPodium={onPodium} />

          <div className="bet-q">{tr("¿Quién gana?", "Who wins?")}</div>
          <div className="bet-pick">
            {([0, 1] as Side[]).map((side) => (
              <button key={side} className={`bet-card p${side + 1} ${pick === side ? "on" : ""} ${pick !== null && pick !== side ? "off" : ""}`}
                onClick={() => { audio.sfx("blip"); navigator.vibrate?.(10); setPick(side); }}>
                <img className="px" src={sprites[side]} alt="" />
                <b>{f[side].coin.symbol}</b>
                <span className="bet-type">{TYPE_INFO[f[side].type].emoji} {TYPE_INFO[f[side].type].label}</span>
                <span className="bet-odds">{Math.round(odds[side] * 100)}%</span>
                <span className="bet-mult">x{mults[side].toFixed(2)}</span>
                {odds[side] < 0.4 && <span className="bet-tag">{tr("¡SORPRESA!", "UNDERDOG")}</span>}
                {pick === side && <span className="bet-check">✓</span>}
              </button>
            ))}
          </div>

          {broke ? (
            <div className="refill">
              <p>{tr("¡Te has quedado sin fichas!", "You're out of chips!")}</p>
              {profile.refill_at && Date.parse(profile.refill_at) > Date.now() ? (
                <small>{tr("Podrás recargar a las", "You can refill at")} {new Date(profile.refill_at).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" })}</small>
              ) : (
                <button className="fight-btn" onClick={() => void refill()}>{tr("RECARGAR 500", "REFILL 500")} <Chip /></button>
              )}
            </div>
          ) : (
            <div className="stake">
              <div className="stake-label">{tr("Tu apuesta", "Your bet")}</div>
              <div className="stake-row">
                <button onClick={() => step(-Math.max(10, Math.round(bal * 0.05 / 10) * 10))} aria-label="-">−</button>
                <div className="stake-val"><Chip />{fmtChips(s)}</div>
                <button onClick={() => step(Math.max(10, Math.round(bal * 0.05 / 10) * 10))} aria-label="+">+</button>
              </div>
              <input type="range" min={MIN_STAKE} max={Math.max(bal, MIN_STAKE)} step={1} value={s}
                onChange={(e) => setStake(Number(e.target.value))} aria-label={tr("Cantidad", "Amount")} />
              <div className="stake-presets">
                {[[0.1, "10%"], [0.25, "25%"], [0.5, "50%"]].map(([fr, l]) => (
                  <button key={l} onClick={() => preset(fr as number)}>{l}</button>
                ))}
                <button className="allin" onClick={() => preset(1)}>ALL IN</button>
              </div>
              <div className="stake-win">
                {pick === null
                  ? tr("Elige un luchador", "Pick a fighter")
                  : <>{tr("Si gana", "If")} {f[pick].coin.symbol}{tr(":", " wins:")} <b>≈ +{fmtChips(Math.floor(s * mults[pick]) - s)}</b> <Chip /></>}
              </div>
            </div>
          )}
          {err && <div className="bet-err">{err}</div>}
          <p className="bet-note">{tr(
            "Cada apuesta queda registrada en Solana devnet y el resultado sale del bloque en el que entra: nadie puede hacer trampa. Fichas sin valor real.",
            "Every bet is recorded on Solana devnet and the result comes from the block it lands in: no one can cheat. Chips have no real value.",
          )}</p>
        </>
      )}

      <div className="sel-cta bet-cta">
        {profile && !broke && (
          <button className="fight-btn" disabled={pick === null || busy} onClick={() => void place()}>
            {busy ? tr("APOSTANDO…", "BETTING…") : pick === null ? tr("ELIGE GANADOR", "PICK A WINNER") : <>{tr("APOSTAR", "BET")} {fmtChips(s)} <Chip /> · {tr("¡LUCHA!", "FIGHT!")}</>}
          </button>
        )}
        <button className="link-btn" onClick={onFree}>{tr("Pelear sin apostar", "Fight without betting")}</button>
      </div>
    </div>
  );
}
