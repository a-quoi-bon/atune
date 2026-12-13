/**
 * ATune Studio — Zero-Allocation McLeod Pitch Method (MPM) Pitch Detector
 * with Harmonic / Octave Disambiguation (Odd-Harmonic Energy & Sub-Octave NSDF Verification).
 *
 * Prevents A4 <-> A5 (f0 <-> 2f0) octave jumping when the 2nd or 3rd harmonic is stronger
 * than the fundamental on bowed strings, vocals, guitar, or small microphones.
 */

export interface MpmDetectionResult {
  frequency: number; // Hz (0 if unvoiced/below threshold)
  clarity: number;   // 0.0 .. 1.0 (NSDF peak correlation confidence)
  rms: number;       // 0.0 .. 1.0 (Root Mean Square signal amplitude)
}

export class MpmPitchDetector {
  private readonly bufferSize: number;
  private readonly nsdf: Float32Array;
  private readonly maxPositions: Int32Array;
  private minFreq = 50;   // G1 (~49Hz)
  private maxFreq = 2100; // C7 (~2093Hz)
  private cutoff = 0.93;  // Higher MPM cutoff prevents premature lock on 2nd harmonic (tau/2)
  private clarityThreshold = 0.62;
  private rmsGate = 0.0015;

  // Temporal continuity tracking to prevent borderline octave oscillation
  private lastValidTau = 0;
  private unvoicedFrames = 100;

  private readonly result: MpmDetectionResult = {
    frequency: 0,
    clarity: 0,
    rms: 0
  };

  constructor(bufferSize = 2048) {
    this.bufferSize = bufferSize;
    this.nsdf = new Float32Array(bufferSize);
    this.maxPositions = new Int32Array(256);
  }

  public setConfig(options: {
    rmsGate?: number;
    clarityThreshold?: number;
    minFreq?: number;
    maxFreq?: number;
  }): void {
    if (options.rmsGate !== undefined) this.rmsGate = options.rmsGate;
    if (options.clarityThreshold !== undefined) this.clarityThreshold = options.clarityThreshold;
    if (options.minFreq !== undefined) this.minFreq = options.minFreq;
    if (options.maxFreq !== undefined) this.maxFreq = options.maxFreq;
  }

  public resetState(): void {
    this.lastValidTau = 0;
    this.unvoicedFrames = 100;
  }

  /**
   * Computes parabolically interpolated NSDF peak height around an integer lag `tau`.
   */
  private getInterpolatedPeakHeight(tau: number, maxTau: number): number {
    const y1 = this.nsdf[tau];
    if (tau <= 1 || tau >= maxTau) return y1;
    const y0 = this.nsdf[tau - 1];
    const y2 = this.nsdf[tau + 1];
    const denom = 2 * y1 - y0 - y2;
    if (Math.abs(denom) <= 1e-9) return y1;
    const delta = (0.5 * (y2 - y0)) / denom;
    if (delta <= -1 || delta >= 1) return y1;
    return Math.min(1, y1 + 0.25 * (y2 - y0) * delta);
  }

  /**
   * Computes Hann-windowed normalized spectral magnitude at a specific target frequency (Hz)
   * using zero-allocation Goertzel / DFT projection over [0..N).
   */
  private probeFrequencyMagnitude(
    buffer: Float32Array,
    N: number,
    dcOffset: number,
    freqHz: number,
    sampleRate: number
  ): number {
    if (freqHz <= 0 || freqHz >= sampleRate * 0.48 || N < 2) return 0;
    const omega = (2 * Math.PI * freqHz) / sampleRate;
    const coeff = 2 * Math.cos(omega);
    const winStep = (2 * Math.PI) / (N - 1);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < N; i++) {
      const w = 0.5 * (1 - Math.cos(winStep * i));
      const x = (buffer[i] - dcOffset) * w;
      const s0 = x + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
    return (2 * Math.sqrt(Math.max(0, power))) / N;
  }

  /**
   * Finds the highest NSDF value and its integer lag within [tauLow .. tauHigh].
   */
  private findLocalPeakInWindow(tauLow: number, tauHigh: number, maxTau: number): number {
    const start = Math.max(2, Math.floor(tauLow));
    const end = Math.min(maxTau, Math.ceil(tauHigh));
    if (start > end) return -1;
    let bestTau = -1;
    let bestVal = -1;
    const nsdf = this.nsdf;
    for (let t = start; t <= end; t++) {
      if (nsdf[t] > bestVal) {
        bestVal = nsdf[t];
        bestTau = t;
      }
    }
    // Ensure it's a positive correlation region
    return bestVal > 0 ? bestTau : -1;
  }

  /**
   * Detects fundamental frequency (F0) from a time-domain PCM frame without allocating memory.
   */
  public detect(buffer: Float32Array, sampleRate: number): MpmDetectionResult {
    const N = Math.min(buffer.length, this.bufferSize);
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
        this.lastValidTau = 0;
      }
      this.result.frequency = 0;
      this.result.clarity = 0;
      return this.result;
    }

    const dcOffset = dcSum / N;
    const minTau = Math.max(2, Math.floor(sampleRate / this.maxFreq));
    const maxTau = Math.min(N - 3, Math.ceil(sampleRate / this.minFreq));

    const nsdf = this.nsdf;
    nsdf.fill(0, 0, maxTau + 2);

    // Compute Normalized Square Difference Function (NSDF)
    const tauStart = Math.max(1, minTau - 1);
    const tauEnd = Math.min(N - 1, maxTau + 1);

    for (let tau = tauStart; tau <= tauEnd; tau++) {
      let acf = 0;
      let div = 0;
      const limit = N - tau;
      for (let i = 0; i < limit; i++) {
        const x0 = buffer[i] - dcOffset;
        const x1 = buffer[i + tau] - dcOffset;
        acf += x0 * x1;
        div += x0 * x0 + x1 * x1;
      }
      nsdf[tau] = div > 1e-12 ? (2 * acf) / div : 0;
    }

    // Find local maxima between positive zero crossings of NSDF
    let peakCount = 0;
    let pos = minTau;

    while (pos < maxTau && nsdf[pos] > 0) {
      pos++;
    }
    while (pos < maxTau && nsdf[pos] <= 0) {
      pos++;
    }

    let curMaxPos = 0;
    let highestAmplitude = -1;

    while (pos < maxTau) {
      if (nsdf[pos] > 0) {
        if (curMaxPos === 0 || nsdf[pos] > nsdf[curMaxPos]) {
          curMaxPos = pos;
        }
      } else if (curMaxPos > 0) {
        if (peakCount < this.maxPositions.length) {
          this.maxPositions[peakCount++] = curMaxPos;
          if (nsdf[curMaxPos] > highestAmplitude) {
            highestAmplitude = nsdf[curMaxPos];
          }
        }
        curMaxPos = 0;
      }
      pos++;
    }

    if (curMaxPos > 0 && peakCount < this.maxPositions.length) {
      this.maxPositions[peakCount++] = curMaxPos;
      if (nsdf[curMaxPos] > highestAmplitude) {
        highestAmplitude = nsdf[curMaxPos];
      }
    }

    if (peakCount === 0 || highestAmplitude < this.clarityThreshold) {
      this.unvoicedFrames++;
      if (this.unvoicedFrames > 4) {
        this.lastValidTau = 0;
      }
      this.result.frequency = 0;
      this.result.clarity = Math.max(0, highestAmplitude);
      return this.result;
    }

    // Step 1: Initial MPM first-peak selection using strict 0.93 cutoff
    const threshold = this.cutoff * highestAmplitude;
    let chosenTau = this.maxPositions[0];
    for (let i = 0; i < peakCount; i++) {
      const candidateTau = this.maxPositions[i];
      if (nsdf[candidateTau] >= threshold) {
        chosenTau = candidateTau;
        break;
      }
    }

    // Step 2: Sub-Octave / Fundamental Disambiguation (Prevents A4 <-> A5 octave jumps!)
    // Check if 2 * chosenTau (one octave lower) is actually the true fundamental period T0.
    const doubleTauPeak = this.findLocalPeakInWindow(
      chosenTau * 1.92,
      chosenTau * 2.08,
      maxTau
    );

    if (doubleTauPeak > 0) {
      const valHalf = this.getInterpolatedPeakHeight(chosenTau, maxTau);
      const valFull = this.getInterpolatedPeakHeight(doubleTauPeak, maxTau);

      // Case A: In NSDF, if lag 2*tau has a noticeably higher interpolated correlation than lag tau,
      // it mathematically proves the presence of odd harmonics of f/2 (1f0, 3f0, 5f0)
      // that were out-of-phase at lag tau and came into phase at lag 2*tau!
      const nsdfMargin = valFull - valHalf;

      // Case B: Direct spectral probe of odd harmonics (1/2 * f_candidate and 3/2 * f_candidate)
      // when enough cycles (>= 4.5) of the sub-octave fit in the window so main lobes stay separate.
      const hasSpectralRes = N >= 4.5 * doubleTauPeak;
      let oddToEvenRatio = 0;
      if (hasSpectralRes) {
        const candFreq = sampleRate / chosenTau;
        const ampCand = this.probeFrequencyMagnitude(buffer, N, dcOffset, candFreq, sampleRate);
        const ampSub1 = this.probeFrequencyMagnitude(buffer, N, dcOffset, candFreq * 0.5, sampleRate);
        const ampSub3 = this.probeFrequencyMagnitude(buffer, N, dcOffset, candFreq * 1.5, sampleRate);
        const oddHarmonicEnergy = Math.hypot(ampSub1, ampSub3);
        oddToEvenRatio = ampCand > 1e-7 ? oddHarmonicEnergy / ampCand : 0;
      }

      // Case C: Were we already tracking the lower octave (doubleTauPeak) on the previous frame?
      const wasAtLowerOctave =
        this.lastValidTau > 0 &&
        Math.abs(doubleTauPeak - this.lastValidTau) / this.lastValidTau < 0.065;

      if (
        nsdfMargin > 0.020 ||
        (hasSpectralRes && valFull >= this.clarityThreshold && oddToEvenRatio > 0.14) ||
        (wasAtLowerOctave &&
          valFull >= this.clarityThreshold &&
          nsdfMargin > -0.015 &&
          (!hasSpectralRes || oddToEvenRatio > 0.07))
      ) {
        chosenTau = doubleTauPeak;
      }
    }

    // Also check if 3 * chosenTau (3rd harmonic twelfth jump, e.g., E5 instead of A3) is the true fundamental
    const tripleTauPeak = this.findLocalPeakInWindow(
      chosenTau * 2.90,
      chosenTau * 3.10,
      maxTau
    );
    if (tripleTauPeak > 0) {
      const valThird = this.getInterpolatedPeakHeight(chosenTau, maxTau);
      const valFull3 = this.getInterpolatedPeakHeight(tripleTauPeak, maxTau);
      if (valFull3 > valThird + 0.022) {
        chosenTau = tripleTauPeak;
      }
    }

    // Step 3: Reverse check — what if chosenTau is 2 * lastValidTau (a false subharmonic drop from A5 to A4)?
    if (
      this.lastValidTau > 0 &&
      Math.abs(chosenTau - 2 * this.lastValidTau) / (2 * this.lastValidTau) < 0.065
    ) {
      const halfTauPeak = this.findLocalPeakInWindow(
        chosenTau * 0.48,
        chosenTau * 0.52,
        maxTau
      );
      if (halfTauPeak > 0 && nsdf[halfTauPeak] >= this.clarityThreshold) {
        const valUpper = this.getInterpolatedPeakHeight(halfTauPeak, maxTau);
        const valLower = this.getInterpolatedPeakHeight(chosenTau, maxTau);
        const hasSpectralRes = N >= 4.5 * chosenTau;
        let oddRatio = 0;
        if (hasSpectralRes) {
          const upperFreq = sampleRate / halfTauPeak;
          const ampUpper = this.probeFrequencyMagnitude(buffer, N, dcOffset, upperFreq, sampleRate);
          const ampSub1 = this.probeFrequencyMagnitude(buffer, N, dcOffset, upperFreq * 0.5, sampleRate);
          const ampSub3 = this.probeFrequencyMagnitude(buffer, N, dcOffset, upperFreq * 1.5, sampleRate);
          oddRatio = ampUpper > 1e-7 ? Math.hypot(ampSub1, ampSub3) / ampUpper : 0;
        }

        // If there are NO real odd harmonics of the lower octave, stay locked on the upper octave (A5)!
        if (valLower - valUpper < 0.020 && (!hasSpectralRes || oddRatio < 0.14)) {
          chosenTau = halfTauPeak;
        }
      }
    }

    // Step 4: Parabolic interpolation around chosenTau for sub-sample precision
    const y0 = nsdf[chosenTau - 1];
    const y1 = nsdf[chosenTau];
    const y2 = nsdf[chosenTau + 1];
    const denom = 2 * y1 - y0 - y2;
    let refinedTau = chosenTau;
    let refinedClarity = y1;

    if (Math.abs(denom) > 1e-9) {
      const delta = (0.5 * (y2 - y0)) / denom;
      if (delta > -1 && delta < 1) {
        refinedTau = chosenTau + delta;
        refinedClarity = Math.min(1, y1 + 0.25 * (y2 - y0) * delta);
      }
    }

    const frequency = sampleRate / refinedTau;
    if (
      frequency < this.minFreq ||
      frequency > this.maxFreq ||
      refinedClarity < this.clarityThreshold
    ) {
      this.unvoicedFrames++;
      if (this.unvoicedFrames > 4) {
        this.lastValidTau = 0;
      }
      this.result.frequency = 0;
      this.result.clarity = Math.max(0, refinedClarity);
      return this.result;
    }

    this.unvoicedFrames = 0;
    this.lastValidTau = refinedTau;
    this.result.frequency = frequency;
    this.result.clarity = Math.min(1, Math.max(0, refinedClarity));
    return this.result;
  }
}
