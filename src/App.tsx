import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { PitchRingBuffer } from './audio/ringBuffer';
import {
  AudioEngine,
  DEMO_SCENARIOS,
  DemoScenarioId,
  AudioSourceMode,
  AudioInputDeviceInfo,
  PitchAlgorithmMode
} from './audio/audioEngine';
import {
  DroneEngine,
  DroneChordMode,
  DroneTimbre
} from './audio/droneEngine';
import {
  TemperamentType,
  NoteNamingMode,
  InstrumentPreset,
  INSTRUMENT_PRESETS,
  DEGREE_INTERVAL_NAMES,
  formatPitchClassName,
  getTemperamentCentsOffset,
  getTemperamentRatioLabel
} from './audio/temperament';
import { PitchCanvas, PitchCanvasConfig } from './canvas/PitchCanvas';

type ControlTab = 'temperament' | 'drone' | 'practice' | 'settings';

export const App: React.FC = () => {
  // Singleton zero-allocation audio & drone engines persisted across the app lifetime
  const engineRef = useRef<AudioEngine | null>(null);
  const droneRef = useRef<DroneEngine | null>(null);

  if (!engineRef.current) {
    const rb = new PitchRingBuffer(16384);
    engineRef.current = new AudioEngine(rb);
  }
  if (!droneRef.current) {
    droneRef.current = new DroneEngine();
  }

  const engine = engineRef.current;
  const drone = droneRef.current;

  // Low-frequency UI configuration state (never updated at 60fps!)
  const [sourceMode, setSourceMode] = useState<AudioSourceMode>('demo');
  const [isPaused, setIsPaused] = useState(false);
  const [demoScenario, setDemoScenario] = useState<DemoScenarioId>('violin_just_scale');
  const [micWarning, setMicWarning] = useState<string | null>(null);

  // Temperament & Musical Reference Settings
  const [referenceA4, setReferenceA4] = useState(440);
  const [temperament, setTemperament] = useState<TemperamentType>('just');
  const [tonicPitchClass, setTonicPitchClass] = useState(9); // Default A
  const [namingMode, setNamingMode] = useState<NoteNamingMode>('letter');
  const [useFlats, setUseFlats] = useState(false);
  const [instrument, setInstrument] = useState<InstrumentPreset>('violin');

  // Visual & Audio Analysis Parameters
  const [inTuneToleranceCents, setInTuneToleranceCents] = useState(10);
  const [timeWindowSec, setTimeWindowSec] = useState(8);
  const [showDualTemperamentGrid, setShowDualTemperamentGrid] = useState(true);
  const [showInTuneCorridor, setShowInTuneCorridor] = useState(true);
  const [showTelemetryFps, setShowTelemetryFps] = useState(true);
  const [smoothingFactor, setSmoothingFactor] = useState(0.42);
  const [rmsGate, setRmsGate] = useState(0.0015);
  const [pitchAlgorithm, setPitchAlgorithm] = useState<PitchAlgorithmMode>('swipe_hybrid');
  const [micGain, setMicGain] = useState(2.5);
  const [micDevices, setMicDevices] = useState<AudioInputDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState('');
  const [activeMicLabel, setActiveMicLabel] = useState('');

  // Interactive Fingerboard Touch Synth
  const [touchSynthMode, setTouchSynthMode] = useState(false);
  const [touchAudioMonitor, setTouchAudioMonitor] = useState(true);

  // Reference Drone State
  const [droneActive, setDroneActive] = useState(false);
  const [droneChordMode, setDroneChordMode] = useState<DroneChordMode>('fifth');
  const [droneTimbre, setDroneTimbre] = useState<DroneTimbre>('cello');
  const [droneOctave, setDroneOctave] = useState(3);
  const [droneVolume, setDroneVolume] = useState(0.35);

  // Responsive Layout & Drawer State
  const [activeTab, setActiveTab] = useState<ControlTab>('temperament');
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);

  // Start built-in demo automatically on mount so user immediately sees 60fps Intonia pitch trace
  useEffect(() => {
    engine.setOnStateChange(() => {
      const st = engine.getStatus();
      setSourceMode(st.sourceMode);
      setIsPaused(st.isPaused);
      setDemoScenario(st.demoScenario);
      setMicWarning(st.lastError);
      setMicDevices(st.availableDevices);
      setSelectedMicId(st.selectedDeviceId);
      setActiveMicLabel(st.activeMicLabel);
      setMicGain(st.micGain);
    });
    engine.refreshInputDevices();
    engine.startDemo('violin_just_scale');

    return () => {
      engine.stop();
      drone.stop();
    };
  }, [engine, drone]);

  // Sync tuning & analysis parameters to AudioEngine and DroneEngine
  useEffect(() => {
    engine.updateTuningConfig({
      referenceA4,
      temperament,
      tonicPitchClass,
      smoothingFactor,
      rmsGate,
      inTuneToleranceCents,
      pitchAlgorithm
    });
    drone.updateConfig({
      tonicPitchClass,
      octave: droneOctave,
      referenceA4,
      temperament,
      chordMode: droneChordMode,
      timbre: droneTimbre,
      volume: droneVolume
    });
  }, [
    engine,
    drone,
    referenceA4,
    temperament,
    tonicPitchClass,
    smoothingFactor,
    rmsGate,
    inTuneToleranceCents,
    pitchAlgorithm,
    droneOctave,
    droneChordMode,
    droneTimbre,
    droneVolume
  ]);

  // Screen Wake Lock management (prevents mobile/tablet screen from turning off during practice)
  const toggleWakeLock = useCallback(async () => {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (!nav.wakeLock) {
      setWakeLockActive((v) => !v);
      return;
    }
    try {
      if (!wakeLockActive) {
        await nav.wakeLock.request('screen');
        setWakeLockActive(true);
      } else {
        setWakeLockActive(false);
      }
    } catch {
      setWakeLockActive(false);
    }
  }, [wakeLockActive]);

  // Keyboard shortcuts on desktop (Space = Pause/Resume, D = Drone toggle, C = Clear)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        engine.togglePause();
      } else if (e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        handleToggleDrone();
      } else if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        engine.ringBuffer.clear();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleStartMic = useCallback(async () => {
    setTouchSynthMode(false);
    await engine.startMicrophone();
  }, [engine]);

  const handleStartDemo = useCallback(
    (scenario?: DemoScenarioId) => {
      const target = scenario || demoScenario;
      const info = DEMO_SCENARIOS.find((s) => s.id === target);
      if (info) {
        setTonicPitchClass(info.recommendedTonic);
        setTemperament(info.recommendedTemperament);
        if (target === 'bach_cello_prelude') {
          setInstrument('cello');
        } else if (target === 'violin_just_scale' || target === 'vibrato_mastery') {
          setInstrument('violin');
        }
      }
      setTouchSynthMode(false);
      engine.startDemo(target);
    },
    [engine, demoScenario]
  );

  const handleToggleDrone = useCallback(() => {
    if (droneActive) {
      drone.stop();
      setDroneActive(false);
    } else {
      drone.start({
        tonicPitchClass,
        octave: droneOctave,
        referenceA4,
        temperament,
        chordMode: droneChordMode,
        timbre: droneTimbre,
        volume: droneVolume
      });
      setDroneActive(true);
    }
  }, [
    drone,
    droneActive,
    tonicPitchClass,
    droneOctave,
    referenceA4,
    temperament,
    droneChordMode,
    droneTimbre,
    droneVolume
  ]);

  const handleMobileTabClick = useCallback(
    (tab: ControlTab) => {
      if (activeTab === tab && mobileSheetOpen) {
        setMobileSheetOpen(false);
      } else {
        setActiveTab(tab);
        setMobileSheetOpen(true);
      }
    },
    [activeTab, mobileSheetOpen]
  );

  const canvasConfig: PitchCanvasConfig = useMemo(
    () => ({
      referenceA4,
      temperament,
      tonicPitchClass,
      namingMode,
      useFlats,
      instrument,
      showDualTemperamentGrid,
      showInTuneCorridor,
      showTelemetryFps,
      inTuneToleranceCents,
      timeWindowSec,
      touchSynthMode,
      touchAudioMonitor
    }),
    [
      referenceA4,
      temperament,
      tonicPitchClass,
      namingMode,
      useFlats,
      instrument,
      showDualTemperamentGrid,
      showInTuneCorridor,
      showTelemetryFps,
      inTuneToleranceCents,
      timeWindowSec,
      touchSynthMode,
      touchAudioMonitor
    ]
  );

  const tonicDisplayName = formatPitchClassName(tonicPitchClass, namingMode, useFlats);
  const temperamentShortName =
    temperament === 'just'
      ? '纯律 Just'
      : temperament === 'pythagorean'
      ? '五度律 Pyth'
      : '平均律 12-TET';

  // Render content of the active control tab (shared cleanly between Desktop Dock and Mobile Bottom Sheet)
  const renderTabPanelContent = () => {
    if (activeTab === 'temperament') {
      return (
        <div className="panel-section-stack">
          {/* 1. Temperament System Selector */}
          <div className="control-card">
            <div className="card-header">
              <span className="card-title">律制体系 (Temperament)</span>
              <span className="card-badge">{temperamentShortName}</span>
            </div>
            <div className="segmented-grid-3">
              <button
                type="button"
                className={`seg-btn ${temperament === 'just' ? 'active' : ''}`}
                onClick={() => setTemperament('just')}
              >
                <strong>纯律 Just</strong>
                <small>双音/室内乐/合唱无拍音</small>
              </button>
              <button
                type="button"
                className={`seg-btn ${temperament === 'pythagorean' ? 'active' : ''}`}
                onClick={() => setTemperament('pythagorean')}
              >
                <strong>五度相生律</strong>
                <small>独奏旋律/高导音倾向</small>
              </button>
              <button
                type="button"
                className={`seg-btn ${temperament === 'equal' ? 'active' : ''}`}
                onClick={() => setTemperament('equal')}
              >
                <strong>十二平均律</strong>
                <small>钢琴伴奏/标准12-TET</small>
              </button>
            </div>
          </div>

          {/* 2. Tonic / Key Root Selector */}
          <div className="control-card">
            <div className="card-header">
              <span className="card-title">主音 / 调性根音 (Tonic Root)</span>
              <span className="card-badge">当前: {tonicDisplayName} 调</span>
            </div>
            <div className="tonic-key-grid">
              {Array.from({ length: 12 }, (_, pc) => {
                const label = formatPitchClassName(pc, namingMode, useFlats);
                const isSelected = pc === tonicPitchClass;
                return (
                  <button
                    key={pc}
                    type="button"
                    className={`tonic-key-btn ${isSelected ? 'active' : ''}`}
                    onClick={() => setTonicPitchClass(pc)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. A4 Reference Frequency Calibration */}
          <div className="control-card">
            <div className="card-header">
              <span className="card-title">基准音 A4 校准</span>
              <span className="card-badge highlight-mono">{referenceA4.toFixed(1)} Hz</span>
            </div>
            <div className="a4-stepper-row">
              <button
                type="button"
                className="step-btn"
                onClick={() => setReferenceA4((f) => Math.max(415, Number((f - 1).toFixed(1))))}
              >
                -1
              </button>
              <button
                type="button"
                className="step-btn"
                onClick={() => setReferenceA4((f) => Math.max(415, Number((f - 0.2).toFixed(1))))}
              >
                -0.2
              </button>
              <input
                type="range"
                min={415}
                max={466}
                step={0.1}
                value={referenceA4}
                onChange={(e) => setReferenceA4(Number(e.target.value))}
                className="studio-slider"
                aria-label="A4 基准频率"
              />
              <button
                type="button"
                className="step-btn"
                onClick={() => setReferenceA4((f) => Math.min(466, Number((f + 0.2).toFixed(1))))}
              >
                +0.2
              </button>
              <button
                type="button"
                className="step-btn"
                onClick={() => setReferenceA4((f) => Math.min(466, Number((f + 1).toFixed(1))))}
              >
                +1
              </button>
            </div>
            <div className="preset-chips-row">
              {[
                { hz: 415, tag: '415 巴洛克' },
                { hz: 440, tag: '440 标准' },
                { hz: 442, tag: '442 管弦乐' },
                { hz: 443, tag: '443 欧洲乐团' }
              ].map((p) => (
                <button
                  key={p.hz}
                  type="button"
                  className={`chip-btn ${Math.abs(referenceA4 - p.hz) < 0.05 ? 'active' : ''}`}
                  onClick={() => setReferenceA4(p.hz)}
                >
                  {p.tag}
                </button>
              ))}
            </div>
          </div>

          {/* 4. 12-Degree Scale Intonation Offset Reference Table */}
          <div className="control-card">
            <div className="card-header">
              <span className="card-title">{tonicDisplayName} 调各音级相对十二平均律偏差</span>
              <span className="card-subtitle">纯律三度/六度需明显压低或抬高</span>
            </div>
            <div className="degree-table">
              {[0, 2, 4, 5, 7, 9, 11, 3, 8, 10].map((deg) => {
                const pc = (tonicPitchClass + deg) % 12;
                const noteName = formatPitchClassName(pc, namingMode, useFlats);
                const offset = getTemperamentCentsOffset(pc, temperament, tonicPitchClass);
                const ratio = getTemperamentRatioLabel(pc, temperament, tonicPitchClass);
                const sign = offset > 0 ? '+' : '';
                return (
                  <div key={deg} className="degree-row">
                    <span className="degree-note">{noteName}</span>
                    <span className="degree-name">{DEGREE_INTERVAL_NAMES[deg]}</span>
                    <span className="degree-ratio">{ratio}</span>
                    <span
                      className={`degree-cents ${
                        Math.abs(offset) < 0.5
                          ? 'neutral'
                          : offset < 0
                          ? 'flat-offset'
                          : 'sharp-offset'
                      }`}
                    >
                      {sign}
                      {offset.toFixed(1)}¢
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      );
    }

    if (activeTab === 'drone') {
      return (
        <div className="panel-section-stack">
          <div className="control-card">
            <div className="card-header">
              <span className="card-title">持续参考伴奏音 (Harmonic Drone)</span>
              <span className={`card-badge ${droneActive ? 'live-green' : ''}`}>
                {droneActive ? '🔊 发声中' : '已静音'}
              </span>
            </div>
            <p className="card-desc">
              练习小提琴、大提琴或声乐时，开启主音+纯五度持续音，用耳朵听辨“零拍音（Beatless）”纯律共鸣。
            </p>
            <button
              type="button"
              className={`drone-master-btn ${droneActive ? 'active' : ''}`}
              onClick={handleToggleDrone}
            >
              {droneActive
                ? `⏹ 停止持续伴奏音 (${tonicDisplayName}${droneOctave})`
                : `🔊 开启 ${tonicDisplayName}${droneOctave} 持续伴奏音 (快捷键 D)`}
            </button>
          </div>

          <div className="control-card">
            <div className="card-header">
              <span className="card-title">和声构成 (Drone Intervals)</span>
            </div>
            <div className="segmented-grid-2">
              {(
                [
                  { id: 'root', title: '单主音 (I)', desc: '纯净根音基准' },
                  { id: 'fifth', title: '主音 + 纯五度 (I+V)', desc: '弦乐练音阶首选 (3:2)' },
                  { id: 'octave', title: '主音 + 八度 (I+VIII)', desc: '宽音域八度框架' },
                  { id: 'major_triad', title: '纯律大三和弦', desc: '4:5:6 纯正大三度共鸣' },
                  { id: 'minor_triad', title: '纯律小三和弦', desc: '10:12:15 小调纯律共鸣' }
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`seg-btn ${droneChordMode === item.id ? 'active' : ''}`}
                  onClick={() => setDroneChordMode(item.id)}
                >
                  <strong>{item.title}</strong>
                  <small>{item.desc}</small>
                </button>
              ))}
            </div>
          </div>

          <div className="control-card">
            <div className="card-header">
              <span className="card-title">伴奏音色与八度</span>
            </div>
            <div className="segmented-grid-3">
              {(
                [
                  { id: 'cello', label: '🎻 大提琴泛音' },
                  { id: 'harmonium', label: '🎹 簧风琴' },
                  { id: 'pure', label: '〰️ 纯正弦波' }
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`seg-btn compact ${droneTimbre === t.id ? 'active' : ''}`}
                  onClick={() => setDroneTimbre(t.id)}
                >
                  <strong>{t.label}</strong>
                </button>
              ))}
            </div>

            <div className="control-row-split" style={{ marginTop: '10px' }}>
              <span className="row-label">根音八度</span>
              <div className="preset-chips-row">
                {[2, 3, 4].map((oct) => (
                  <button
                    key={oct}
                    type="button"
                    className={`chip-btn ${droneOctave === oct ? 'active' : ''}`}
                    onClick={() => setDroneOctave(oct)}
                  >
                    {tonicDisplayName}
                    {oct}
                  </button>
                ))}
              </div>
            </div>

            <div className="control-row-split" style={{ marginTop: '10px' }}>
              <span className="row-label">伴奏音量 ({Math.round(droneVolume * 100)}%)</span>
              <input
                type="range"
                min={0.05}
                max={0.95}
                step={0.01}
                value={droneVolume}
                onChange={(e) => setDroneVolume(Number(e.target.value))}
                className="studio-slider"
              />
            </div>
          </div>
        </div>
      );
    }

    if (activeTab === 'practice') {
      return (
        <div className="panel-section-stack">
          {/* 1. Instrument Preset */}
          <div className="control-card">
            <div className="card-header">
              <span className="card-title">乐器音域与空弦标识 (Instrument)</span>
            </div>
            <div className="preset-chips-row">
              {(Object.keys(INSTRUMENT_PRESETS) as InstrumentPreset[]).map((key) => {
                const info = INSTRUMENT_PRESETS[key];
                return (
                  <button
                    key={key}
                    type="button"
                    className={`chip-btn ${instrument === key ? 'active' : ''}`}
                    onClick={() => setInstrument(key)}
                  >
                    {info.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Interactive Fingerboard Touch Synth */}
          <div className="control-card">
            <div className="card-header">
              <span className="card-title">👆 指板触控试音 (Touch Fingerboard)</span>
              <span className={`card-badge ${touchSynthMode ? 'live-green' : ''}`}>
                {touchSynthMode ? '已启用' : '按住Alt或开启'}
              </span>
            </div>
            <p className="card-desc">
              开启后，用手指或鼠标直接在音高画布上上下滑动，即可模拟无品弦乐指板连续滑音，直观体验平均律与纯律网格差距。
            </p>
            <div className="control-row-split">
              <button
                type="button"
                className={`action-pill-btn ${touchSynthMode ? 'active' : ''}`}
                onClick={() => setTouchSynthMode((v) => !v)}
              >
                {touchSynthMode ? '✅ 触控试音已开启 (点击关闭)' : '👆 开启画布触控滑音模式'}
              </button>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={touchAudioMonitor}
                  onChange={(e) => setTouchAudioMonitor(e.target.checked)}
                />
                同步发声监听
              </label>
            </div>
          </div>

          {/* 3. Built-in Realistic MPM Demo Scenarios */}
          <div className="control-card">
            <div className="card-header">
              <span className="card-title">内置 MPM 仿真演奏与教学示范</span>
              <span className="card-badge">真实经过 MPM 算法检测</span>
            </div>
            <div className="scenario-list">
              {DEMO_SCENARIOS.map((sc) => {
                const isSelected = sourceMode === 'demo' && demoScenario === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    className={`scenario-item-btn ${isSelected ? 'active' : ''}`}
                    onClick={() => handleStartDemo(sc.id)}
                  >
                    <div className="scenario-title-row">
                      <strong>{sc.title}</strong>
                      {isSelected && <span className="scenario-live-tag">运行中</span>}
                    </div>
                    <small>{sc.subtitle}</small>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      );
    }

    // activeTab === 'settings'
    return (
      <div className="panel-section-stack">
        <div className="control-card">
          <div className="card-header">
            <span className="card-title">视觉与准音判定设置</span>
          </div>

          <div className="control-row-split">
            <span className="row-label">准音绿色走廊容差 (±{inTuneToleranceCents}¢)</span>
            <input
              type="range"
              min={4}
              max={25}
              step={1}
              value={inTuneToleranceCents}
              onChange={(e) => setInTuneToleranceCents(Number(e.target.value))}
              className="studio-slider"
            />
          </div>

          <div className="control-row-split" style={{ marginTop: '10px' }}>
            <span className="row-label">时间轴窗口跨度 ({timeWindowSec} 秒)</span>
            <div className="preset-chips-row">
              {[5, 8, 12, 18].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={`chip-btn ${timeWindowSec === sec ? 'active' : ''}`}
                  onClick={() => setTimeWindowSec(sec)}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>

          <div className="control-row-split" style={{ marginTop: '10px' }}>
            <span className="row-label">音名显示格式</span>
            <div className="preset-chips-row">
              <button
                type="button"
                className={`chip-btn ${namingMode === 'letter' ? 'active' : ''}`}
                onClick={() => setNamingMode('letter')}
              >
                C D E 音名
              </button>
              <button
                type="button"
                className={`chip-btn ${namingMode === 'solfege' ? 'active' : ''}`}
                onClick={() => setNamingMode('solfege')}
              >
                Do Re Mi 唱名
              </button>
              <button
                type="button"
                className={`chip-btn ${useFlats ? 'active' : ''}`}
                onClick={() => setUseFlats((v) => !v)}
              >
                {useFlats ? '降号 (b)' : '升号 (#)'}
              </button>
            </div>
          </div>

          <div className="toggle-list" style={{ marginTop: '10px' }}>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={showDualTemperamentGrid}
                onChange={(e) => setShowDualTemperamentGrid(e.target.checked)}
              />
              显示十二平均律虚线对比网格 (Intonia 双线模式)
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={showInTuneCorridor}
                onChange={(e) => setShowInTuneCorridor(e.target.checked)}
              />
              高亮显示目标音准绿色容差带
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={showTelemetryFps}
                onChange={(e) => setShowTelemetryFps(e.target.checked)}
              />
              显示 Canvas 帧率与渲染耗时监控 (FPS Telemetry)
            </label>
          </div>
        </div>

        <div className="control-card">
          <div className="card-header">
            <span className="card-title">🎙️ 麦克风设备与拾音增益</span>
            <span className={`card-badge ${sourceMode === 'mic' ? 'live-green' : ''}`}>
              {sourceMode === 'mic' ? activeMicLabel || '采集中' : '未激活'}
            </span>
          </div>

          <div className="control-row-split" style={{ marginBottom: '10px' }}>
            <select
              className="studio-select"
              value={selectedMicId}
              onChange={(e) => {
                const id = e.target.value;
                setSelectedMicId(id);
                engine.startMicrophone(id);
              }}
              aria-label="选择麦克风输入设备"
            >
              <option value="">默认系统麦克风 (Default Mic)</option>
              {micDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="chip-btn"
              onClick={() => {
                engine.refreshInputDevices();
                engine.startMicrophone(selectedMicId || undefined);
              }}
            >
              🔄 重连
            </button>
          </div>

          <div className="control-row-split" style={{ marginBottom: '10px' }}>
            <span className="row-label">麦克风前置放大 ({micGain.toFixed(1)}x)</span>
            <input
              type="range"
              min={0.5}
              max={8.0}
              step={0.1}
              value={micGain}
              onChange={(e) => engine.setMicGain(Number(e.target.value))}
              className="studio-slider"
            />
          </div>

          <div className="control-row-split" style={{ marginBottom: '10px' }}>
            <span className="row-label">音高检测引擎</span>
            <div className="preset-chips-row">
              <button
                type="button"
                className={`chip-btn ${pitchAlgorithm === 'swipe_hybrid' ? 'active' : ''}`}
                onClick={() => setPitchAlgorithm('swipe_hybrid')}
                title="SWIPE' 质数谐波核定八度 + 局部 NSDF 亚音分精修（推荐防跳八度）"
              >
                🛡️ SWIPE&apos;+NSDF (防跳)
              </button>
              <button
                type="button"
                className={`chip-btn ${pitchAlgorithm === 'mpm' ? 'active' : ''}`}
                onClick={() => setPitchAlgorithm('mpm')}
                title="经典 McLeod Pitch Method 纯时域算法"
              >
                ⚡ 经典 MPM
              </button>
            </div>
          </div>

          <div className="control-row-split">
            <span className="row-label">曲线平滑度 ({Math.round(smoothingFactor * 100)}%)</span>
            <input
              type="range"
              min={0.1}
              max={0.8}
              step={0.02}
              value={smoothingFactor}
              onChange={(e) => setSmoothingFactor(Number(e.target.value))}
              className="studio-slider"
            />
          </div>

          <div className="control-row-split" style={{ marginTop: '10px' }}>
            <span className="row-label">环境噪音门限 (Noise Gate)</span>
            <input
              type="range"
              min={0.0005}
              max={0.02}
              step={0.0005}
              value={rmsGate}
              onChange={(e) => setRmsGate(Number(e.target.value))}
              className="studio-slider"
            />
          </div>

          <div className="control-row-split" style={{ marginTop: '12px' }}>
            <span className="row-label">练琴防熄屏常亮锁 (Wake Lock)</span>
            <button
              type="button"
              className={`chip-btn ${wakeLockActive ? 'active' : ''}`}
              onClick={toggleWakeLock}
            >
              {wakeLockActive ? '☀️ 屏幕常亮已锁定' : '🔒 开启防熄屏'}
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="atune-app-shell">
      {/* Top Studio Header Bar — Responsive across Desktop & Mobile */}
      <header className="studio-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="desktop-only-btn sidebar-toggle-btn"
            onClick={() => setDesktopSidebarOpen((v) => !v)}
            title="展开/收起左侧控制坞"
          >
            {desktopSidebarOpen ? '◀ 收起面板' : '▶ 控制面板'}
          </button>

          <div className="brand-identity">
            <span className="brand-dot" />
            <span className="brand-title">ATune</span>
            <span className="brand-sub desktop-only-inline">Intonia 音准工作站</span>
          </div>
        </div>

        {/* Center Audio Source & Transport Controls */}
        <div className="topbar-transport">
          <button
            type="button"
            className={`transport-btn ${sourceMode === 'mic' ? 'active-mic' : ''}`}
            onClick={handleStartMic}
            title="使用麦克风实时采集乐器/人声音高 (关闭降噪与自动增益)"
          >
            🎙️ <span>麦克风实测</span>
          </button>

          <button
            type="button"
            className={`transport-btn ${sourceMode === 'demo' ? 'active-demo' : ''}`}
            onClick={() => handleStartDemo()}
            title="运行内置高保真弦乐纯律仿真演示"
          >
            🎻 <span>仿真示范</span>
          </button>

          <button
            type="button"
            className={`transport-btn ${isPaused ? 'active-warn' : ''}`}
            onClick={() => engine.togglePause()}
            title="暂停/继续滚动 (快捷键 Space)"
          >
            {isPaused ? '▶ 继续' : '⏸ 暂停'}
          </button>

          <button
            type="button"
            className="transport-btn ghost"
            onClick={() => engine.ringBuffer.clear()}
            title="清空历史音高轨迹 (快捷键 C)"
          >
            🗑️ <span className="desktop-only-inline">清屏</span>
          </button>
        </div>

        {/* Right Quick Status & Drone / Touch Toggles */}
        <div className="topbar-right">
          <button
            type="button"
            className="status-pill-btn"
            onClick={() => {
              setActiveTab('temperament');
              setMobileSheetOpen(true);
              setDesktopSidebarOpen(true);
            }}
            title="点击切换主音调性与纯律/五度相生律/十二平均律"
          >
            🎼 {tonicDisplayName}调 · {temperamentShortName} · {referenceA4}Hz
          </button>

          <button
            type="button"
            className={`quick-toggle-pill ${droneActive ? 'active-drone' : ''}`}
            onClick={handleToggleDrone}
            title="一键开启/关闭持续参考伴奏音 (快捷键 D)"
          >
            🔊 伴奏音 {droneActive ? `${tonicDisplayName}${droneOctave}` : '关'}
          </button>

          <button
            type="button"
            className={`quick-toggle-pill desktop-only-inline ${touchSynthMode ? 'active-touch' : ''}`}
            onClick={() => setTouchSynthMode((v) => !v)}
            title="开启指板触控滑音试音模式"
          >
            👆 触控试音
          </button>
        </div>
      </header>

      {/* Optional subtle toast if microphone permission wasn't available */}
      {micWarning && (
        <div className="mic-warning-banner" role="status">
          <span>⚠️ {micWarning}</span>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>
            <a
              href="ms-settings:privacy-microphone"
              className="chip-btn"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                textDecoration: 'none',
                color: '#7dd3fc',
                borderColor: '#38bdf8'
              }}
              title="直接跳转至 Windows 设置 -> 隐私和安全性 -> 麦克风"
            >
              🔧 打开系统麦克风设置
            </a>
            <button
              type="button"
              className="chip-btn"
              onClick={() => handleStartMic()}
            >
              🔄 重试连接
            </button>
            <button
              type="button"
              className="chip-btn"
              onClick={() => {
                setActiveTab('settings');
                setDesktopSidebarOpen(true);
                setMobileSheetOpen(true);
              }}
            >
              ⚙️ 切换麦克风设备
            </button>
            <button type="button" onClick={() => setMicWarning(null)}>
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Main Studio Workspace: Desktop Docked Inspector + Full-Bleed 60/120fps Canvas */}
      <main className="studio-main-workspace">
        {desktopSidebarOpen && (
          <aside className="desktop-inspector-dock" aria-label="调音与律制控制面板">
            <nav className="dock-tab-nav">
              <button
                type="button"
                className={`dock-tab-btn ${activeTab === 'temperament' ? 'active' : ''}`}
                onClick={() => setActiveTab('temperament')}
              >
                🎼 律制调音
              </button>
              <button
                type="button"
                className={`dock-tab-btn ${activeTab === 'drone' ? 'active' : ''}`}
                onClick={() => setActiveTab('drone')}
              >
                🔊 伴奏音
              </button>
              <button
                type="button"
                className={`dock-tab-btn ${activeTab === 'practice' ? 'active' : ''}`}
                onClick={() => setActiveTab('practice')}
              >
                🎻 练习/试音
              </button>
              <button
                type="button"
                className={`dock-tab-btn ${activeTab === 'settings' ? 'active' : ''}`}
                onClick={() => setActiveTab('settings')}
              >
                ⚙️ 设置
              </button>
            </nav>

            <div className="dock-scroll-body">{renderTabPanelContent()}</div>
          </aside>
        )}

        {/* Primary 60/120fps GPU Canvas Stage */}
        <section className="canvas-viewport-wrapper" aria-label="实时音高与律制对比画布">
          <PitchCanvas
            engine={engine}
            config={canvasConfig}
            onTimeWindowChange={setTimeWindowSec}
          />
        </section>
      </main>

      {/* Mobile & Compact Tablet Slide-Up Bottom Sheet Drawer */}
      {mobileSheetOpen && (
        <div className="mobile-sheet-overlay" onClick={() => setMobileSheetOpen(false)}>
          <div
            className="mobile-bottom-sheet"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="移动端控制抽屉"
          >
            <div className="sheet-drag-header">
              <div className="sheet-grab-bar" />
              <div className="sheet-title-row">
                <strong>
                  {activeTab === 'temperament' && '🎼 律制体系与基准音校准'}
                  {activeTab === 'drone' && '🔊 持续参考伴奏音 (Drone)'}
                  {activeTab === 'practice' && '🎻 练习场景与指板触控'}
                  {activeTab === 'settings' && '⚙️ 视觉与拾音设置'}
                </strong>
                <button
                  type="button"
                  className="sheet-close-btn"
                  onClick={() => setMobileSheetOpen(false)}
                >
                  收起 ✕
                </button>
              </div>
            </div>
            <div className="sheet-scroll-content">{renderTabPanelContent()}</div>
          </div>
        </div>
      )}

      {/* Mobile Thumb-Friendly Bottom Navigation Bar (< 900px) */}
      <nav className="mobile-bottom-nav" aria-label="底部功能导航">
        <button
          type="button"
          className={`mobile-nav-item ${
            mobileSheetOpen && activeTab === 'temperament' ? 'active' : ''
          }`}
          onClick={() => handleMobileTabClick('temperament')}
        >
          <span className="nav-icon">🎼</span>
          <span className="nav-label">律制/{tonicDisplayName}调</span>
        </button>

        <button
          type="button"
          className={`mobile-nav-item ${
            mobileSheetOpen && activeTab === 'drone' ? 'active' : ''
          } ${droneActive ? 'has-live-dot' : ''}`}
          onClick={() => handleMobileTabClick('drone')}
        >
          <span className="nav-icon">🔊</span>
          <span className="nav-label">伴奏音</span>
        </button>

        <button
          type="button"
          className={`mobile-nav-item ${
            mobileSheetOpen && activeTab === 'practice' ? 'active' : ''
          }`}
          onClick={() => handleMobileTabClick('practice')}
        >
          <span className="nav-icon">🎻</span>
          <span className="nav-label">练习/试音</span>
        </button>

        <button
          type="button"
          className={`mobile-nav-item ${
            mobileSheetOpen && activeTab === 'settings' ? 'active' : ''
          }`}
          onClick={() => handleMobileTabClick('settings')}
        >
          <span className="nav-icon">⚙️</span>
          <span className="nav-label">设置</span>
        </button>
      </nav>
    </div>
  );
};
