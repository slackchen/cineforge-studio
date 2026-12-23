import type { DramaGenre } from '../../shared/types';

/**
 * Web Audio API real-time ambient cinema BGM synthesizer for storyboard live preview.
 * Matches the genre harmonic palette of `ffmpegRenderer.generateProceduralBgm`
 * and supports smooth gain ducking while character voices are speaking.
 */
export class ProceduralPreviewBgm {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private oscs: OscillatorNode[] = [];
  private chordTimer: ReturnType<typeof setInterval> | null = null;
  private currentGenre: DramaGenre = 'revenge';
  private chordStep = 0;

  private static readonly CHORDS: Record<DramaGenre, number[][]> = {
    romance: [
      [174.61, 220.0, 261.63, 329.63], // Fmaj7
      [196.0, 246.94, 293.66, 349.23], // G6
      [164.81, 196.0, 246.94, 293.66], // Em7
      [220.0, 261.63, 329.63, 392.0], // Am7
    ],
    suspense: [
      [110.0, 155.56, 164.81, 233.08], // tense cluster
      [103.83, 146.83, 164.81, 220.0],
      [98.0, 146.83, 155.56, 207.65],
      [110.0, 164.81, 174.61, 233.08],
    ],
    scifi: [
      [110.0, 164.81, 220.0, 311.13],
      [98.0, 146.83, 196.0, 277.18],
      [130.81, 196.0, 246.94, 329.63],
      [116.54, 174.61, 233.08, 293.66],
    ],
    xianxia: [
      [146.83, 196.0, 220.0, 293.66], // pentatonic D-G-A-D
      [164.81, 220.0, 246.94, 329.63],
      [130.81, 174.61, 196.0, 261.63],
      [146.83, 220.0, 261.63, 329.63],
    ],
    revenge: [
      [98.0, 146.83, 174.61, 220.0], // Gm9
      [87.31, 130.81, 164.81, 207.65],
      [82.41, 123.47, 155.56, 196.0],
      [98.0, 146.83, 185.0, 233.08],
    ],
    custom: [
      [130.81, 196.0, 246.94, 293.66], // Cmaj9 atmospheric
      [110.0, 164.81, 220.0, 261.63],
      [146.83, 220.0, 261.63, 329.63],
      [130.81, 196.0, 246.94, 329.63],
    ],
  };

  start(genre: DramaGenre, volume: number, ducked = false): void {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioCtx();
      this.filter = this.ctx.createBiquadFilter();
      this.filter.type = 'lowpass';
      this.filter.frequency.value = 950;
      this.filter.Q.value = 0.7;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.0001;

      this.filter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      const palette = (ProceduralPreviewBgm.CHORDS[genre] ?? ProceduralPreviewBgm.CHORDS.revenge)[0];
      this.oscs = palette.map((freq, idx) => {
        const osc = this.ctx!.createOscillator();
        const oscGain = this.ctx!.createGain();
        osc.type = idx === 0 ? 'triangle' : 'sine';
        osc.frequency.value = freq;
        oscGain.gain.value = idx === 0 ? 0.14 : idx === 1 ? 0.09 : 0.05;
        osc.connect(oscGain);
        oscGain.connect(this.filter!);
        osc.start();
        return osc;
      });

      this.chordStep = 0;
      this.chordTimer = setInterval(() => {
        if (!this.ctx || this.oscs.length === 0) return;
        this.chordStep = (this.chordStep + 1) % 4;
        const nextChord =
          (ProceduralPreviewBgm.CHORDS[this.currentGenre] ?? ProceduralPreviewBgm.CHORDS.revenge)[
            this.chordStep
          ];
        const t = this.ctx.currentTime;
        this.oscs.forEach((osc, i) => {
          const targetFreq = nextChord[i] ?? nextChord[0];
          osc.frequency.setTargetAtTime(targetFreq, t, 0.45);
        });
      }, 3600);
    }

    this.currentGenre = genre;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.setVolume(volume, ducked);
  }

  setVolume(volume: number, ducked: boolean): void {
    if (!this.ctx || !this.masterGain) return;
    const clamped = Math.max(0.01, Math.min(1, volume));
    const target = clamped * (ducked ? 0.30 : 0.85);
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.12);
  }

  stop(): void {
    if (this.chordTimer) {
      clearInterval(this.chordTimer);
      this.chordTimer = null;
    }
    const ctx = this.ctx;
    const gain = this.masterGain;
    const oscs = this.oscs;
    this.ctx = null;
    this.masterGain = null;
    this.filter = null;
    this.oscs = [];

    if (!ctx) return;
    try {
      if (gain && ctx.state !== 'closed') {
        gain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.08);
      }
      setTimeout(() => {
        oscs.forEach((o) => {
          try {
            o.stop();
          } catch {
            // ignore
          }
        });
        if (ctx.state !== 'closed') {
          ctx.close().catch(() => {});
        }
      }, 180);
    } catch {
      // ignore cleanup error
    }
  }
}
