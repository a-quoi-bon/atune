import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findEsbuild, loadTypeScript } from './build.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const testTmpDir = join(rootDir, 'dist', 'test-cjs');
const require = createRequire(import.meta.url);

mkdirSync(testTmpDir, { recursive: true });
writeFileSync(join(testTmpDir, 'package.json'), '{"type":"commonjs"}', 'utf8');

const AUDIO_MODULES = ['temperament.ts', 'mpmPitchDetector.ts', 'swipeNsdfDetector.ts', 'ringBuffer.ts'];
const esbuildBin = findEsbuild();

if (esbuildBin) {
  for (const file of AUDIO_MODULES) {
    execFileSync(
      esbuildBin,
      [
        join(rootDir, 'src', 'audio', file),
        '--bundle',
        '--format=cjs',
        '--target=es2022',
        `--outfile=${join(testTmpDir, file.replace(/\.ts$/, '.js'))}`
      ],
      { cwd: rootDir, stdio: 'inherit' }
    );
  }
} else {
  const ts = loadTypeScript();
  for (const file of AUDIO_MODULES) {
    const src = readFileSync(join(rootDir, 'src', 'audio', file), 'utf8');
    const out = ts.transpileModule(src, {
      fileName: file,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true
      }
    });
    writeFileSync(join(testTmpDir, file.replace(/\.ts$/, '.js')), out.outputText, 'utf8');
  }
}

const { MpmPitchDetector } = require(join(testTmpDir, 'mpmPitchDetector.js'));
const { SwipeNsdfPitchDetector } = require(join(testTmpDir, 'swipeNsdfDetector.js'));
const { PitchRingBuffer } = require(join(testTmpDir, 'ringBuffer.js'));
const {
  evaluatePitchZeroAlloc,
  freqToMidiFloat,
  getTemperamentCentsOffset
} = require(join(testTmpDir, 'temperament.js'));

console.log('--- 1. Testing MPM Pitch Detector Accuracy & Speed ---');
const detector = new MpmPitchDetector(2048);
const sampleRate = 44100;
const testFreqs = [110.0, 220.0, 261.63, 440.0, 550.0, 659.25, 873.27];
const buf = new Float32Array(1024);

for (const targetFreq of testFreqs) {
  detector.resetState();
  const omega = (2 * Math.PI * targetFreq) / sampleRate;
  for (let i = 0; i < buf.length; i++) {
    buf[i] =
      0.3 *
      (0.75 * Math.sin(i * omega) +
        0.2 * Math.sin(2 * i * omega + 0.2) +
        0.08 * Math.sin(3 * i * omega + 0.5));
  }
  const t0 = performance.now();
  const res = detector.detect(buf, sampleRate);
  const elapsedMs = performance.now() - t0;

  const centsErr = 1200 * Math.log2(res.frequency / targetFreq);
  console.log(
    `  Target: ${targetFreq.toFixed(2)}Hz -> Detected: ${res.frequency.toFixed(2)}Hz (err: ${centsErr.toFixed(2)} cents, clarity: ${res.clarity.toFixed(3)}, time: ${elapsedMs.toFixed(2)}ms)`
  );
  assert.ok(Math.abs(centsErr) < 2.0, `Expected < 2 cents error for ${targetFreq}Hz`);
  assert.ok(res.clarity > 0.9, 'Expected high clarity for harmonic signal');
}

console.log('--- 2. Testing Just Intonation vs 12-TET Evaluation ---');
const cSharpJustMidi = freqToMidiFloat(550.0, 440.0);
const justEval = evaluatePitchZeroAlloc(cSharpJustMidi, 440.0, 'just', 9);
console.log(
  `  550.0Hz in A-Major Just Intonation: nearest=${justEval.nearestMidiInt}, centsFromTarget=${justEval.centsFromTarget.toFixed(2)}¢, centsFromEqual=${justEval.centsFromEqual.toFixed(2)}¢`
);
assert.equal(justEval.nearestMidiInt, 73); // C#5
assert.ok(Math.abs(justEval.centsFromTarget) < 0.05, '550Hz must be 0.0 cents in A-Major Just Intonation');
assert.ok(Math.abs(justEval.centsFromEqual - -13.686) < 0.05);

const pythOffset = getTemperamentCentsOffset(73, 'pythagorean', 9);
assert.ok(Math.abs(pythOffset - 7.82) < 0.05, 'Pythagorean Major 3rd should be +7.82 cents');

console.log('--- 3. Testing Zero-Allocation RingBuffer & Vibrato Telemetry ---');
const rb = new PitchRingBuffer(4096);
const vibRateHz = 5.8;
const vibAmpCents = 15;
let now = 1000;
for (let f = 0; f < 90; f++) {
  const tSec = f / 60;
  now = 1000 + tSec * 1000;
  const cents = vibAmpCents * Math.sin(2 * Math.PI * vibRateHz * tSec);
  const freq = 440 * Math.pow(2, cents / 1200);
  rb.pushSample(now, freq, 0.97, 0.25, 440, 'just', 9, 0.15);
}

console.log(
  `  Vibrato Telemetry -> Mean Center: ${rb.liveStats.avgCentsOnNote.toFixed(2)}¢, Rate: ${rb.liveStats.vibratoRateHz.toFixed(2)}Hz, Width: ${rb.liveStats.vibratoWidthCents.toFixed(1)}¢`
);
assert.ok(Math.abs(rb.liveStats.avgCentsOnNote) < 2.5, 'Vibrato pitch center should average near 0 cents');
assert.ok(
  Math.abs(rb.liveStats.vibratoRateHz - vibRateHz) < 0.9,
  `Detected vibrato rate (${rb.liveStats.vibratoRateHz.toFixed(2)}Hz) should be close to ${vibRateHz}Hz`
);

console.log('--- 4. Testing MPM Harmonic Disambiguation & RingBuffer Hysteresis ---');
detector.resetState();
const f0 = 440.0;
const w0 = (2 * Math.PI * f0) / sampleRate;
for (let i = 0; i < buf.length; i++) {
  buf[i] =
    0.25 *
    (0.28 * Math.sin(i * w0) +
      0.85 * Math.sin(2 * i * w0) +
      0.22 * Math.sin(3 * i * w0));
}
const resWeakF0 = detector.detect(buf, sampleRate);
console.log(
  `  A4 (440Hz) with 3x dominant 880Hz harmonic -> Detected: ${resWeakF0.frequency.toFixed(2)}Hz`
);
assert.ok(Math.abs(resWeakF0.frequency - 440.0) < 2.0);

const rbOct = new PitchRingBuffer(1024);
for (let f = 0; f < 30; f++) {
  const testF = f >= 15 && f <= 17 ? 880.0 : 440.0;
  rbOct.pushSample(2000 + f * 16, testF, 0.95, 0.22, 440, 'just', 9, 0.35);
  assert.equal(rbOct.liveStats.nearestMidi, 69);
}
console.log('  RingBuffer Octave Hysteresis -> 0 false jumps across transient 880Hz flares!');

console.log("--- 5. Testing SWIPE' + Local NSDF Dual-Stage Detector (48kHz / 2048) ---");
const swipe = new SwipeNsdfPitchDetector(4096);
const sr48 = 48000;
const buf2048 = new Float32Array(2048);

function fillHarmonicSignal(f0Hz, harmonics, noiseAmp = 0, subSympAmp = 0) {
  for (let i = 0; i < buf2048.length; i++) {
    const t = i / sr48;
    let s = 0;
    for (let h = 0; h < harmonics.length; h++) {
      const freq = (h + 1) * f0Hz;
      if (freq < sr48 * 0.45) {
        s += harmonics[h] * Math.sin(2 * Math.PI * freq * t + h * 0.7);
      }
    }
    if (subSympAmp > 0) {
      s += subSympAmp * Math.sin(2 * Math.PI * (f0Hz * 0.5) * t + 0.4);
    }
    if (noiseAmp > 0) {
      const rnd = Math.sin(i * 12.9898 + 1.23) * 43758.5453;
      s += noiseAmp * ((rnd - Math.floor(rnd)) * 2 - 1);
    }
    buf2048[i] = s * 0.25;
  }
}

let swipeTimeSum = 0;
let swipeCount = 0;
const steadyCases = [
  { f: 82.41, h: [0.8, 0.5, 0.35, 0.2, 0.12] },
  { f: 110.0, h: [0.8, 0.5, 0.35, 0.2, 0.12] },
  { f: 261.63, h: [0.8, 0.5, 0.35, 0.2, 0.12] },
  { f: 440.0, h: [1.0] },
  { f: 873.27, h: [0.8, 0.4, 0.2] },
  { f: 880.0, h: [1.0] },
  { f: 1318.51, h: [0.8, 0.4, 0.2] }
];
for (const tc of steadyCases) {
  swipe.resetState();
  fillHarmonicSignal(tc.f, tc.h, 0.01);
  const t0 = performance.now();
  const r = swipe.detect(buf2048, sr48);
  const dt = performance.now() - t0;
  swipeTimeSum += dt;
  swipeCount++;
  const errCents = 1200 * Math.log2(r.frequency / tc.f);
  console.log(`  SWIPE'+NSDF ${tc.f.toFixed(2)}Hz -> ${r.frequency.toFixed(2)}Hz (err: ${errCents.toFixed(2)}¢, time: ${dt.toFixed(2)}ms)`);
  assert.ok(Math.abs(errCents) < 0.5, `Expected < 0.5 cents error for ${tc.f}Hz, got ${errCents.toFixed(2)}¢`);
}

// 5b. Missing fundamental + weak 3rd harmonic at 440Hz
swipe.resetState();
fillHarmonicSignal(440.0, [0.02, 1.0, 0.03, 0.5, 0.45, 0.25, 0.2], 0.03);
let resS = swipe.detect(buf2048, sr48);
console.log(`  Missing f0 + weak 3f0 (440Hz) -> ${resS.frequency.toFixed(2)}Hz`);
assert.ok(Math.abs(1200 * Math.log2(resS.frequency / 440.0)) < 1.0, `Expected 440Hz, got ${resS.frequency}`);

// 5c. Formant-boosted 2nd harmonic (440Hz)
swipe.resetState();
fillHarmonicSignal(440.0, [0.12, 1.0, 0.10, 0.30, 0.18], 0.04);
resS = swipe.detect(buf2048, sr48);
console.log(`  Formant-boosted 2f0 (440Hz) -> ${resS.frequency.toFixed(2)}Hz`);
assert.ok(Math.abs(1200 * Math.log2(resS.frequency / 440.0)) < 1.0, `Expected 440Hz, got ${resS.frequency}`);

// 5d. Dominant 3rd harmonic (293.66Hz D4)
swipe.resetState();
fillHarmonicSignal(293.66, [0.10, 0.15, 1.0, 0.40, 0.35], 0.03);
resS = swipe.detect(buf2048, sr48);
console.log(`  Dominant 3f0 (293.66Hz) -> ${resS.frequency.toFixed(2)}Hz`);
assert.ok(Math.abs(1200 * Math.log2(resS.frequency / 293.66)) < 1.0, `Expected 293.66Hz, got ${resS.frequency}`);

// 5e. High A5 (880Hz) with 20% sympathetic open-string A4 (440Hz) resonance
swipe.resetState();
fillHarmonicSignal(880.0, [0.85, 0.45, 0.28, 0.15], 0.03, 0.20);
resS = swipe.detect(buf2048, sr48);
console.log(`  A5 (880Hz) + 20% sympathetic A4 -> ${resS.frequency.toFixed(2)}Hz`);
assert.ok(Math.abs(1200 * Math.log2(resS.frequency / 880.0)) < 5.0, `Must stay on A5 880Hz, got ${resS.frequency}`);

// 5f. Pure broadband noise above rmsGate -> rejected
swipe.resetState();
for (let i = 0; i < buf2048.length; i++) {
  const rnd = Math.sin(i * 12.9898 + 4.56) * 43758.5453;
  buf2048[i] = 0.05 * ((rnd - Math.floor(rnd)) * 2 - 1);
}
resS = swipe.detect(buf2048, sr48);
console.log(`  Broadband noise rejection -> freq=${resS.frequency}`);
assert.equal(resS.frequency, 0, 'Broadband noise must be rejected');

// 5g. Bidirectional melodic leap A4 -> A5 -> A4
swipe.resetState();
for (let f = 0; f < 10; f++) {
  fillHarmonicSignal(440.0, [0.20, 0.85, 0.25, 0.20, 0.18], 0.03);
  const r = swipe.detect(buf2048, sr48);
  assert.ok(Math.abs(1200 * Math.log2(r.frequency / 440.0)) < 5.0, `Leap phase 1 frame ${f}: got ${r.frequency}`);
}
for (let f = 0; f < 10; f++) {
  fillHarmonicSignal(880.0, [0.80, 0.40, 0.25, 0.15], 0.03, 0.12);
  const r = swipe.detect(buf2048, sr48);
  assert.ok(Math.abs(1200 * Math.log2(r.frequency / 880.0)) < 5.0, `Leap phase 2 frame ${f}: got ${r.frequency}`);
}
for (let f = 0; f < 10; f++) {
  fillHarmonicSignal(440.0, [0.20, 0.85, 0.25, 0.20, 0.18], 0.03);
  const r = swipe.detect(buf2048, sr48);
  assert.ok(Math.abs(1200 * Math.log2(r.frequency / 440.0)) < 5.0, `Leap phase 3 frame ${f}: got ${r.frequency}`);
}
console.log(`  Bidirectional A4 -> A5 -> A4 leap passed (avg steady frame time: ${(swipeTimeSum / swipeCount).toFixed(2)}ms)!`);

rmSync(testTmpDir, { recursive: true, force: true });
console.log('All ATune Core Engine tests passed!');
