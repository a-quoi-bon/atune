/**
 * ATune Studio — Zero-Allocation Dual-Stage SWIPE' + Local NSDF Pitch Detector
 *
 * Stage 1 (Octave & Harmonic Disambiguation):
 *   Camacho & Harris (2008) SWIPE' Prime-Harmonic Sawtooth Cosine Kernel.
 *   Scores only prime harmonics (1, 2, 3, 5, 7, 11, 13, 17, 19, ...) with negative
 *   inter-harmonic valleys to prevent f0 <-> 2*f0 and f0 <-> 0.5*f0 octave jumps.
 *
 * Stage 2 (Sub-Cent Time-Domain Precision):
 *   Local Normalized Square Difference Function (NSDF) computed ONLY inside a +-6%
 *   lag window around the Stage-1 winner, followed by parabolic interpolation.
 *
 * Pre-allocates all TypedArrays & FFT twiddle tables for 0 GC pressure at 60-120fps.
 */

export interface SwipeNsdfDetectionResult {
  frequency: number; // Hz (0 if unvoiced/below threshold)
  clarity: number;   // 0.0 .. 1.0
  rms: number;       // 0.0 .. 1.0
}

const IS_PRIME_OR_ONE = new Uint8Array(32);
[1, 2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31].forEach((p) => {
  IS_PRIME_OR_ONE[p] = 1;
});

// Precomputed lookup table for cos(2*pi*d) over d in [0, 0.5]
const COS_LUT = new Float32Array(1025);
for (let i = 0; i <= 1024; i++) {
  COS_LUT[i] = Math.cos((Math.PI * i) / 1024);
}
const INV_SQRT_INT = new Float32Array(32);
for (let i = 1; i < 32; i++) {
  INV_SQRT_INT[i] = 1 / Math.sqrt(i);
}

export class SwipeNsdfPitchDetector {
  private readonly fftSize: number;
  private readonly halfM: number;
  private readonly fftRe: Float32Array;
  private readonly fftIm: Float32Array;
  private readonly sqrtMag: Float32Array;
  private readonly bitRev: Uint16Array;
  private readonly twiddleRe: Float32Array;
  private readonly twiddleIm: Float32Array;
  private readonly hannWin: Float32Array;
  private readonly localNsdf: Float32Array;
  private cachedWinN = 0;
  private coarseMidis = new Float32Array(0);
  private coarseFreqs = new Float32Array(0);
  private cachedGridMin = 0;
  private cachedGridMax = 0;

  private minFreq = 55;
  private maxFreq = 2100;
  private rmsGate = 0.0015;
  private clarityThreshold = 0.52;
  private swipeThreshold = 0.16;

  // Temporal continuity prior to stabilize borderline vibrato/bow changes
  private lastMidi = 0;
  private unvoicedFrames = 100;

  private readonly result: SwipeNsdfDetectionResult = {
    frequency: 0,
    clarity: 0,
    rms: 0
  };

  constructor(fftSize = 4096) {
    this.fftSize = fftSize;
    this.halfM = fftSize >> 1;
    this.fftRe = new Float32Array(fftSize);
    this.fftIm = new Float32Array(fftSize);
    this.sqrtMag = new Float32Array(this.halfM);
    this.bitRev = new Uint16Array(fftSize);
    this.twiddleRe = new Float32Array(fftSize - 1);
    this.twiddleIm = new Float32Array(fftSize - 1);
    this.hannWin = new Float32Array(fftSize);
    this.localNsdf = new Float32Array(512);

    // Precompute bit-reversal indices
    let logN = 0;
    while (1 << logN < fftSize) logN++;
    for (let i = 0; i < fftSize; i++) {
      let rev = 0;
      let v = i;
      for (let b = 0; b < logN; b++) {
        rev = (rev << 1) | (v & 1);
        v >>= 1;
      }
      this.bitRev[i] = rev;
    }

    // Precompute radix-2 twiddle factors for all stages
    for (let half = 1; half < fftSize; half <<= 1) {
      const len = half << 1;
      const angStep = (-2 * Math.PI) / len;
      const offset = half - 1;
      for (let j = 0; j < half; j++) {
        const ang = angStep * j;
        this.twiddleRe[offset + j] = Math.cos(ang);
        this.twiddleIm[offset + j] = Math.sin(ang);
      }
    }
  }

  public setConfig(options: {
    rmsGate?: number;
    clarityThreshold?: number;
    minFreq?: number;
    maxFreq?: number;
  }): void {
    if (options.rmsGate !== undefined) this.rmsGate = options.rmsGate;
    if (options.clarityThreshold !== undefined) {
      this.clarityThreshold = Math.max(0.35, Math.min(0.85, options.clarityThreshold));
    }
    if (options.minFreq !== undefined) this.minFreq = options.minFreq;
    if (options.maxFreq !== undefined) this.maxFreq = options.maxFreq;
  }

  public resetState(): void {
    this.lastMidi = 0;
    this.unvoicedFrames = 100;
  }

  private ensureHannWindow(N: number): void {
    if (this.cachedWinN === N) return;
    this.cachedWinN = N;
    if (N <= 1) {
      this.hannWin[0] = 1;
      return;
    }
    const step = (2 * Math.PI) / (N - 1);
    for (let i = 0; i < N; i++) {
      this.hannWin[i] = 0.5 - 0.5 * Math.cos(step * i);
    }
  }

  private computeFFT(): void {
    const n = this.fftSize;
    const re = this.fftRe;
    const im = this.fftIm;
    const bitRev = this.bitRev;

    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (i < j) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }

    const twRe = this.twiddleRe;
    const twIm = this.twiddleIm;
    for (let half = 1; half < n; half <<= 1) {
      const len = half << 1;
      const offset = half - 1;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < half; j++) {
          const wRe = twRe[offset + j];
          const wIm = twIm[offset + j];
          const idx1 = i + j;
          const idx2 = idx1 + half;
          const uRe = re[idx1];
          const uIm = im[idx1];
          const r2 = re[idx2];
          const i2 = im[idx2];
          const vRe = r2 * wRe - i2 * wIm;
          const vIm = r2 * wIm + i2 * wRe;
          re[idx1] = uRe + vRe;
          im[idx1] = uIm + vIm;
          re[idx2] = uRe - vRe;
          im[idx2] = uIm - vIm;
        }
      }
    }
  }

  /**
   * Evaluates SWIPE' prime-harmonic normalized inner product for candidate frequency `f` (Hz).
   */
  private scoreCandidate(f: number, sampleRate: number, totalEnergySq: number): number {
    const binHz = sampleRate / this.fftSize;
    const invF = 1 / f;
    const stepRatio = binHz * invF;
    const minBin = Math.max(1, Math.floor(0.35 / stepRatio));
    const maxBin = Math.min(this.halfM - 1, Math.ceil(20 / stepRatio));
    const sqrtMag = this.sqrtMag;

    let dot = 0;
    let normK = 0;
    let ratio = minBin * stepRatio;

    for (let b = minBin; b <= maxBin; b++, ratio += stepRatio) {
      const nearestInt = (ratio + 0.5) | 0;
      const dist = ratio >= nearestInt ? ratio - nearestInt : nearestInt - ratio;

      if (nearestInt >= 1 && nearestInt < 32 && IS_PRIME_OR_ONE[nearestInt] === 1 && dist < 0.25) {
        const c = COS_LUT[(dist * 2048 + 0.5) | 0];
        const weight = c * INV_SQRT_INT[nearestInt];
        dot += weight * sqrtMag[b];
        normK += weight * weight;
      } else if (ratio >= 0.35 && ratio <= 0.75) {
        const d = ratio > 0.5 ? 1 - ratio : ratio;
        const weight = 0.25 * COS_LUT[(d * 2048 + 0.5) | 0];
        dot += weight * sqrtMag[b];
        if (weight > 0) normK += weight * weight;
      } else if (nearestInt >= 1 && dist > 0.25) {
        const c = COS_LUT[(dist * 2048 + 0.5) | 0];
        const invSr = ratio < 32 ? INV_SQRT_INT[nearestInt] : 1 / Math.sqrt(ratio);
        const weight = 0.55 * c * invSr;
        dot += weight * sqrtMag[b];
        if (weight > 0) normK += weight * weight;
      }
    }

    const denom = Math.sqrt(normK * totalEnergySq);
    return denom > 1e-12 ? dot / denom : 0;
  }

  private ensureCoarseGrid(): void {
    if (this.cachedGridMin === this.minFreq && this.cachedGridMax === this.maxFreq) return;
    this.cachedGridMin = this.minFreq;
    this.cachedGridMax = this.maxFreq;
    const minMidi = 69 + 12 * Math.log2(this.minFreq / 440);
    const maxMidi = 69 + 12 * Math.log2(this.maxFreq / 440);
    const step = 0.3333;
    const count = Math.floor((maxMidi - minMidi) / step) + 1;
    this.coarseMidis = new Float32Array(count);
    this.coarseFreqs = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const m = minMidi + i * step;
      this.coarseMidis[i] = m;
      this.coarseFreqs[i] = 440 * Math.pow(2, (m - 69) / 12);
    }
  }

  /**
   * Stage 2: Computes zero-mean NSDF only within ±6% of Stage-1 frequency `approxFreq`
   * for sub-cent accuracy and unvoiced noise rejection.
   */
  private refineWithLocalNsdf(
    buffer: Float32Array,
    N: number,
    dcOffset: number,
    sampleRate: number,
    approxFreq: number
  ): { frequency: number; clarity: number } {
    const centerTau = sampleRate / approxFreq;
    let minT = Math.max(2, Math.floor(centerTau * 0.94));
    let maxT = Math.min(N - 3, Math.ceil(centerTau * 1.06));
    const span = maxT - minT + 3;
    if (minT >= maxT || span > this.localNsdf.length) {
      // Narrow fallback clamp if window is extreme
      const halfSpan = Math.min(200, Math.floor((this.localNsdf.length - 3) * 0.5));
      minT = Math.max(2, Math.round(centerTau) - halfSpan);
      maxT = Math.min(N - 3, Math.round(centerTau) + halfSpan);
      if (minT >= maxT) {
        return { frequency: approxFreq, clarity: 0.65 };
      }
    }

    const vals = this.localNsdf;
    let bestVal = -2;
    let bestTau = Math.round(centerTau);

    for (let t = minT - 1; t <= maxT + 1; t++) {
      let acf = 0;
      let div = 0;
      const limit = N - t;
      for (let i = 0; i < limit; i++) {
        const x0 = buffer[i] - dcOffset;
        const x1 = buffer[i + t] - dcOffset;
        acf += x0 * x1;
        div += x0 * x0 + x1 * x1;
      }
      const v = div > 1e-12 ? (2 * acf) / div : 0;
      vals[t - (minT - 1)] = v;
      if (t >= minT && t <= maxT && v > bestVal) {
        bestVal = v;
        bestTau = t;
      }
    }

    const idx = bestTau - (minT - 1);
    const y0 = vals[idx - 1];
    const y1 = vals[idx];
    const y2 = vals[idx + 1];
    const denom = 2 * y1 - y0 - y2;
    let refinedTau = bestTau;
    let refinedClarity = bestVal;

    if (Math.abs(denom) > 1e-9) {
      const delta = (0.5 * (y2 - y0)) / denom;
      if (delta > -1 && delta < 1) {
        refinedTau = bestTau + delta;
        refinedClarity = Math.min(1, y1 + 0.25 * (y2 - y0) * delta);
      }
    }

    return {
      frequency: sampleRate / refinedTau,
      clarity: Math.max(0, Math.min(1, refinedClarity))
    };
  }

  public detect(buffer: Float32Array, sampleRate: number): SwipeNsdfDetectionResult {
    const N = Math.min(buffer.length, this.fftSize);
    let sumSq = 0;
    let dcSum = 0;

    for (let i = 0; i < N; i++) {
      const s = buffer[i];
      sumSq += s * s;
      dcSum += s;
    }

    const rms = Math.sqrt(sumSq / N);
    this.result.rms = rms;

    if (rms < this.rmsGate) {
      this.unvoicedFrames++;
      if (this.unvoicedFrames > 4) {
        this.lastMidi = 0;
      }
      this.result.frequency = 0;
      this.result.clarity = 0;
      return this.result;
    }

    const dcOffset = dcSum / N;
    this.ensureHannWindow(N);

    const re = this.fftRe;
    const im = this.fftIm;
    const win = this.hannWin;
    for (let i = 0; i < N; i++) {
      re[i] = (buffer[i] - dcOffset) * win[i];
      im[i] = 0;
    }
    if (N < this.fftSize) {
      re.fill(0, N);
      im.fill(0, N);
    }

    this.computeFFT();

    const sqrtMag = this.sqrtMag;
    let totalEnergySq = 0;
    for (let b = 1; b < this.halfM; b++) {
      const m = Math.hypot(re[b], im[b]);
      sqrtMag[b] = m > 0 ? Math.sqrt(m) : 0;
      totalEnergySq += m;
    }

    if (totalEnergySq < 1e-12) {
      this.unvoicedFrames++;
      if (this.unvoicedFrames > 4) this.lastMidi = 0;
      this.result.frequency = 0;
      this.result.clarity = 0;
      return this.result;
    }

    // Coarse search across precomputed MIDI grid in 0.3333 semitone steps
    this.ensureCoarseGrid();
    const minMidi = 69 + 12 * Math.log2(this.minFreq / 440);
    const maxMidi = 69 + 12 * Math.log2(this.maxFreq / 440);
    const cMidis = this.coarseMidis;
    const cFreqs = this.coarseFreqs;
    let bestPriorScore = -999;
    let bestRawScore = -999;
    let bestMidi = 69;

    for (let i = 0; i < cMidis.length; i++) {
      const midi = cMidis[i];
      const rawScore = this.scoreCandidate(cFreqs[i], sampleRate, totalEnergySq);
      const prior =
        this.lastMidi > 0 && Math.abs(midi - this.lastMidi) < 1.0 ? 0.03 : 0;
      const totalScore = rawScore + prior;
      if (totalScore > bestPriorScore) {
        bestPriorScore = totalScore;
        bestRawScore = rawScore;
        bestMidi = midi;
      }
    }

    // Fine unbiased SWIPE' search around the coarse winner
    const fineStart = Math.max(minMidi, bestMidi - 0.35);
    const fineEnd = Math.min(maxMidi, bestMidi + 0.35);
    for (let m = fineStart; m <= fineEnd; m += 0.05) {
      const freq = 440 * Math.pow(2, (m - 69) / 12);
      const rawScore = this.scoreCandidate(freq, sampleRate, totalEnergySq);
      if (rawScore > bestRawScore) {
        bestRawScore = rawScore;
        bestMidi = m;
      }
    }

    if (bestRawScore < this.swipeThreshold) {
      this.unvoicedFrames++;
      if (this.unvoicedFrames > 4) this.lastMidi = 0;
      this.result.frequency = 0;
      this.result.clarity = Math.max(0, bestRawScore);
      return this.result;
    }

    // Stage 2: Sub-cent time-domain NSDF refinement + broadband noise gate confirmation
    const approxFreq = 440 * Math.pow(2, (bestMidi - 69) / 12);
    const refined = this.refineWithLocalNsdf(buffer, N, dcOffset, sampleRate, approxFreq);

    if (refined.clarity < this.clarityThreshold && bestRawScore <= 0.42) {
      this.unvoicedFrames++;
      if (this.unvoicedFrames > 4) this.lastMidi = 0;
      this.result.frequency = 0;
      this.result.clarity = refined.clarity;
      return this.result;
    }

    const finalFreq = refined.frequency;
    if (finalFreq < this.minFreq || finalFreq > this.maxFreq) {
      this.unvoicedFrames++;
      if (this.unvoicedFrames > 4) this.lastMidi = 0;
      this.result.frequency = 0;
      this.result.clarity = 0;
      return this.result;
    }

    this.unvoicedFrames = 0;
    this.lastMidi = 69 + 12 * Math.log2(finalFreq / 440);
    this.result.frequency = finalFreq;
    this.result.clarity = Math.min(1, Math.max(bestRawScore, refined.clarity));
    return this.result;
  }
}
