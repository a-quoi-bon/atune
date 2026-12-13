/**
 * ATune Studio — Zero-Allocation TypedArray Ring Buffer & Intonation Telemetry
 *
 * Bridges the 60-120Hz audio analysis pipeline and the 60-120fps Canvas render loop
 * with zero React re-renders and zero heap allocations per frame.
 * Includes a 5-tap median filter & octave-harmonic jump hysteresis gate.
 */

import {
  TemperamentType,
  evaluatePitchZeroAlloc,
  freqToMidiFloat
} from './temperament';

export interface LivePitchStats {
  active: boolean;
  timestamp: number;
  freq: number;
  midiFloat: number;
  nearestMidi: number;
  targetMidiFloat: number;
  targetFreqHz: number;
  centsFromTarget: number;
  centsFromEqual: number;
  temperamentOffsetCents: number;
  clarity: number;
  rms: number;
  // Sustained note analysis (Intonia vibrato & pitch center telemetry)
  avgCentsOnNote: number;
  stabilityStdCents: number;
  vibratoRateHz: number;
  vibratoWidthCents: number;
  noteDurationMs: number;
  // Session summary
  sessionInTunePercent: number;
  sessionTotalVoicedFrames: number;
}

export class PitchRingBuffer {
  public readonly capacity: number;
  public readonly timestamps: Float64Array;
  public readonly frequencies: Float32Array;
  public readonly midiPitches: Float32Array;
  public readonly centsDeviations: Float32Array;
  public readonly targetMidis: Float32Array;
  public readonly nearestMidis: Int16Array;
  public readonly clarities: Float32Array;
  public readonly rmsLevels: Float32Array;

  public writeIndex = 0;
  public count = 0;

  // 5-tap median filter + octave jump hysteresis state (0 allocations)
  private readonly medianWindow = new Float32Array(5);
  private readonly sortScratch = new Float32Array(5);
  private medianCount = 0;
  private medianHead = 0;
  private smoothedMidi = 0;
  private holdSilentFrames = 0;
  private octaveCandidateFrames = 0;
  private lastRms = 0;

  // Session counters
  private voicedFrames = 0;
  private inTuneFrames = 0;
  private inTuneToleranceCents = 10;

  // Sustained note tracking
  private currentNoteMidi = -1;
  private currentNoteStartTime = 0;

  public readonly liveStats: LivePitchStats = {
    active: false,
    timestamp: 0,
    freq: 0,
    midiFloat: 69,
    nearestMidi: 69,
    targetMidiFloat: 69,
    targetFreqHz: 440,
    centsFromTarget: 0,
    centsFromEqual: 0,
    temperamentOffsetCents: 0,
    clarity: 0,
    rms: 0,
    avgCentsOnNote: 0,
    stabilityStdCents: 0,
    vibratoRateHz: 0,
    vibratoWidthCents: 0,
    noteDurationMs: 0,
    sessionInTunePercent: 100,
    sessionTotalVoicedFrames: 0
  };

  constructor(capacity = 16384) {
    this.capacity = capacity;
    this.timestamps = new Float64Array(capacity);
    this.frequencies = new Float32Array(capacity);
    this.midiPitches = new Float32Array(capacity);
    this.centsDeviations = new Float32Array(capacity);
    this.targetMidis = new Float32Array(capacity);
    this.nearestMidis = new Int16Array(capacity);
    this.clarities = new Float32Array(capacity);
    this.rmsLevels = new Float32Array(capacity);
  }

  public setInTuneTolerance(cents: number): void {
    this.inTuneToleranceCents = Math.max(3, Math.min(35, cents));
  }

  public getInTuneTolerance(): number {
    return this.inTuneToleranceCents;
  }

  public clear(): void {
    this.writeIndex = 0;
    this.count = 0;
    this.medianCount = 0;
    this.medianHead = 0;
    this.smoothedMidi = 0;
    this.holdSilentFrames = 0;
    this.octaveCandidateFrames = 0;
    this.lastRms = 0;
    this.voicedFrames = 0;
    this.inTuneFrames = 0;
    this.currentNoteMidi = -1;
    this.liveStats.active = false;
    this.liveStats.freq = 0;
    this.liveStats.rms = 0;
    this.liveStats.clarity = 0;
    this.liveStats.sessionInTunePercent = 100;
    this.liveStats.sessionTotalVoicedFrames = 0;
  }

  /**
   * Re-evaluates all buffered samples when the user switches Temperament, Tonic, or A4 reference.
   */
  public recalculateTemperament(
    referenceA4: number,
    temperament: TemperamentType,
    tonicPitchClass: number
  ): void {
    const total = this.count;
    const cap = this.capacity;
    const startIdx = (this.writeIndex - total + cap) % cap;
    let voiced = 0;
    let inTune = 0;

    for (let i = 0; i < total; i++) {
      const idx = (startIdx + i) % cap;
      const freq = this.frequencies[idx];
      if (freq > 0) {
        const midiFloat = freqToMidiFloat(freq, referenceA4);
        const ev = evaluatePitchZeroAlloc(midiFloat, referenceA4, temperament, tonicPitchClass);
        this.midiPitches[idx] = midiFloat;
        this.centsDeviations[idx] = ev.centsFromTarget;
        this.targetMidis[idx] = ev.targetMidiFloat;
        this.nearestMidis[idx] = ev.nearestMidiInt;
        voiced++;
        if (Math.abs(ev.centsFromTarget) <= this.inTuneToleranceCents) {
          inTune++;
        }
      }
    }

    this.voicedFrames = voiced;
    this.inTuneFrames = inTune;
    this.liveStats.sessionTotalVoicedFrames = voiced;
    this.liveStats.sessionInTunePercent = voiced > 0 ? (inTune / voiced) * 100 : 100;

    if (this.liveStats.active && this.liveStats.freq > 0) {
      const midiFloat = freqToMidiFloat(this.liveStats.freq, referenceA4);
      const ev = evaluatePitchZeroAlloc(midiFloat, referenceA4, temperament, tonicPitchClass);
      this.liveStats.midiFloat = midiFloat;
      this.liveStats.nearestMidi = ev.nearestMidiInt;
      this.liveStats.targetMidiFloat = ev.targetMidiFloat;
      this.liveStats.targetFreqHz = ev.targetFreqHz;
      this.liveStats.centsFromTarget = ev.centsFromTarget;
      this.liveStats.centsFromEqual = ev.centsFromEqual;
      this.liveStats.temperamentOffsetCents = ev.temperamentOffsetCents;
    }
  }

  /**
   * Computes median of the active medianWindow (up to 5 elements) using insertion sort on sortScratch (0 allocations).
   */
  private computeMedian(newSample: number): number {
    this.medianWindow[this.medianHead] = newSample;
    this.medianHead = (this.medianHead + 1) % 5;
    if (this.medianCount < 5) {
      this.medianCount++;
    }
    const n = this.medianCount;
    const s = this.sortScratch;
    for (let i = 0; i < n; i++) {
      s[i] = this.medianWindow[i];
    }
    // Insertion sort on <= 5 elements
    for (let i = 1; i < n; i++) {
      const key = s[i];
      let j = i - 1;
      while (j >= 0 && s[j] > key) {
        s[j + 1] = s[j];
        j--;
      }
      s[j + 1] = key;
    }
    return s[n >> 1];
  }

  /**
   * Pushes a new audio frame result into the ring buffer with zero heap allocations.
   */
  public pushSample(
    timestamp: number,
    rawFreq: number,
    clarity: number,
    rms: number,
    referenceA4: number,
    temperament: TemperamentType,
    tonicPitchClass: number,
    smoothingFactor = 0.45
  ): void {
    const idx = this.writeIndex;
    this.timestamps[idx] = timestamp;
    this.clarities[idx] = clarity;
    this.rmsLevels[idx] = rms;

    if (rawFreq <= 0) {
      this.frequencies[idx] = 0;
      this.midiPitches[idx] = 0;
      this.centsDeviations[idx] = 0;
      this.targetMidis[idx] = 0;
      this.nearestMidis[idx] = -1;

      this.holdSilentFrames++;
      if (this.holdSilentFrames > 4) {
        this.liveStats.active = false;
        this.liveStats.freq = 0;
        this.liveStats.clarity = 0;
        this.liveStats.rms = rms;
        this.medianCount = 0;
        this.octaveCandidateFrames = 0;
        this.currentNoteMidi = -1;
      }
    } else {
      let rawMidi = freqToMidiFloat(rawFreq, referenceA4);

      // Octave-Harmonic Hysteresis Gate:
      // If we are already tracking a stable note (no silence gap and no sudden 2.2x fresh attack transient),
      // and rawMidi suddenly leaps by ~12 semitones (±1 octave) or ~19 semitones (3rd harmonic twelfth),
      // require 6 consecutive frames (~96ms) of confirmation before allowing an octave jump!
      if (this.medianCount > 0 && this.holdSilentFrames === 0 && this.smoothedMidi > 0) {
        const diff = rawMidi - this.smoothedMidi;
        const absDiff = Math.abs(diff);
        const isOctaveJump =
          (absDiff >= 11.3 && absDiff <= 12.7) ||
          (absDiff >= 18.4 && absDiff <= 19.6) ||
          (absDiff >= 23.3 && absDiff <= 24.7);
        const isFreshAttack = this.lastRms > 0 && rms > this.lastRms * 2.4;

        if (isOctaveJump && !isFreshAttack) {
          this.octaveCandidateFrames++;
          if (this.octaveCandidateFrames < 6) {
            // Pull back the transient harmonic flare to the locked fundamental octave
            const harmonicSemitones =
              absDiff >= 23.3 ? 24 : absDiff >= 18.4 ? 19.02 : 12;
            rawMidi -= Math.sign(diff) * harmonicSemitones;
          } else {
            // Genuinely shifted octave for >= 6 consecutive frames: reset median window to snap cleanly
            this.medianCount = 0;
            this.octaveCandidateFrames = 0;
          }
        } else {
          this.octaveCandidateFrames = 0;
        }
      }

      this.holdSilentFrames = 0;
      this.lastRms = rms;

      if (this.medianCount === 0) {
        for (let i = 0; i < 5; i++) {
          this.medianWindow[i] = rawMidi;
        }
        this.medianCount = 5;
        this.medianHead = 0;
        this.smoothedMidi = rawMidi;
      } else {
        const med = this.computeMedian(rawMidi);
        // If the median has genuinely moved to a different note (> 0.65 semitones),
        // snap quickly so real melody note changes don't lag; otherwise apply smooth EMA
        if (Math.abs(med - this.smoothedMidi) > 0.65) {
          this.smoothedMidi = med;
        } else {
          const alpha = 1 - Math.max(0.05, Math.min(0.88, smoothingFactor));
          this.smoothedMidi = this.smoothedMidi + alpha * (med - this.smoothedMidi);
        }
      }

      const smoothedFreq = referenceA4 * Math.pow(2, (this.smoothedMidi - 69) / 12);
      const ev = evaluatePitchZeroAlloc(
        this.smoothedMidi,
        referenceA4,
        temperament,
        tonicPitchClass
      );

      this.frequencies[idx] = smoothedFreq;
      this.midiPitches[idx] = this.smoothedMidi;
      this.centsDeviations[idx] = ev.centsFromTarget;
      this.targetMidis[idx] = ev.targetMidiFloat;
      this.nearestMidis[idx] = ev.nearestMidiInt;

      // Update session metrics
      this.voicedFrames++;
      if (Math.abs(ev.centsFromTarget) <= this.inTuneToleranceCents) {
        this.inTuneFrames++;
      }

      if (ev.nearestMidiInt !== this.currentNoteMidi) {
        this.currentNoteMidi = ev.nearestMidiInt;
        this.currentNoteStartTime = timestamp;
      }

      // Update live stats
      const ls = this.liveStats;
      ls.active = true;
      ls.timestamp = timestamp;
      ls.freq = smoothedFreq;
      ls.midiFloat = this.smoothedMidi;
      ls.nearestMidi = ev.nearestMidiInt;
      ls.targetMidiFloat = ev.targetMidiFloat;
      ls.targetFreqHz = ev.targetFreqHz;
      ls.centsFromTarget = ev.centsFromTarget;
      ls.centsFromEqual = ev.centsFromEqual;
      ls.temperamentOffsetCents = ev.temperamentOffsetCents;
      ls.clarity = clarity;
      ls.rms = rms;
      ls.noteDurationMs = Math.max(0, timestamp - this.currentNoteStartTime);
      ls.sessionTotalVoicedFrames = this.voicedFrames;
      ls.sessionInTunePercent = (this.inTuneFrames / this.voicedFrames) * 100;
    }

    this.writeIndex = (idx + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }

    if (this.liveStats.active) {
      this.computeSustainedNoteTelemetry(timestamp);
    }
  }

  private computeSustainedNoteTelemetry(nowMs: number): void {
    const windowMs = 1100;
    const targetNote = this.currentNoteMidi;
    if (targetNote < 0 || this.count < 6) return;

    let n = 0;
    let sumCents = 0;
    let minCents = 999;
    let maxCents = -999;
    const cap = this.capacity;

    for (let i = 1; i <= Math.min(this.count, 90); i++) {
      const idx = (this.writeIndex - i + cap) % cap;
      const dt = nowMs - this.timestamps[idx];
      if (dt > windowMs) break;
      if (this.nearestMidis[idx] !== targetNote || this.frequencies[idx] <= 0) break;

      const c = this.centsDeviations[idx];
      sumCents += c;
      if (c < minCents) minCents = c;
      if (c > maxCents) maxCents = c;
      n++;
    }

    const ls = this.liveStats;
    if (n < 6) {
      ls.avgCentsOnNote = ls.centsFromTarget;
      ls.stabilityStdCents = 0;
      ls.vibratoRateHz = 0;
      ls.vibratoWidthCents = 0;
      return;
    }

    const mean = sumCents / n;
    ls.avgCentsOnNote = mean;

    let sumSqDiff = 0;
    let crossings = 0;
    let prevDiff = 0;
    let oldestTime = nowMs;
    let newestTime = 0;

    for (let i = 1; i <= n; i++) {
      const idx = (this.writeIndex - i + cap) % cap;
      const c = this.centsDeviations[idx];
      const t = this.timestamps[idx];
      if (i === 1) newestTime = t;
      oldestTime = t;

      const diff = c - mean;
      sumSqDiff += diff * diff;
      if (i > 1 && ((diff >= 0 && prevDiff < 0) || (diff < 0 && prevDiff >= 0))) {
        crossings++;
      }
      prevDiff = diff;
    }

    const std = Math.sqrt(sumSqDiff / n);
    ls.stabilityStdCents = std;

    const spanSec = (newestTime - oldestTime) / 1000;
    const p2pWidth = maxCents - minCents;
    if (spanSec >= 0.25 && crossings >= 3 && p2pWidth >= 10 && p2pWidth <= 85) {
      const rateHz = crossings / 2 / spanSec;
      if (rateHz >= 3.2 && rateHz <= 9.5) {
        ls.vibratoRateHz = rateHz;
        ls.vibratoWidthCents = p2pWidth;
      } else {
        ls.vibratoRateHz = 0;
        ls.vibratoWidthCents = 0;
      }
    } else {
      ls.vibratoRateHz = 0;
      ls.vibratoWidthCents = 0;
    }
  }
}
