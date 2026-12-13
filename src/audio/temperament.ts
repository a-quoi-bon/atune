/**
 * ATune Studio — Multi-Temperament & Music Theory Engine
 * Supports:
 *  - 12-TET (Equal Temperament / 十二平均律)
 *  - 5-Limit Just Intonation (纯律, relative to selectable Tonic)
 *  - 3-Limit Pythagorean Intonation (五度相生律, relative to selectable Tonic)
 *  - Adjustable A4 Reference Frequency (415Hz - 466Hz)
 */

export type TemperamentType = 'equal' | 'just' | 'pythagorean';
export type NoteNamingMode = 'letter' | 'solfege';
export type InstrumentPreset = 'violin' | 'viola' | 'cello' | 'voice' | 'guitar';

export const NOTE_NAMES_SHARP = [
  'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'
] as const;

export const NOTE_NAMES_FLAT = [
  'C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'
] as const;

export const NOTE_NAMES_SOLFEGE = [
  'Do', 'Di', 'Re', 'Ri', 'Mi', 'Fa', 'Fi', 'Sol', 'Si', 'La', 'Li', 'Ti'
] as const;

export const IS_BLACK_KEY = [
  false, true, false, true, false, false, true, false, true, false, true, false
] as const;

/**
 * Cent offsets from 12-TET for each scale degree (0..11 semitones above tonic)
 * Just Intonation (5-limit symmetric scale):
 *  0: 1/1      =   0.00 cents
 *  1: 16/15    = +11.73 cents
 *  2: 9/8      =  +3.91 cents
 *  3: 6/5      = +15.64 cents
 *  4: 5/4      = -13.69 cents (Pure Major 3rd!)
 *  5: 4/3      =  -1.96 cents (Pure 4th)
 *  6: 45/32    =  -9.78 cents (Just Tritone)
 *  7: 3/2      =  +1.96 cents (Pure 5th!)
 *  8: 8/5      = +13.69 cents (Pure Minor 6th)
 *  9: 5/3      = -15.64 cents (Pure Major 6th!)
 * 10: 9/5      = +17.60 cents (Just Minor 7th)
 * 11: 15/8     = -11.73 cents (Pure Leading Tone / Major 7th)
 */
export const JUST_CENTS_OFFSET: ReadonlyArray<number> = [
  0.0,
  11.7313,
  3.9100,
  15.6413,
  -13.6863,
  -1.9550,
  -9.7763,
  1.9550,
  13.6863,
  -15.6413,
  17.5963,
  -11.7313
];

export const JUST_RATIOS_LABEL: ReadonlyArray<string> = [
  '1:1', '16:15', '9:8', '6:5', '5:4', '4:3', '45:32', '3:2', '8:5', '5:3', '9:5', '15:8'
];

/**
 * Pythagorean Intonation (3-limit pure fifths stack):
 *  0: 1/1       =   0.00 cents
 *  1: 256/243   =  -9.78 cents (Pythagorean minor 2nd - tight half step)
 *  2: 9/8       =  +3.91 cents
 *  3: 32/27     =  -5.87 cents
 *  4: 81/64     =  +7.82 cents (Bright melodic major 3rd)
 *  5: 4/3       =  -1.96 cents
 *  6: 729/512   = +11.73 cents
 *  7: 3/2       =  +1.96 cents
 *  8: 128/81    =  -7.82 cents
 *  9: 27/16     =  +5.87 cents
 * 10: 16/9      =  -3.91 cents
 * 11: 243/128   =  +9.78 cents (Expressive high leading tone!)
 */
export const PYTHAGOREAN_CENTS_OFFSET: ReadonlyArray<number> = [
  0.0,
  -9.7763,
  3.9100,
  -5.8650,
  7.8200,
  -1.9550,
  11.7300,
  1.9550,
  -7.8200,
  5.8650,
  -3.9100,
  9.7750
];

export const PYTHAGOREAN_RATIOS_LABEL: ReadonlyArray<string> = [
  '1:1', '256:243', '9:8', '32:27', '81:64', '4:3', '729:512', '3:2', '128:81', '27:16', '16:9', '243:128'
];

export const DEGREE_INTERVAL_NAMES: ReadonlyArray<string> = [
  '主音 (I)',
  '小二度 (m2)',
  '大二度 (M2)',
  '小三度 (m3)',
  '大三度 (M3)',
  '纯四度 (P4)',
  '增四/减五 (TT)',
  '纯五度 (P5)',
  '小六度 (m6)',
  '大六度 (M6)',
  '小七度 (m7)',
  '大七度 (M7)'
];

export interface InstrumentInfo {
  id: InstrumentPreset;
  label: string;
  defaultCenterMidi: number; // e.g., 69 for Violin (A4)
  defaultSpanSemitones: number; // e.g., 20
  openStrings: ReadonlyArray<{ midi: number; label: string }>;
}

export const INSTRUMENT_PRESETS: Record<InstrumentPreset, InstrumentInfo> = {
  violin: {
    id: 'violin',
    label: '小提琴 (Violin)',
    defaultCenterMidi: 69, // A4
    defaultSpanSemitones: 20,
    openStrings: [
      { midi: 55, label: 'G弦' },
      { midi: 62, label: 'D弦' },
      { midi: 69, label: 'A弦' },
      { midi: 76, label: 'E弦' }
    ]
  },
  viola: {
    id: 'viola',
    label: '中提琴 (Viola)',
    defaultCenterMidi: 62, // D4
    defaultSpanSemitones: 20,
    openStrings: [
      { midi: 48, label: 'C弦' },
      { midi: 55, label: 'G弦' },
      { midi: 62, label: 'D弦' },
      { midi: 69, label: 'A弦' }
    ]
  },
  cello: {
    id: 'cello',
    label: '大提琴 (Cello)',
    defaultCenterMidi: 50, // D3
    defaultSpanSemitones: 20,
    openStrings: [
      { midi: 36, label: 'C弦' },
      { midi: 43, label: 'G弦' },
      { midi: 50, label: 'D弦' },
      { midi: 57, label: 'A弦' }
    ]
  },
  voice: {
    id: 'voice',
    label: '声乐/合唱 (Vocal)',
    defaultCenterMidi: 60, // C4
    defaultSpanSemitones: 18,
    openStrings: [
      { midi: 48, label: 'C3' },
      { midi: 60, label: '中央C' },
      { midi: 72, label: 'C5' }
    ]
  },
  guitar: {
    id: 'guitar',
    label: '吉他 (Guitar)',
    defaultCenterMidi: 55, // G3
    defaultSpanSemitones: 22,
    openStrings: [
      { midi: 40, label: '6E' },
      { midi: 45, label: '5A' },
      { midi: 50, label: '4D' },
      { midi: 55, label: '3G' },
      { midi: 59, label: '2B' },
      { midi: 64, label: '1E' }
    ]
  }
};

/**
 * Returns the cent offset (relative to 12-TET) for a given MIDI note integer
 * under the chosen temperament and tonic (0 = C, 9 = A, etc.).
 *
 * Notice: In Just/Pythagorean temperament, if the Tonic is e.g. D (pitchClass=2),
 * do we anchor the Tonic to 12-TET from A4, or anchor A to A4?
 * Standard orchestral/Intonia convention:
 * - A4 is always the physical tuning fork reference (e.g., 440Hz or 442Hz).
 * - If Tonic is A (9), A is 0.0¢ offset; D is -1.96¢ (pure 5th below A), E is +1.96¢ (pure 5th above A).
 * - For any Tonic T, we anchor the Tonic's 12-TET pitch (or open string anchor) and apply the scale degree ratios from T!
 */
export function getTemperamentCentsOffset(
  midiInt: number,
  temperament: TemperamentType,
  tonicPitchClass: number
): number {
  if (temperament === 'equal') {
    return 0;
  }
  const pitchClass = ((midiInt % 12) + 12) % 12;
  const degree = ((pitchClass - tonicPitchClass) % 12 + 12) % 12;
  if (temperament === 'just') {
    return JUST_CENTS_OFFSET[degree];
  }
  return PYTHAGOREAN_CENTS_OFFSET[degree];
}

export function getTemperamentRatioLabel(
  midiInt: number,
  temperament: TemperamentType,
  tonicPitchClass: number
): string {
  const pitchClass = ((midiInt % 12) + 12) % 12;
  const degree = ((pitchClass - tonicPitchClass) % 12 + 12) % 12;
  if (temperament === 'equal') {
    return '12-TET';
  }
  if (temperament === 'just') {
    return JUST_RATIOS_LABEL[degree];
  }
  return PYTHAGOREAN_RATIOS_LABEL[degree];
}

/**
 * Converts frequency (Hz) to continuous 12-TET float MIDI number relative to reference A4.
 * MIDI 69 = referenceA4 (e.g., 440 Hz).
 */
export function freqToMidiFloat(freq: number, referenceA4: number): number {
  if (freq <= 0) return 0;
  return 69 + 12 * Math.log2(freq / referenceA4);
}

/**
 * Converts continuous float MIDI number to frequency (Hz) relative to reference A4.
 */
export function midiFloatToFreq(midiFloat: number, referenceA4: number): number {
  return referenceA4 * Math.pow(2, (midiFloat - 69) / 12);
}

/**
 * Given a continuous 12-TET MIDI float value, finds the nearest target integer MIDI note
 * and computes the exact cents deviation from the target note in the active temperament.
 */
export interface PitchEvaluation {
  nearestMidiInt: number;
  targetMidiFloat: number; // Nearest integer MIDI + temperament offset in semitones
  centsFromTarget: number; // Deviation from temperament target (-50..+50)
  centsFromEqual: number;  // Deviation from 12-TET (-50..+50)
  temperamentOffsetCents: number; // How far the temperament target is from 12-TET
  targetFreqHz: number;
}

// Reusable scratch object to avoid per-frame object allocations in hot loops
const sharedEval: PitchEvaluation = {
  nearestMidiInt: 69,
  targetMidiFloat: 69,
  centsFromTarget: 0,
  centsFromEqual: 0,
  temperamentOffsetCents: 0,
  targetFreqHz: 440
};

export function evaluatePitchZeroAlloc(
  midiFloat: number,
  referenceA4: number,
  temperament: TemperamentType,
  tonicPitchClass: number
): PitchEvaluation {
  const nearestMidiInt = Math.round(midiFloat);
  const tempOffsetCents = getTemperamentCentsOffset(nearestMidiInt, temperament, tonicPitchClass);
  const targetMidiFloat = nearestMidiInt + tempOffsetCents / 100;
  const centsFromEqual = (midiFloat - nearestMidiInt) * 100;
  const centsFromTarget = (midiFloat - targetMidiFloat) * 100;

  sharedEval.nearestMidiInt = nearestMidiInt;
  sharedEval.targetMidiFloat = targetMidiFloat;
  sharedEval.centsFromTarget = centsFromTarget;
  sharedEval.centsFromEqual = centsFromEqual;
  sharedEval.temperamentOffsetCents = tempOffsetCents;
  sharedEval.targetFreqHz = midiFloatToFreq(targetMidiFloat, referenceA4);
  return sharedEval;
}

export function formatMidiNoteName(
  midiInt: number,
  namingMode: NoteNamingMode = 'letter',
  useFlats = false
): string {
  const pitchClass = ((midiInt % 12) + 12) % 12;
  const octave = Math.floor(midiInt / 12) - 1;
  if (namingMode === 'solfege') {
    return `${NOTE_NAMES_SOLFEGE[pitchClass]}${octave}`;
  }
  const table = useFlats ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP;
  return `${table[pitchClass]}${octave}`;
}

export function formatPitchClassName(
  pitchClass: number,
  namingMode: NoteNamingMode = 'letter',
  useFlats = false
): string {
  const idx = ((pitchClass % 12) + 12) % 12;
  if (namingMode === 'solfege') {
    return NOTE_NAMES_SOLFEGE[idx];
  }
  return useFlats ? NOTE_NAMES_FLAT[idx] : NOTE_NAMES_SHARP[idx];
}
