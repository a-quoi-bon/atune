/**
 * ATune Studio — Unified Low-Latency Audio Capture & Instrument Simulator Engine
 *
 * Supports:
 * 1. Live Microphone Input (Multi-stage constraint fallback, hardware sample-rate sync, preamp gain & MPM detector)
 * 2. Built-in Realistic Instrument Simulator (runs real harmonic PCM through the MPM detector!)
 * 3. Interactive Touch/Mouse Fingerboard Synth for hands-on intonation testing
 */

import { MpmPitchDetector } from './mpmPitchDetector';
import { SwipeNsdfPitchDetector } from './swipeNsdfDetector';
import { PitchRingBuffer } from './ringBuffer';
import {
  TemperamentType,
  getTemperamentCentsOffset,
  midiFloatToFreq
} from './temperament';

export type PitchAlgorithmMode = 'swipe_hybrid' | 'mpm';
export type AudioSourceMode = 'mic' | 'demo' | 'touch';
export type DemoScenarioId =
  | 'violin_just_scale'
  | 'vibrato_mastery'
  | 'bach_cello_prelude'
  | 'intonation_drift_drill';

export interface DemoScenarioInfo {
  id: DemoScenarioId;
  title: string;
  subtitle: string;
  recommendedTonic: number;
  recommendedTemperament: TemperamentType;
  recommendedCenterMidi: number;
}

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
}

export const DEMO_SCENARIOS: ReadonlyArray<DemoScenarioInfo> = [
  {
    id: 'violin_just_scale',
    title: '小提琴 A大调纯律音阶与双音修正',
    subtitle: '演示大三度 C#5 (-13.7¢) 与纯五度 E5 (+2.0¢) 的纯律校准与揉弦',
    recommendedTonic: 9, // A
    recommendedTemperament: 'just',
    recommendedCenterMidi: 71
  },
  {
    id: 'vibrato_mastery',
    title: '揉弦中心音准与均匀度训练',
    subtitle: '对比稳定揉弦 (5.8Hz ±16¢) 与偏高/偏低揉弦中心轨迹',
    recommendedTonic: 9, // A
    recommendedTemperament: 'just',
    recommendedCenterMidi: 69
  },
  {
    id: 'bach_cello_prelude',
    title: '巴赫大提琴无伴奏第一组曲 (G大调)',
    subtitle: '低音区 G2-D3-B3 跨弦琶音与大三度纯律共鸣曲线',
    recommendedTonic: 7, // G
    recommendedTemperament: 'just',
    recommendedCenterMidi: 52
  },
  {
    id: 'intonation_drift_drill',
    title: '起音偏差滑音纠偏练习',
    subtitle: '演示偏低 (-25¢) 与偏高 (+28¢) 起音向绿色准音走廊收敛过程',
    recommendedTonic: 0, // C
    recommendedTemperament: 'just',
    recommendedCenterMidi: 64
  }
];

export class AudioEngine {
  public readonly ringBuffer: PitchRingBuffer;
  private readonly swipeDetector: SwipeNsdfPitchDetector;
  private readonly mpmDetector: MpmPitchDetector;
  private readonly pcmBuffer = new Float32Array(2048);

  private pitchAlgorithm: PitchAlgorithmMode = 'swipe_hybrid';

  private audioCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micHighpassNode: BiquadFilterNode | null = null;
  private micGainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private silentSink: GainNode | null = null;

  private isRunning = false;
  private isPaused = false;
  private sourceMode: AudioSourceMode = 'demo';
  private demoScenario: DemoScenarioId = 'violin_just_scale';
  private demoStartTimeMs = 0;

  // Microphone device & preamp state
  private selectedDeviceId = '';
  private activeMicLabel = '';
  private micGain = 2.5;
  private availableDevices: AudioInputDeviceInfo[] = [];

  // Engine tuning settings
  private referenceA4 = 440;
  private temperament: TemperamentType = 'just';
  private tonicPitchClass = 9; // A
  private smoothingFactor = 0.42;
  private rmsGate = 0.0015;
  private clarityThreshold = 0.62;

  // Interactive touch fingerboard pitch state
  private touchActive = false;
  private touchMidiFloat = 69;
  private touchAudioMonitor = true;
  private touchOsc: OscillatorNode | null = null;
  private touchGain: GainNode | null = null;

  private timerId: number | null = null;
  private onStateChange?: () => void;
  private lastError: string | null = null;

  constructor(ringBuffer: PitchRingBuffer) {
    this.ringBuffer = ringBuffer;
    this.swipeDetector = new SwipeNsdfPitchDetector(4096);
    this.mpmDetector = new MpmPitchDetector(2048);
  }

  public setOnStateChange(cb: () => void): void {
    this.onStateChange = cb;
  }

  public getStatus() {
    return {
      isRunning: this.isRunning,
      isPaused: this.isPaused,
      sourceMode: this.sourceMode,
      demoScenario: this.demoScenario,
      pitchAlgorithm: this.pitchAlgorithm,
      lastError: this.lastError,
      touchActive: this.touchActive,
      selectedDeviceId: this.selectedDeviceId,
      activeMicLabel: this.activeMicLabel,
      micGain: this.micGain,
      availableDevices: this.availableDevices
    };
  }

  public async refreshInputDevices(): Promise<AudioInputDeviceInfo[]> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return [];
    }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const inputs = list
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `麦克风输入设备 #${idx + 1}`
        }));
      this.availableDevices = inputs;
      this.onStateChange?.();
      return inputs;
    } catch {
      return [];
    }
  }

  public setMicGain(gain: number): void {
    this.micGain = Math.max(0.5, Math.min(10, gain));
    if (this.micGainNode && this.audioCtx) {
      this.micGainNode.gain.setTargetAtTime(this.micGain, this.audioCtx.currentTime, 0.015);
    }
    this.onStateChange?.();
  }

  public updateTuningConfig(config: {
    referenceA4?: number;
    temperament?: TemperamentType;
    tonicPitchClass?: number;
    smoothingFactor?: number;
    rmsGate?: number;
    clarityThreshold?: number;
    inTuneToleranceCents?: number;
    pitchAlgorithm?: PitchAlgorithmMode;
  }): void {
    let shouldRecalculate = false;
    if (config.referenceA4 !== undefined && config.referenceA4 !== this.referenceA4) {
      this.referenceA4 = config.referenceA4;
      shouldRecalculate = true;
    }
    if (config.temperament !== undefined && config.temperament !== this.temperament) {
      this.temperament = config.temperament;
      shouldRecalculate = true;
    }
    if (config.tonicPitchClass !== undefined && config.tonicPitchClass !== this.tonicPitchClass) {
      this.tonicPitchClass = config.tonicPitchClass;
      shouldRecalculate = true;
    }
    if (config.smoothingFactor !== undefined) {
      this.smoothingFactor = config.smoothingFactor;
    }
    if (config.pitchAlgorithm !== undefined && config.pitchAlgorithm !== this.pitchAlgorithm) {
      this.pitchAlgorithm = config.pitchAlgorithm;
      this.swipeDetector.resetState();
      this.mpmDetector.resetState();
      this.onStateChange?.();
    }
    if (config.rmsGate !== undefined || config.clarityThreshold !== undefined) {
      if (config.rmsGate !== undefined) this.rmsGate = config.rmsGate;
      if (config.clarityThreshold !== undefined) this.clarityThreshold = config.clarityThreshold;
      this.mpmDetector.setConfig({
        rmsGate: this.rmsGate,
        clarityThreshold: this.clarityThreshold
      });
      this.swipeDetector.setConfig({
        rmsGate: this.rmsGate,
        clarityThreshold: Math.min(0.6, this.clarityThreshold - 0.1)
      });
    }
    if (config.inTuneToleranceCents !== undefined) {
      this.ringBuffer.setInTuneTolerance(config.inTuneToleranceCents);
      shouldRecalculate = true;
    }

    if (shouldRecalculate) {
      this.ringBuffer.recalculateTemperament(
        this.referenceA4,
        this.temperament,
        this.tonicPitchClass
      );
    }
  }

  private async acquireMediaStreamWithFallback(preferredDeviceId?: string): Promise<MediaStream> {
    const devId = preferredDeviceId ?? this.selectedDeviceId;

    // Attempt 1: Soft 'ideal: false' for instrument raw capture (never use rigid exact/channelCount=1 which fails on Windows stereo WASAPI drivers)
    const attempts: MediaStreamConstraints[] = [];

    if (devId) {
      attempts.push({
        audio: {
          deviceId: { exact: devId },
          echoCancellation: { ideal: false },
          noiseSuppression: { ideal: false },
          autoGainControl: { ideal: false }
        }
      });
      attempts.push({
        audio: {
          deviceId: { ideal: devId }
        }
      });
    }

    attempts.push({
      audio: {
        echoCancellation: { ideal: false },
        noiseSuppression: { ideal: false },
        autoGainControl: { ideal: false }
      }
    });

    // Final universal fallback: default browser audio constraint
    attempts.push({ audio: true });

    let lastErr: unknown = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('无法打开任何音频输入设备');
  }

  public async startMicrophone(deviceId?: string): Promise<boolean> {
    this.stop();
    this.lastError = null;
    if (deviceId !== undefined) {
      this.selectedDeviceId = deviceId;
    }

    try {
      if (window.location.protocol === 'file:') {
        throw new Error(
          '当前通过本地文件 (file://) 打开，浏览器安全策略禁止访问麦克风。请双击运行根目录下的 start.bat 并通过 https://127.0.0.1:5173（或局域网 https://<局域网IP>:5173）访问'
        );
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error(
          '当前访问地址不是安全上下文 (局域网请使用 https://<局域网IP>:5173，本机请使用 https://127.0.0.1:5173 或 localhost)，浏览器禁用了 mediaDevices API'
        );
      }

      const stream = await this.acquireMediaStreamWithFallback(this.selectedDeviceId);
      const track = stream.getAudioTracks()[0];
      this.activeMicLabel = track?.label || '默认麦克风';
      const settings = track?.getSettings?.();
      if (settings?.deviceId) {
        this.selectedDeviceId = settings.deviceId;
      }

      await this.refreshInputDevices();

      // Always create a fresh AudioContext matching the microphone hardware sample rate
      // to prevent Windows/Chromium sample-rate mismatch DOMExceptions!
      if (this.audioCtx && this.audioCtx.state !== 'closed') {
        try {
          await this.audioCtx.close();
        } catch {
          // ignore
        }
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

      this.audioCtx = new AudioCtx();
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }

      this.micStream = stream;
      try {
        this.micSource = this.audioCtx.createMediaStreamSource(stream);
      } catch (sourceErr) {
        // Fallback if Windows input device sampleRate differs from default output speaker sampleRate
        const trackSampleRate = settings?.sampleRate;
        if (trackSampleRate && trackSampleRate >= 8000 && trackSampleRate <= 192000) {
          try {
            await this.audioCtx.close();
          } catch {
            // ignore
          }
          this.audioCtx = new AudioCtx({ sampleRate: trackSampleRate });
          if (this.audioCtx.state === 'suspended') {
            await this.audioCtx.resume();
          }
          this.micSource = this.audioCtx.createMediaStreamSource(stream);
        } else {
          throw sourceErr;
        }
      }

      // High-pass filter (< 55Hz) strips desk rumble, breath pops, and 50Hz hum before pitch detection
      this.micHighpassNode = this.audioCtx.createBiquadFilter();
      this.micHighpassNode.type = 'highpass';
      this.micHighpassNode.frequency.value = 55;
      this.micHighpassNode.Q.value = 0.707;

      // Preamp gain stage so quiet laptop/phone microphones produce strong signal for MPM
      this.micGainNode = this.audioCtx.createGain();
      this.micGainNode.gain.value = this.micGain;

      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0;

      // Connect through a zero-gain sink to destination so all browsers actively pull the audio graph
      this.silentSink = this.audioCtx.createGain();
      this.silentSink.gain.value = 0;

      this.micSource.connect(this.micHighpassNode);
      this.micHighpassNode.connect(this.micGainNode);
      this.micGainNode.connect(this.analyser);
      this.analyser.connect(this.silentSink);
      this.silentSink.connect(this.audioCtx.destination);

      this.ringBuffer.clear();
      this.sourceMode = 'mic';
      this.isRunning = true;
      this.isPaused = false;
      this.startAnalysisLoop();
      this.onStateChange?.();
      return true;
    } catch (err) {
      const errName = err instanceof DOMException ? `${err.name}: ` : '';
      const msg = err instanceof Error ? `${errName}${err.message}` : String(err);
      let hint = '';
      if (msg.includes('NotReadableError') || msg.includes('Could not start audio source')) {
        hint = '（Windows 麦克风可能被其他程序独占，或在“设置->隐私和安全性->麦克风”中未开启桌面应用访问，也可在“设置”面板尝试切换其他麦克风设备）';
      } else if (msg.includes('NotAllowedError') || msg.includes('Permission')) {
        hint = '（请确认地址栏左侧麦克风权限已设为允许，且系统麦克风隐私开关已打开）';
      } else if (msg.includes('NotFoundError')) {
        hint = '（未检测到可用的物理麦克风输入设备）';
      }
      this.lastError = `麦克风启动失败: ${msg} ${hint}`;
      this.onStateChange?.();
      return false;
    }
  }

  public startDemo(scenario?: DemoScenarioId, clearError = true): void {
    this.stop();
    if (clearError) {
      this.lastError = null;
    }
    if (scenario) {
      this.demoScenario = scenario;
    }
    this.sourceMode = 'demo';
    this.isRunning = true;
    this.isPaused = false;
    this.demoStartTimeMs = performance.now();
    this.startAnalysisLoop();
    this.onStateChange?.();
  }

  public setPaused(paused: boolean): void {
    this.isPaused = paused;
    if (paused && this.touchActive) {
      this.endTouchPitch();
    }
    this.onStateChange?.();
  }

  public togglePause(): void {
    this.setPaused(!this.isPaused);
  }

  public stop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.silentSink) {
      try {
        this.silentSink.disconnect();
      } catch {
        // ignore
      }
      this.silentSink = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // ignore
      }
      this.analyser = null;
    }
    if (this.micGainNode) {
      try {
        this.micGainNode.disconnect();
      } catch {
        // ignore
      }
      this.micGainNode = null;
    }
    if (this.micHighpassNode) {
      try {
        this.micHighpassNode.disconnect();
      } catch {
        // ignore
      }
      this.micHighpassNode = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
    this.swipeDetector.resetState();
    this.mpmDetector.resetState();
    this.endTouchPitch();
    this.isRunning = false;
    this.isPaused = false;
    this.onStateChange?.();
  }

  public beginTouchPitch(midiFloat: number, playAudioMonitor = false): void {
    this.touchActive = true;
    this.touchMidiFloat = midiFloat;
    this.touchAudioMonitor = playAudioMonitor;

    if (!this.isRunning) {
      this.sourceMode = 'touch';
      this.isRunning = true;
      this.isPaused = false;
      this.startAnalysisLoop();
      this.onStateChange?.();
    }

    if (playAudioMonitor) {
      this.updateTouchSynth(midiFloat);
    }
  }

  public moveTouchPitch(midiFloat: number): void {
    this.touchMidiFloat = midiFloat;
    if (this.touchActive && this.touchAudioMonitor) {
      this.updateTouchSynth(midiFloat);
    }
  }

  public endTouchPitch(): void {
    this.touchActive = false;
    if (this.touchGain && this.audioCtx) {
      const now = this.audioCtx.currentTime;
      this.touchGain.gain.cancelScheduledValues(now);
      this.touchGain.gain.setTargetAtTime(0.0001, now, 0.03);
    }
    const oldOsc = this.touchOsc;
    this.touchOsc = null;
    this.touchGain = null;
    if (oldOsc) {
      setTimeout(() => {
        try {
          oldOsc.stop();
          oldOsc.disconnect();
        } catch {
          // ignore
        }
      }, 90);
    }
  }

  private updateTouchSynth(midiFloat: number): void {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      this.audioCtx = new AudioCtx();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume();
    }
    const freq = midiFloatToFreq(midiFloat, this.referenceA4);
    const now = this.audioCtx.currentTime;

    if (!this.touchOsc || !this.touchGain) {
      const osc = this.audioCtx.createOscillator();
      const filter = this.audioCtx.createBiquadFilter();
      const gain = this.audioCtx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1400, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.04);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      this.touchOsc = osc;
      this.touchGain = gain;
    } else {
      this.touchOsc.frequency.setTargetAtTime(freq, now, 0.012);
    }
  }

  private startAnalysisLoop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
    }

    this.timerId = window.setInterval(() => {
      if (!this.isRunning || this.isPaused) return;
      const now = performance.now();

      // Priority 1: Fingerboard touch synth
      if (this.touchActive) {
        const vibratoCents = Math.sin(now * 0.036) * 4.5;
        const effectiveMidi = this.touchMidiFloat + vibratoCents / 100;
        const freq = midiFloatToFreq(effectiveMidi, this.referenceA4);
        this.ringBuffer.pushSample(
          now,
          freq,
          0.98,
          0.32,
          this.referenceA4,
          this.temperament,
          this.tonicPitchClass,
          0.18
        );
        return;
      }

      // Priority 2: Live Microphone
      if (this.sourceMode === 'mic') {
        if (this.analyser && this.audioCtx) {
          if (this.audioCtx.state === 'suspended') {
            this.audioCtx.resume();
          }
          this.analyser.getFloatTimeDomainData(this.pcmBuffer);
          this.processPcmFrame(this.pcmBuffer, this.audioCtx.sampleRate);
        }
        return;
      }

      // Priority 3: Realistic Instrument Simulator
      if (this.sourceMode === 'demo') {
        this.stepDemoSimulator(now);
      }
    }, 16);
  }

  private detectActive(pcm: Float32Array, sampleRate: number) {
    return this.pitchAlgorithm === 'swipe_hybrid'
      ? this.swipeDetector.detect(pcm, sampleRate)
      : this.mpmDetector.detect(pcm, sampleRate);
  }

  private processPcmFrame(pcm: Float32Array, sampleRate: number): void {
    const res = this.detectActive(pcm, sampleRate);
    this.ringBuffer.pushSample(
      performance.now(),
      res.frequency,
      res.clarity,
      res.rms,
      this.referenceA4,
      this.temperament,
      this.tonicPitchClass,
      this.smoothingFactor
    );
  }

  private stepDemoSimulator(nowMs: number): void {
    const elapsedSec = (nowMs - this.demoStartTimeMs) / 1000;
    const sim = this.evaluateScenarioPitch(this.demoScenario, elapsedSec);

    if (!sim.voiced) {
      this.ringBuffer.pushSample(
        nowMs,
        0,
        0,
        0.0005,
        this.referenceA4,
        this.temperament,
        this.tonicPitchClass,
        this.smoothingFactor
      );
      return;
    }

    const targetFreq = midiFloatToFreq(sim.midiFloat, this.referenceA4);
    const sampleRate = 44100;
    const buf = this.pcmBuffer;
    const omega = (2 * Math.PI * targetFreq) / sampleRate;

    const amp = sim.rms;
    for (let i = 0; i < 1024; i++) {
      const phase = i * omega;
      buf[i] =
        amp *
        (0.72 * Math.sin(phase) +
          0.22 * Math.sin(2 * phase + 0.3) +
          0.09 * Math.sin(3 * phase + 0.7) +
          (Math.random() - 0.5) * 0.015);
    }

    const detected = this.detectActive(buf.subarray(0, 1024), sampleRate);
    this.ringBuffer.pushSample(
      nowMs,
      detected.frequency > 0 ? detected.frequency : targetFreq,
      detected.clarity > 0 ? detected.clarity : 0.96,
      sim.rms,
      this.referenceA4,
      this.temperament,
      this.tonicPitchClass,
      0.28
    );
  }

  private evaluateScenarioPitch(
    scenario: DemoScenarioId,
    tSec: number
  ): { voiced: boolean; midiFloat: number; rms: number } {
    if (scenario === 'violin_just_scale') {
      const notes = [69, 71, 73, 74, 76, 78, 80, 81, 76, 73, 69];
      const noteDur = 1.45;
      const stepIdx = Math.floor(tSec / noteDur) % notes.length;
      const localT = (tSec % noteDur) / noteDur;

      if (localT > 0.93) {
        return { voiced: false, midiFloat: 0, rms: 0.0005 };
      }

      const baseMidi = notes[stepIdx];
      const justOffsetCents = getTemperamentCentsOffset(baseMidi, 'just', 9);
      const settleProgress = Math.min(1, localT / 0.32);
      const ease = settleProgress * settleProgress * (3 - 2 * settleProgress);
      const startErrorCents = baseMidi === 73 || baseMidi === 78 ? 11 : -6;
      const targetCents = justOffsetCents;
      const glideCents = startErrorCents * (1 - ease) + targetCents * ease;

      const vibEnv = Math.min(1, Math.max(0, (localT - 0.18) / 0.25));
      const vibratoCents = vibEnv * 13.5 * Math.sin(2 * Math.PI * 5.7 * tSec);
      const envRms = 0.22 * Math.min(1, localT * 12) * (1 - 0.15 * localT);
      return {
        voiced: true,
        midiFloat: baseMidi + (glideCents + vibratoCents) / 100,
        rms: envRms
      };
    }

    if (scenario === 'vibrato_mastery') {
      const phaseIdx = Math.floor(tSec / 2.4) % 3;
      const localT = (tSec % 2.4) / 2.4;
      if (localT > 0.94) return { voiced: false, midiFloat: 0, rms: 0.0005 };

      if (phaseIdx === 0) {
        const vib = 14 * Math.sin(2 * Math.PI * 5.8 * tSec);
        return { voiced: true, midiFloat: 69 + vib / 100, rms: 0.25 };
      } else if (phaseIdx === 1) {
        const justCents = getTemperamentCentsOffset(73, 'just', 9);
        const drift = 16 * Math.exp(-localT * 1.4);
        const vib = 18 * Math.sin(2 * Math.PI * 6.2 * tSec);
        return { voiced: true, midiFloat: 73 + (justCents + drift + vib) / 100, rms: 0.26 };
      } else {
        const justCents = getTemperamentCentsOffset(76, 'just', 9);
        const vib = 22 * Math.sin(2 * Math.PI * 5.4 * tSec);
        return { voiced: true, midiFloat: 76 + (justCents + vib) / 100, rms: 0.28 };
      }
    }

    if (scenario === 'bach_cello_prelude') {
      const pattern = [
        43, 50, 59, 57, 59, 50, 59, 50,
        43, 52, 60, 59, 60, 52, 60, 52,
        43, 53, 59, 57, 59, 53, 59, 53,
        43, 52, 59, 57, 59, 52, 55, 50
      ];
      const noteDur = 0.42;
      const idx = Math.floor(tSec / noteDur) % pattern.length;
      const localT = (tSec % noteDur) / noteDur;
      const midi = pattern[idx];
      const justOffset = getTemperamentCentsOffset(midi, 'just', 7);
      const vib = (midi >= 57 ? 9 : 4) * Math.sin(2 * Math.PI * 5.2 * tSec);
      const attackScoop = -7 * Math.exp(-localT * 14);
      return {
        voiced: true,
        midiFloat: midi + (justOffset + vib + attackScoop) / 100,
        rms: 0.24 * (1 - 0.2 * localT)
      };
    }

    const drillNotes = [
      { midi: 60, initialErr: -28 },
      { midi: 64, initialErr: +32 },
      { midi: 67, initialErr: -22 },
      { midi: 72, initialErr: +24 }
    ];
    const noteDur = 1.8;
    const item = drillNotes[Math.floor(tSec / noteDur) % drillNotes.length];
    const localT = (tSec % noteDur) / noteDur;
    if (localT > 0.92) return { voiced: false, midiFloat: 0, rms: 0.0005 };

    const justCents = getTemperamentCentsOffset(item.midi, 'just', 0);
    const correction = Math.min(1, localT / 0.55);
    const smooth = correction * correction * (3 - 2 * correction);
    const currentErr = item.initialErr * (1 - smooth);
    const vib = localT > 0.45 ? 8 * Math.sin(2 * Math.PI * 5.5 * tSec) : 0;

    return {
      voiced: true,
      midiFloat: item.midi + (justCents + currentErr + vib) / 100,
      rms: 0.24
    };
  }
}
