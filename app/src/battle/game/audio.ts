// Música chiptune original y efectos de sonido, generados con Web Audio
// (sin archivos ni música con derechos). El audio arranca tras el primer toque.

type Track = "menu" | "battle";
export type Sfx = "blip" | "hit" | "crit" | "miss" | "ko" | "win" | "revive" | "fight" | "super" | "whoosh";

const midi = (n: number) => 440 * 2 ** ((n - 69) / 12);
const _ = -1; // silencio

// ---------- composición (original) ----------
// Pasos de semicorchea; 64 pasos = 4 compases.
const TRACKS: Record<Track, { bpm: number; lead: number[]; bass: number[]; drums: string }> = {
  menu: {
    bpm: 118,
    // La menor: Am · F · C · G
    lead: [
      76, _, _, 81, _, _, 79, _, 76, _, 74, _, 76, _, _, _,
      72, _, _, 77, _, _, 76, _, 72, _, 69, _, 72, _, _, _,
      67, _, _, 72, _, _, 76, _, 79, _, 76, _, 74, _, 72, _,
      74, _, _, 79, _, _, 71, _, 74, _, _, _, _, _, _, _,
    ],
    bass: [
      45, _, 45, _, 57, _, 45, _, 45, _, 52, _, 57, _, 52, _,
      41, _, 41, _, 53, _, 41, _, 41, _, 48, _, 53, _, 48, _,
      48, _, 48, _, 60, _, 48, _, 48, _, 55, _, 60, _, 55, _,
      43, _, 43, _, 55, _, 43, _, 43, _, 50, _, 55, _, 50, _,
    ],
    // k = bombo, s = caja, h = charles
    drums: "k.h.s.h.k.h.s.hhk.h.s.h.k.h.s.h.k.h.s.h.k.h.s.hhk.h.s.h.kkhhs.h.",
  },
  battle: {
    bpm: 152,
    // La menor: Am · Am · F · G→E
    lead: [
      69, 72, 76, 81, 79, 76, 72, 76, 69, 72, 76, 81, 83, 81, 79, 76,
      69, 72, 76, 81, 79, 76, 72, 76, 81, _, 79, _, 76, _, 74, _,
      77, _, 81, _, 84, _, 81, _, 79, _, 77, _, 76, _, 72, _,
      74, _, 79, _, 83, _, 79, _, 76, _, 80, _, 83, _, 88, _,
    ],
    bass: [
      45, 45, 57, 45, 45, 57, 45, 57, 45, 45, 57, 45, 45, 57, 52, 55,
      45, 45, 57, 45, 45, 57, 45, 57, 45, 45, 57, 45, 48, 50, 52, 55,
      41, 41, 53, 41, 41, 53, 41, 53, 41, 41, 53, 41, 41, 53, 48, 53,
      43, 43, 55, 43, 43, 55, 43, 55, 40, 40, 52, 40, 40, 52, 47, 52,
    ],
    drums: "khhhshhhkhkhshhhkhhhshhhkhkhshsskhhhshhhkhkhshhhkhhhshhhkkkkssss",
  },
};

class ChipAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private music: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private track: Track | null = null;
  private step = 0;
  private nextTime = 0;
  private timer: number | null = null;
  muted = false;

  constructor() {
    try {
      this.muted = localStorage.getItem("mf-muted") === "1";
    } catch {
      /* sin almacenamiento */
    }
  }

  /** Debe llamarse desde un toque del usuario (requisito de los navegadores). */
  unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
      this.music = this.ctx.createGain();
      this.music.gain.value = 0.55;
      this.music.connect(this.master);
      const len = this.ctx.sampleRate * 0.5;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  setMuted(m: boolean) {
    this.muted = m;
    try {
      localStorage.setItem("mf-muted", m ? "1" : "0");
    } catch {
      /* sin almacenamiento */
    }
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.5, this.ctx.currentTime, 0.05);
  }

  // ---------- instrumentos ----------
  private tone(type: OscillatorType, f0: number, t: number, dur: number, vol: number, f1?: number, out?: AudioNode) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out ?? this.master!);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private noise(t: number, dur: number, vol: number, type: BiquadFilterType, freq: number, out?: AudioNode) {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(out ?? this.master!);
    s.start(t);
    s.stop(t + dur + 0.02);
  }

  // ---------- secuenciador ----------
  play(track: Track) {
    if (!this.ctx || this.track === track) return;
    this.stop();
    this.track = track;
    this.step = 0;
    this.nextTime = this.ctx.currentTime + 0.08;
    this.timer = window.setInterval(() => this.schedule(), 25);
  }

  stop() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.track = null;
  }

  private schedule() {
    if (!this.ctx || !this.track) return;
    const tr = TRACKS[this.track];
    const sixteenth = 60 / tr.bpm / 4;
    while (this.nextTime < this.ctx.currentTime + 0.12) {
      const i = this.step % 64;
      const t = this.nextTime;
      const m = this.music!;
      if (tr.lead[i] > 0) {
        this.tone("square", midi(tr.lead[i]), t, sixteenth * 1.8, 0.07, undefined, m);
        this.tone("square", midi(tr.lead[i]) * 1.005, t, sixteenth * 1.8, 0.03, undefined, m); // leve chorus
      }
      if (tr.bass[i] > 0) this.tone("triangle", midi(tr.bass[i]), t, sixteenth * 1.6, 0.22, undefined, m);
      const d = tr.drums[i];
      if (d === "k") this.tone("sine", 150, t, 0.14, 0.5, 45, m);
      if (d === "s") this.noise(t, 0.12, 0.25, "bandpass", 1800, m);
      if (d === "h" || d === "s") this.noise(t, 0.03, 0.06, "highpass", 7000, m);
      this.nextTime += sixteenth;
      this.step++;
    }
  }

  // ---------- efectos ----------
  sfx(kind: Sfx) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.01;
    switch (kind) {
      case "blip":
        this.tone("square", 880, t, 0.07, 0.12, 1320);
        break;
      case "hit":
        this.noise(t, 0.09, 0.4, "lowpass", 1400);
        this.tone("square", 220, t, 0.1, 0.18, 70);
        break;
      case "crit":
        this.noise(t, 0.18, 0.55, "lowpass", 2600);
        this.tone("square", 330, t, 0.16, 0.22, 60);
        this.tone("square", 1320, t + 0.02, 0.12, 0.1, 660);
        break;
      case "miss":
        this.tone("triangle", 520, t, 0.14, 0.18, 260);
        break;
      case "revive":
        this.tone("triangle", 220, t, 0.5, 0.25, 880);
        this.tone("square", 440, t + 0.1, 0.45, 0.08, 1760);
        break;
      case "super":
        // Carga ascendente + acorde.
        this.tone("sawtooth", 110, t, 0.55, 0.12, 880);
        this.tone("square", 220, t + 0.05, 0.5, 0.06, 1760);
        [69, 73, 76, 81].forEach((n, k) => this.tone("square", midi(n), t + 0.35 + k * 0.04, 0.3, 0.07));
        this.noise(t, 0.5, 0.12, "highpass", 3000);
        break;
      case "whoosh":
        this.noise(t, 0.16, 0.22, "bandpass", 2400);
        this.tone("triangle", 900, t, 0.14, 0.06, 300);
        break;
      case "fight":
        [60, 64, 67, 72].forEach((n, k) => this.tone("square", midi(n), t + k * 0.06, 0.12, 0.12));
        break;
      case "ko":
        this.tone("square", 660, t, 0.9, 0.22, 55);
        this.noise(t, 0.6, 0.4, "lowpass", 900);
        break;
      case "win":
        [72, 76, 79, 84, 79, 84].forEach((n, k) => this.tone("square", midi(n), t + k * 0.11, k === 5 ? 0.5 : 0.12, 0.13));
        break;
    }
  }
}

export const audio = new ChipAudio();
