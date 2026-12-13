/**
 * ATune Studio — Polyphonic Harmonic Reference Drone Engine
 * Generates warm cello / harmonium / pure reference tones tuned to the active A4 & Temperament.
 */

import {
  TemperamentType,
  getTemperamentCentsOffset,
  midiFloatToFreq
} from './temperament';

export type DroneChordMode = 'root' | 'fifth' | 'octave' | 'major_triad' | 'minor_triad';
export type DroneTimbre = 'cello' | 'harmonium' | 'pure';

export class DroneEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private filterNode: BiquadFilterNode | null = null;
  private oscillators: OscillatorNode[] = [];
  private voiceGains: GainNode[] = [];
  private isPlaying = false;

  private tonicPitchClass = 9; // Default A
  private octave = 3;          // Default A3 (220Hz)
  private referenceA4 = 440;
  private temperament: TemperamentType = 'just';
  private chordMode: DroneChordMode = 'fifth';
  private timbre: DroneTimbre = 'cello';
  private volume = 0.35;

  public start(options?: {
    tonicPitchClass?: number;
    octave?: number;
    referenceA4?: number;
    temperament?: TemperamentType;
    chordMode?: DroneChordMode;
    timbre?: DroneTimbre;
    volume?: number;
  }): void {
    if (options) {
      if (options.tonicPitchClass !== undefined) this.tonicPitchClass = options.tonicPitchClass;
      if (options.octave !== undefined) this.octave = options.octave;
      if (options.referenceA4 !== undefined) this.referenceA4 = options.referenceA4;
      if (options.temperament !== undefined) this.temperament = options.temperament;
      if (options.chordMode !== undefined) this.chordMode = options.chordMode;
      if (options.timbre !== undefined) this.timbre = options.timbre;
      if (options.volume !== undefined) this.volume = options.volume;
    }

    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }

    this.rebuildVoices();
    this.isPlaying = true;
  }

  public stop(): void {
    if (!this.ctx || !this.isPlaying) {
      this.isPlaying = false;
      return;
    }
    const now = this.ctx.currentTime;
    if (this.masterGain) {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.08);
    }
    const oldOscs = this.oscillators;
    this.oscillators = [];
    this.voiceGains = [];
    this.isPlaying = false;

    setTimeout(() => {
      for (const osc of oldOscs) {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          // ignore already stopped
        }
      }
    }, 100);
  }

  public updateConfig(options: {
    tonicPitchClass?: number;
    octave?: number;
    referenceA4?: number;
    temperament?: TemperamentType;
    chordMode?: DroneChordMode;
    timbre?: DroneTimbre;
    volume?: number;
  }): void {
    let needsRebuild = false;
    let needsFreqUpdate = false;

    if (options.tonicPitchClass !== undefined && options.tonicPitchClass !== this.tonicPitchClass) {
      this.tonicPitchClass = options.tonicPitchClass;
      needsFreqUpdate = true;
    }
    if (options.octave !== undefined && options.octave !== this.octave) {
      this.octave = options.octave;
      needsFreqUpdate = true;
    }
    if (options.referenceA4 !== undefined && options.referenceA4 !== this.referenceA4) {
      this.referenceA4 = options.referenceA4;
      needsFreqUpdate = true;
    }
    if (options.temperament !== undefined && options.temperament !== this.temperament) {
      this.temperament = options.temperament;
      needsFreqUpdate = true;
    }
    if (options.chordMode !== undefined && options.chordMode !== this.chordMode) {
      this.chordMode = options.chordMode;
      needsRebuild = true;
    }
    if (options.timbre !== undefined && options.timbre !== this.timbre) {
      this.timbre = options.timbre;
      needsRebuild = true;
    }
    if (options.volume !== undefined) {
      this.volume = Math.max(0, Math.min(1, options.volume));
      if (this.masterGain && this.ctx && this.isPlaying) {
        this.masterGain.gain.setTargetAtTime(this.volume * 0.45, this.ctx.currentTime, 0.03);
      }
    }

    if (!this.isPlaying) return;

    if (needsRebuild) {
      this.rebuildVoices();
    } else if (needsFreqUpdate && this.ctx) {
      const freqs = this.computeVoiceFrequencies();
      const now = this.ctx.currentTime;
      for (let i = 0; i < Math.min(this.oscillators.length, freqs.length); i++) {
        this.oscillators[i].frequency.setTargetAtTime(freqs[i], now, 0.02);
      }
    }
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  private computeVoiceFrequencies(): number[] {
    // MIDI note for tonic in selected octave: C3 = 48, A3 = 57
    const rootMidi = (this.octave + 1) * 12 + this.tonicPitchClass;
    let intervals: number[];
    switch (this.chordMode) {
      case 'root':
        intervals = [0];
        break;
      case 'fifth':
        intervals = [0, 7];
        break;
      case 'octave':
        intervals = [0, 12];
        break;
      case 'major_triad':
        intervals = [0, 4, 7];
        break;
      case 'minor_triad':
        intervals = [0, 3, 7];
        break;
    }

    return intervals.map((semitones) => {
      const noteMidi = rootMidi + semitones;
      const offsetCents = getTemperamentCentsOffset(
        noteMidi,
        this.temperament,
        this.tonicPitchClass
      );
      return midiFloatToFreq(noteMidi + offsetCents / 100, this.referenceA4);
    });
  }

  private createPeriodicWave(ctx: AudioContext, timbre: DroneTimbre): PeriodicWave | null {
    if (timbre === 'pure') return null;

    const numHarmonics = 12;
    const real = new Float32Array(numHarmonics + 1);
    const imag = new Float32Array(numHarmonics + 1);

    for (let n = 1; n <= numHarmonics; n++) {
      if (timbre === 'cello') {
        // Warm bowed string harmonic spectrum with rich 1st, 2nd, 3rd harmonics and gentle roll-off
        imag[n] = (1 / Math.pow(n, 1.18)) * (n === 3 ? 1.15 : 1.0);
      } else {
        // Harmonium / Organ reed spectrum
        imag[n] = (n % 2 === 1 ? 1.0 : 0.65) / Math.pow(n, 1.08);
      }
    }
    return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  }

  private rebuildVoices(): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    for (const osc of this.oscillators) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // ignore
      }
    }
    this.oscillators = [];
    this.voiceGains = [];

    if (!this.masterGain) {
      this.masterGain = ctx.createGain();
      this.masterGain.gain.setValueAtTime(0.001, now);
      this.filterNode = ctx.createBiquadFilter();
      this.filterNode.type = 'lowpass';
      this.filterNode.Q.setValueAtTime(0.7, now);
      this.filterNode.connect(this.masterGain);
      this.masterGain.connect(ctx.destination);
    }

    if (this.filterNode) {
      const cutoff = this.timbre === 'pure' ? 2400 : this.timbre === 'cello' ? 1350 : 1850;
      this.filterNode.frequency.setTargetAtTime(cutoff, now, 0.03);
    }

    const freqs = this.computeVoiceFrequencies();
    const wave = this.createPeriodicWave(ctx, this.timbre);
    const perVoiceScale = 1 / Math.sqrt(freqs.length);

    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const vGain = ctx.createGain();
      if (wave) {
        osc.setPeriodicWave(wave);
      } else {
        osc.type = 'sine';
      }
      osc.frequency.setValueAtTime(freq, now);

      // Upper chord voices slightly gentler than the fundamental root
      const weight = idx === 0 ? 1.0 : idx === 1 ? 0.72 : 0.58;
      vGain.gain.setValueAtTime(weight * perVoiceScale, now);

      osc.connect(vGain);
      if (this.filterNode) {
        vGain.connect(this.filterNode);
      }
      osc.start(now);
      this.oscillators.push(osc);
      this.voiceGains.push(vGain);
    });

    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(Math.max(0.001, this.masterGain.gain.value), now);
    this.masterGain.gain.linearRampToValueAtTime(this.volume * 0.45, now + 0.12);
  }
}
