import React, { useEffect, useRef, useState, useCallback } from 'react';
import { AudioEngine } from '../audio/audioEngine';
import {
  TemperamentType,
  NoteNamingMode,
  InstrumentPreset,
  INSTRUMENT_PRESETS,
  IS_BLACK_KEY,
  formatMidiNoteName,
  formatPitchClassName,
  getTemperamentCentsOffset,
  getTemperamentRatioLabel
} from '../audio/temperament';

export interface PitchCanvasConfig {
  referenceA4: number;
  temperament: TemperamentType;
  tonicPitchClass: number;
  namingMode: NoteNamingMode;
  useFlats: boolean;
  instrument: InstrumentPreset;
  showDualTemperamentGrid: boolean;
  showInTuneCorridor: boolean;
  showTelemetryFps: boolean;
  inTuneToleranceCents: number;
  timeWindowSec: number;
  touchSynthMode: boolean;
  touchAudioMonitor: boolean;
}

interface PitchCanvasProps {
  engine: AudioEngine;
  config: PitchCanvasConfig;
  onTimeWindowChange?: (sec: number) => void;
}

interface ViewportCamera {
  centerMidi: number;       // Current vertical center MIDI note
  targetCenterMidi: number; // Smooth auto-follow target
  spanSemitones: number;    // Visible vertical semitones (8..36)
  timeWindowMs: number;     // Visible horizontal time span (3000..25000ms)
  historyOffsetMs: number;  // 0 = LIVE, >0 = looking back in time
  autoFollow: boolean;
}

function centsToColor(cents: number, tolerance: number): string {
  const abs = Math.abs(cents);
  if (abs <= tolerance) {
    return '#10b981'; // Emerald In-Tune
  }
  if (cents > 0) {
    // Sharp: Amber -> Coral Red
    return abs <= tolerance * 2.2 ? '#f59e0b' : '#f43f5e';
  }
  // Flat: Sky Cyan -> Indigo
  return abs <= tolerance * 2.2 ? '#38bdf8' : '#6366f1';
}

function centsToGlowColor(cents: number, tolerance: number): string {
  const abs = Math.abs(cents);
  if (abs <= tolerance) {
    return 'rgba(16, 185, 129, 0.35)';
  }
  if (cents > 0) {
    return abs <= tolerance * 2.2 ? 'rgba(245, 158, 11, 0.32)' : 'rgba(244, 63, 94, 0.35)';
  }
  return abs <= tolerance * 2.2 ? 'rgba(56, 189, 248, 0.32)' : 'rgba(99, 102, 241, 0.35)';
}

export const PitchCanvas: React.FC<PitchCanvasProps> = ({
  engine,
  config
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Store latest config in a ref so the 60/120fps rAF loop reads it with zero re-subscription overhead
  const configRef = useRef<PitchCanvasConfig>(config);
  configRef.current = config;

  const preset = INSTRUMENT_PRESETS[config.instrument];
  const cameraRef = useRef<ViewportCamera>({
    centerMidi: preset.defaultCenterMidi,
    targetCenterMidi: preset.defaultCenterMidi,
    spanSemitones: preset.defaultSpanSemitones,
    timeWindowMs: config.timeWindowSec * 1000,
    historyOffsetMs: 0,
    autoFollow: true
  });

  // Lightweight UI overlay state (only updates when user toggles auto-follow or history scrubbing)
  const [autoFollowUi, setAutoFollowUi] = useState(true);
  const [isLookingAtHistory, setIsLookingAtHistory] = useState(false);

  // Sync instrument preset default center when instrument changes
  useEffect(() => {
    const info = INSTRUMENT_PRESETS[config.instrument];
    cameraRef.current.targetCenterMidi = info.defaultCenterMidi;
    if (cameraRef.current.autoFollow) {
      cameraRef.current.centerMidi = info.defaultCenterMidi;
    }
  }, [config.instrument]);

  useEffect(() => {
    cameraRef.current.timeWindowMs = config.timeWindowSec * 1000;
  }, [config.timeWindowSec]);

  const snapToLiveAndAutoFollow = useCallback(() => {
    cameraRef.current.autoFollow = true;
    cameraRef.current.historyOffsetMs = 0;
    setAutoFollowUi(true);
    setIsLookingAtHistory(false);
  }, []);

  const adjustZoomSemitones = useCallback((delta: number) => {
    const cam = cameraRef.current;
    cam.spanSemitones = Math.max(8, Math.min(36, cam.spanSemitones + delta));
  }, []);

  // Main 60/120fps Canvas Render & ResizeObserver Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let width = 800;
    let height = 500;
    let dpr = 1;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(280, Math.floor(rect.width));
      height = Math.max(220, Math.floor(rect.height));
      // Cap DPR at 2.0 on ultra-high-density mobile screens to guarantee 60/120fps fill rate
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };

    updateSize();
    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(container);

    let rafId = 0;
    let frameCount = 0;
    let lastFpsTick = performance.now();
    let measuredFps = 60;
    let smoothedFrameCostMs = 0.5;

    const renderFrame = (nowMs: number) => {
      const frameStart = performance.now();
      frameCount++;
      if (nowMs - lastFpsTick >= 500) {
        measuredFps = Math.round((frameCount * 1000) / (nowMs - lastFpsTick));
        frameCount = 0;
        lastFpsTick = nowMs;
      }

      const cfg = configRef.current;
      const cam = cameraRef.current;
      const rb = engine.ringBuffer;
      const ls = rb.liveStats;
      const isMobileCompact = width < 640;
      const isShortLandscape = height < 430;

      // Auto-follow camera logic: gently keep active pitch within middle 55% of vertical view
      if (cam.autoFollow && ls.active && ls.midiFloat > 24 && ls.midiFloat < 108) {
        const diff = ls.midiFloat - cam.targetCenterMidi;
        if (Math.abs(diff) > cam.spanSemitones * 0.24) {
          cam.targetCenterMidi = ls.midiFloat;
        } else {
          cam.targetCenterMidi += diff * 0.03;
        }
      }
      cam.centerMidi += (cam.targetCenterMidi - cam.centerMidi) * 0.12;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Layout dimensions
      const sidebarWidth = isMobileCompact ? 48 : 74;
      const plotLeft = sidebarWidth;
      const plotWidth = Math.max(100, width - sidebarWidth);
      const playheadX = plotLeft + plotWidth * (isMobileCompact ? 0.84 : 0.82);
      const pxPerSemitone = height / cam.spanSemitones;
      const minVisibleMidi = Math.floor(cam.centerMidi - cam.spanSemitones / 2) - 1;
      const maxVisibleMidi = Math.ceil(cam.centerMidi + cam.spanSemitones / 2) + 1;

      const midiToY = (midi: number): number => {
        return height * 0.5 - (midi - cam.centerMidi) * pxPerSemitone;
      };

      // 1. Background Fill
      ctx.fillStyle = '#070b12';
      ctx.fillRect(0, 0, width, height);

      // 2. Draw Horizontal Semitone Lanes & Dual Temperament Grid
      const instInfo = INSTRUMENT_PRESETS[cfg.instrument];

      for (let midi = minVisibleMidi; midi <= maxVisibleMidi; midi++) {
        if (midi < 12 || midi > 108) continue;
        const pitchClass = ((midi % 12) + 12) % 12;
        const isBlack = IS_BLACK_KEY[pitchClass];
        const isTonic = pitchClass === cfg.tonicPitchClass;
        const isActiveNote = ls.active && ls.nearestMidi === midi;

        const yEqual = midiToY(midi);
        const laneTop = yEqual - pxPerSemitone * 0.5;

        // Subtle lane zebra shading
        if (isActiveNote) {
          ctx.fillStyle = 'rgba(16, 185, 129, 0.06)';
          ctx.fillRect(plotLeft, laneTop, plotWidth, pxPerSemitone);
        } else if (isTonic) {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.035)';
          ctx.fillRect(plotLeft, laneTop, plotWidth, pxPerSemitone);
        } else if (isBlack) {
          ctx.fillStyle = 'rgba(15, 23, 42, 0.48)';
          ctx.fillRect(plotLeft, laneTop, plotWidth, pxPerSemitone);
        }

        // Compute active temperament target position for this MIDI note
        const tempOffsetCents = getTemperamentCentsOffset(
          midi,
          cfg.temperament,
          cfg.tonicPitchClass
        );
        const targetMidi = midi + tempOffsetCents / 100;
        const yTarget = midiToY(targetMidi);

        // Optional In-Tune Tolerance Corridor (±toleranceCents) around active note or tonic/scale notes
        if (cfg.showInTuneCorridor && (isActiveNote || (isTonic && pxPerSemitone >= 22))) {
          const corridorHalfPx = (cfg.inTuneToleranceCents / 100) * pxPerSemitone;
          ctx.fillStyle = isActiveNote
            ? 'rgba(16, 185, 129, 0.14)'
            : 'rgba(16, 185, 129, 0.055)';
          ctx.fillRect(plotLeft, yTarget - corridorHalfPx, plotWidth, corridorHalfPx * 2);
        }

        // If Just/Pythagorean is selected and has a non-zero offset, draw 12-TET reference dashed line
        if (cfg.temperament !== 'equal' && cfg.showDualTemperamentGrid && Math.abs(tempOffsetCents) > 0.5) {
          ctx.save();
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(plotLeft, yEqual);
          ctx.lineTo(width, yEqual);
          ctx.stroke();
          ctx.restore();
        }

        // Draw Primary Target Pitch Line (Solid)
        ctx.strokeStyle = isActiveNote
          ? 'rgba(52, 211, 153, 0.7)'
          : isTonic
          ? 'rgba(56, 189, 248, 0.42)'
          : isBlack
          ? 'rgba(51, 65, 85, 0.45)'
          : 'rgba(71, 85, 105, 0.55)';
        ctx.lineWidth = isActiveNote || isTonic ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(plotLeft, yTarget);
        ctx.lineTo(width, yTarget);
        ctx.stroke();

        // Draw temperament offset callout on the right side of the grid when zoomed in enough
        if (
          cfg.temperament !== 'equal' &&
          Math.abs(tempOffsetCents) > 0.5 &&
          pxPerSemitone >= (isMobileCompact ? 20 : 17)
        ) {
          const sign = tempOffsetCents > 0 ? '+' : '';
          const ratioStr = getTemperamentRatioLabel(midi, cfg.temperament, cfg.tonicPitchClass);
          ctx.fillStyle = isActiveNote ? '#6ee7b7' : 'rgba(148, 163, 184, 0.65)';
          ctx.font = `${isMobileCompact ? 9 : 10}px ui-monospace, SFMono-Regular, Consolas, monospace`;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          const labelText = isMobileCompact
            ? `${sign}${tempOffsetCents.toFixed(1)}¢`
            : `${ratioStr} (${sign}${tempOffsetCents.toFixed(1)}¢)`;
          ctx.fillText(labelText, width - 8, yTarget - 2);
        }
      }

      // 3. Draw Vertical Time Grid Lines
      const latestSampleTime = rb.count > 0
        ? rb.timestamps[(rb.writeIndex - 1 + rb.capacity) % rb.capacity]
        : nowMs;
      const baseEndTime = engine.getStatus().isPaused ? latestSampleTime : nowMs;
      const viewEndTime = baseEndTime - cam.historyOffsetMs;
      const pxPerMs = (playheadX - plotLeft) / cam.timeWindowMs;

      const stepSec = cam.timeWindowMs <= 6000 ? 1 : cam.timeWindowMs <= 14000 ? 2 : 4;
      const maxSteps = Math.ceil(cam.timeWindowMs / 1000);

      ctx.strokeStyle = 'rgba(30, 41, 59, 0.7)';
      ctx.fillStyle = 'rgba(100, 116, 139, 0.75)';
      ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';

      for (let s = 0; s <= maxSteps; s += stepSec) {
        const x = playheadX - s * 1000 * pxPerMs;
        if (x < plotLeft) break;
        ctx.lineWidth = s === 0 ? 1.5 : 1;
        ctx.strokeStyle = s === 0 ? 'rgba(56, 189, 248, 0.35)' : 'rgba(30, 41, 59, 0.65)';
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();

        if (s > 0 && x > plotLeft + 24) {
          const totalOffsetSec = s + cam.historyOffsetMs / 1000;
          ctx.fillText(`-${totalOffsetSec.toFixed(0)}s`, x, height - 6);
        }
      }

      // 4. Draw Vibrato Pitch Center Guide Line if sustained note is active
      if (ls.active && ls.noteDurationMs > 220 && cam.historyOffsetMs === 0) {
        const avgMidi = ls.targetMidiFloat + ls.avgCentsOnNote / 100;
        const yAvg = midiToY(avgMidi);
        const startX = Math.max(plotLeft, playheadX - Math.min(ls.noteDurationMs, 2500) * pxPerMs);
        ctx.save();
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(startX, yAvg);
        ctx.lineTo(playheadX, yAvg);
        ctx.stroke();
        ctx.restore();
      }

      // 5. Draw Main Real-Time Intonia Pitch Curve from RingBuffer
      const totalSamples = rb.count;
      if (totalSamples > 1) {
        const cap = rb.capacity;
        const windowStartMs = viewEndTime - cam.timeWindowMs * 1.05;
        const windowEndMs = viewEndTime + (width - playheadX) / Math.max(0.0001, pxPerMs);

        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        let prevX = 0;
        let prevY = 0;
        let prevMidi = 0;
        let prevTime = 0;
        let hasPrev = false;

        // Iterate backward from newest sample until before windowStartMs
        for (let i = 1; i <= totalSamples; i++) {
          const idx = (rb.writeIndex - i + cap) % cap;
          const t = rb.timestamps[idx];
          if (t > windowEndMs) continue;
          if (t < windowStartMs) break;

          const freq = rb.frequencies[idx];
          if (freq <= 0) {
            hasPrev = false;
            continue;
          }

          const midi = rb.midiPitches[idx];
          const cents = rb.centsDeviations[idx];
          const rms = rb.rmsLevels[idx];
          const x = playheadX - (viewEndTime - t) * pxPerMs;
          const y = midiToY(midi);

          if (hasPrev) {
            const dt = Math.abs(prevTime - t);
            const dMidi = Math.abs(prevMidi - midi);
            if (dt < 140 && dMidi < 3.5) {
              const strokeColor = centsToColor(cents, cfg.inTuneToleranceCents);
              const lineWidth = Math.max(2.2, Math.min(5.2, 2.3 + rms * 8.5));

              // Outer subtle glow pass
              ctx.strokeStyle = centsToGlowColor(cents, cfg.inTuneToleranceCents);
              ctx.lineWidth = lineWidth + 3.5;
              ctx.beginPath();
              ctx.moveTo(prevX, prevY);
              ctx.lineTo(x, y);
              ctx.stroke();

              // Crisp core intonation trace
              ctx.strokeStyle = strokeColor;
              ctx.lineWidth = lineWidth;
              ctx.beginPath();
              ctx.moveTo(prevX, prevY);
              ctx.lineTo(x, y);
              ctx.stroke();
            }
          }

          prevX = x;
          prevY = y;
          prevMidi = midi;
          prevTime = t;
          hasPrev = true;
        }
      }

      // 6. Draw Live Playhead Cursor Orb & Deviation Vector
      if (ls.active && cam.historyOffsetMs === 0) {
        const yLive = midiToY(ls.midiFloat);
        const yTarget = midiToY(ls.targetMidiFloat);
        const color = centsToColor(ls.centsFromTarget, cfg.inTuneToleranceCents);

        // Vertical deviation bar between current pitch and target pitch
        if (Math.abs(yLive - yTarget) > 2) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(playheadX, yTarget);
          ctx.lineTo(playheadX, yLive);
          ctx.stroke();
        }

        // Target anchor ring
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(playheadX, yTarget, 4.5, 0, Math.PI * 2);
        ctx.stroke();

        // Glowing live pitch orb
        ctx.fillStyle = centsToGlowColor(ls.centsFromTarget, cfg.inTuneToleranceCents);
        ctx.beginPath();
        ctx.arc(playheadX, yLive, 13, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(playheadX, yLive, 6, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        // Floating pill next to live orb showing exact note + cents
        const sign = ls.centsFromTarget > 0 ? '+' : '';
        const noteLabel = formatMidiNoteName(ls.nearestMidi, cfg.namingMode, cfg.useFlats);
        const pillText = `${noteLabel} ${sign}${ls.centsFromTarget.toFixed(0)}¢`;
        ctx.font = 'bold 11px ui-monospace, SFMono-Regular, Consolas, monospace';
        const pillW = Math.min(width - playheadX - 8, 72);
        if (pillW >= 54) {
          const pillX = playheadX + 10;
          const pillY = Math.max(18, Math.min(height - 18, yLive));
          ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(pillX, pillY - 11, pillW, 22, 6);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(pillText, pillX + pillW / 2, pillY);
        }
      }

      // 7. Draw Left Piano & Note Axis Sidebar (Drawn on top so pitch trace clips cleanly behind it)
      ctx.fillStyle = '#0b111e';
      ctx.fillRect(0, 0, sidebarWidth, height);

      for (let midi = minVisibleMidi; midi <= maxVisibleMidi; midi++) {
        if (midi < 12 || midi > 108) continue;
        const pitchClass = ((midi % 12) + 12) % 12;
        const isBlack = IS_BLACK_KEY[pitchClass];
        const isTonic = pitchClass === cfg.tonicPitchClass;
        const isActive = ls.active && ls.nearestMidi === midi;

        const yEqual = midiToY(midi);
        const keyTop = yEqual - pxPerSemitone * 0.5;
        const keyHeight = Math.max(2, pxPerSemitone - 1);

        // Key background
        if (isActive) {
          ctx.fillStyle = centsToColor(ls.centsFromTarget, cfg.inTuneToleranceCents);
        } else if (isTonic) {
          ctx.fillStyle = '#1e3a5f';
        } else if (isBlack) {
          ctx.fillStyle = '#111827';
        } else {
          ctx.fillStyle = '#1e293b';
        }
        ctx.fillRect(0, keyTop + 0.5, sidebarWidth - 2, keyHeight);

        // Piano black key visual accent bar on left edge
        ctx.fillStyle = isBlack ? '#030712' : '#cbd5e1';
        ctx.fillRect(0, keyTop + 0.5, isMobileCompact ? 5 : 7, keyHeight);

        // Open string badge indicator (e.g., G3, D4, A4, E5)
        const openStr = instInfo.openStrings.find((s) => s.midi === midi);
        if (openStr && pxPerSemitone >= 14) {
          ctx.fillStyle = '#f59e0b';
          ctx.fillRect(isMobileCompact ? 5 : 7, keyTop + 0.5, 3, keyHeight);
        }

        // Note label text
        if (pxPerSemitone >= 12 || pitchClass === 0 || isTonic || isActive) {
          const noteStr = formatMidiNoteName(midi, cfg.namingMode, cfg.useFlats);
          ctx.fillStyle = isActive
            ? '#04130e'
            : isTonic
            ? '#38bdf8'
            : isBlack
            ? '#94a3b8'
            : '#f1f5f9';
          ctx.font = `${isActive || isTonic ? 'bold ' : ''}${
            isMobileCompact ? 10 : 11
          }px ui-monospace, SFMono-Regular, Consolas, monospace`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(noteStr, isMobileCompact ? 10 : 13, yEqual);

          if (!isMobileCompact && openStr && pxPerSemitone >= 18) {
            ctx.fillStyle = isActive ? '#064e3b' : '#fbbf24';
            ctx.font = '9px system-ui, sans-serif';
            ctx.textAlign = 'right';
            ctx.fillText(openStr.label, sidebarWidth - 6, yEqual);
          }
        }
      }

      // Sidebar divider line
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sidebarWidth, 0);
      ctx.lineTo(sidebarWidth, height);
      ctx.stroke();

      // 8. Draw Direct-Canvas Zero-Allocation Live Tuner HUD Card (Top-Left of Plot Area)
      const hudX = plotLeft + (isMobileCompact ? 8 : 14);
      const hudY = isShortLandscape ? 6 : isMobileCompact ? 8 : 12;
      const hudW = isMobileCompact ? Math.min(256, plotWidth - 16) : 368;
      const hudH = isShortLandscape ? 66 : isMobileCompact ? 86 : 100;

      ctx.fillStyle = 'rgba(11, 17, 30, 0.88)';
      ctx.strokeStyle = ls.active
        ? centsToColor(ls.centsFromTarget, cfg.inTuneToleranceCents)
        : 'rgba(51, 65, 85, 0.8)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(hudX, hudY, hudW, hudH, 10);
      ctx.fill();
      ctx.stroke();

      if (ls.active) {
        const noteStr = formatMidiNoteName(ls.nearestMidi, cfg.namingMode, cfg.useFlats);
        const color = centsToColor(ls.centsFromTarget, cfg.inTuneToleranceCents);
        const sign = ls.centsFromTarget > 0 ? '+' : '';

        // Big Note Name
        ctx.fillStyle = color;
        ctx.font = `bold ${isMobileCompact ? 22 : 28}px ui-monospace, SFMono-Regular, Consolas, monospace`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(noteStr, hudX + 12, hudY + 9);

        // Cent Deviation Value (Top Right)
        ctx.fillStyle = '#f8fafc';
        ctx.font = `bold ${isMobileCompact ? 15 : 19}px ui-monospace, SFMono-Regular, Consolas, monospace`;
        ctx.textAlign = 'right';
        ctx.fillText(`${sign}${ls.centsFromTarget.toFixed(1)} ¢`, hudX + hudW - 12, hudY + 10);

        // Frequency & Temperament Offset Line (Dedicated non-overlapping middle-top position)
        ctx.fillStyle = '#94a3b8';
        ctx.font = `${isMobileCompact ? 10 : 11}px ui-monospace, SFMono-Regular, Consolas, monospace`;
        ctx.textAlign = 'left';
        const tempSign = ls.temperamentOffsetCents > 0 ? '+' : '';
        const freqText = isMobileCompact
          ? `${ls.freq.toFixed(1)}Hz / 目标 ${ls.targetFreqHz.toFixed(1)}Hz`
          : `实测 ${ls.freq.toFixed(1)}Hz · 目标 ${ls.targetFreqHz.toFixed(1)}Hz (${tempSign}${ls.temperamentOffsetCents.toFixed(1)}¢)`;
        ctx.fillText(freqText, hudX + (isMobileCompact ? 70 : 80), hudY + (isMobileCompact ? 14 : 15));

        // Linear Cent Gauge Bar (-50c .. 0 .. +50c)
        const barX = hudX + 12;
        const barY = hudY + (isShortLandscape ? 42 : isMobileCompact ? 46 : 52);
        const barW = hudW - 24;
        const barH = 7;

        ctx.fillStyle = '#1e293b';
        ctx.beginPath();
        ctx.roundRect(barX, barY, barW, barH, 3.5);
        ctx.fill();

        // Green in-tune tolerance center zone on gauge bar
        const tolFrac = cfg.inTuneToleranceCents / 50;
        const centerBarX = barX + barW * 0.5;
        ctx.fillStyle = 'rgba(16, 185, 129, 0.28)';
        ctx.fillRect(
          centerBarX - barW * 0.5 * tolFrac,
          barY,
          barW * tolFrac,
          barH
        );

        // Active deviation fill from center
        const clampedCents = Math.max(-50, Math.min(50, ls.centsFromTarget));
        const offsetPx = (clampedCents / 50) * (barW * 0.5);
        ctx.fillStyle = color;
        ctx.fillRect(
          offsetPx >= 0 ? centerBarX : centerBarX + offsetPx,
          barY,
          Math.max(2, Math.abs(offsetPx)),
          barH
        );

        // Center tick mark
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(centerBarX - 1, barY - 2, 2, barH + 4);

        // Bottom telemetry row: Vibrato / Mean Pitch Center / Session In-Tune %
        if (!isShortLandscape) {
          ctx.fillStyle = '#cbd5e1';
          ctx.font = `${isMobileCompact ? 10 : 11}px system-ui, -apple-system, sans-serif`;
          ctx.textAlign = 'left';
          const avgSign = ls.avgCentsOnNote > 0 ? '+' : '';
          const vibInfo =
            ls.vibratoRateHz > 0
              ? `揉弦 ${ls.vibratoRateHz.toFixed(1)}Hz (±${(ls.vibratoWidthCents * 0.5).toFixed(0)}¢)`
              : `稳定度 ±${ls.stabilityStdCents.toFixed(1)}¢`;
          ctx.fillText(
            `均值 ${avgSign}${ls.avgCentsOnNote.toFixed(1)}¢ · ${vibInfo}`,
            hudX + 12,
            hudY + hudH - 18
          );

          ctx.fillStyle = '#34d399';
          ctx.textAlign = 'right';
          ctx.fillText(
            `准音率 ${ls.sessionInTunePercent.toFixed(0)}%`,
            hudX + hudW - 12,
            hudY + hudH - 18
          );
        }
      } else {
        // Standby / Waiting for audio prompt
        ctx.fillStyle = '#e2e8f0';
        ctx.font = `bold ${isMobileCompact ? 13 : 15}px system-ui, -apple-system, sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        const status = engine.getStatus();
        const title = status.isPaused
          ? '⏸ 已暂停 · 左右拖拽画布可回看历史曲线'
          : status.sourceMode === 'mic'
          ? '🎙️ 麦克风已就绪 · 请奏响乐器或发声'
          : '🎻 等待音频信号 · 可开启仿真或触控试音';
        ctx.fillText(title, hudX + 12, hudY + 12);

        ctx.fillStyle = '#94a3b8';
        ctx.font = `${isMobileCompact ? 11 : 12}px system-ui, -apple-system, sans-serif`;
        const tonicName = formatPitchClassName(cfg.tonicPitchClass, cfg.namingMode, cfg.useFlats);
        const tempName =
          cfg.temperament === 'just'
            ? '纯律 Just'
            : cfg.temperament === 'pythagorean'
            ? '五度相生律 Pyth'
            : '十二平均律 12-TET';
        const subText =
          status.sourceMode === 'mic' && status.activeMicLabel
            ? `输入: ${status.activeMicLabel.slice(0, 26)} · ${tonicName}调 ${tempName}`
            : `基准 A4=${cfg.referenceA4}Hz · ${tonicName} 调 ${tempName} · 准音率 ${ls.sessionInTunePercent.toFixed(0)}%`;
        ctx.fillText(subText, hudX + 12, hudY + 35);

        // Live Microphone Input Level Meter bar in standby mode
        if (status.sourceMode === 'mic' && !isShortLandscape) {
          const meterX = hudX + 12;
          const meterY = hudY + 60;
          const meterW = hudW - 24;
          const meterH = 6;
          ctx.fillStyle = '#1e293b';
          ctx.beginPath();
          ctx.roundRect(meterX, meterY, meterW, meterH, 3);
          ctx.fill();

          const levelFrac = Math.min(1, Math.sqrt(Math.max(0, ls.rms) * 18));
          if (levelFrac > 0.01) {
            ctx.fillStyle = '#38bdf8';
            ctx.beginPath();
            ctx.roundRect(meterX, meterY, Math.max(4, meterW * levelFrac), meterH, 3);
            ctx.fill();
          }
        }
      }

      // 9. Optional Performance Telemetry Badge (Bottom-Left of Plot Area)
      const frameCost = performance.now() - frameStart;
      smoothedFrameCostMs = smoothedFrameCostMs * 0.9 + frameCost * 0.1;

      if (cfg.showTelemetryFps) {
        const badgeText = `${measuredFps} FPS · ${smoothedFrameCostMs.toFixed(2)}ms · RingBuf ${rb.count}`;
        ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        const bw = isMobileCompact ? 148 : 178;
        ctx.fillRect(plotLeft + 8, height - 24, bw, 18);
        ctx.fillStyle = '#64748b';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, plotLeft + 14, height - 15);
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
    };
  }, [engine]);

  // Unified Pointer & Touch Gesture Handlers (Pan, Scrub History, Pinch Zoom, Touch Synth)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let isDragging = false;
    let isTouchSynth = false;
    let startX = 0;
    let startY = 0;
    let startCenterMidi = 69;
    let startHistoryOffsetMs = 0;

    // Multi-touch pinch state
    const activePointers = new Map<number, { x: number; y: number }>();
    let initialPinchDistY = 0;
    let initialPinchSpan = 20;

    const yToMidiFloat = (clientY: number): number => {
      const rect = canvas.getBoundingClientRect();
      const relY = clientY - rect.top;
      const cam = cameraRef.current;
      const pxPerSemitone = rect.height / cam.spanSemitones;
      return cam.centerMidi + (rect.height * 0.5 - relY) / pxPerSemitone;
    };

    const handlePointerDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      const cfg = configRef.current;
      const cam = cameraRef.current;

      if (activePointers.size === 2) {
        // Two-finger pinch zoom start
        const pts = Array.from(activePointers.values());
        initialPinchDistY = Math.max(20, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
        initialPinchSpan = cam.spanSemitones;
        if (isTouchSynth) {
          engine.endTouchPitch();
          isTouchSynth = false;
        }
        return;
      }

      // Check if user wants interactive Fingerboard Touch Synth (either toggled on, or Alt+Click / Right-Click)
      if (cfg.touchSynthMode || e.altKey || e.button === 2) {
        isTouchSynth = true;
        const midi = yToMidiFloat(e.clientY);
        engine.beginTouchPitch(midi, cfg.touchAudioMonitor);
        return;
      }

      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startCenterMidi = cam.centerMidi;
      startHistoryOffsetMs = cam.historyOffsetMs;
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      const cam = cameraRef.current;

      if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        const dist = Math.max(20, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
        const scale = initialPinchDistY / dist;
        cam.spanSemitones = Math.max(8, Math.min(36, initialPinchSpan * scale));
        return;
      }

      if (isTouchSynth) {
        const midi = yToMidiFloat(e.clientY);
        engine.moveTouchPitch(midi);
        return;
      }

      if (!isDragging) return;
      const rect = canvas.getBoundingClientRect();
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      // Vertical drag pans pitch range
      if (Math.abs(dy) > 4) {
        const pxPerSemitone = rect.height / cam.spanSemitones;
        const deltaSemitones = dy / pxPerSemitone;
        const nextCenter = Math.max(24, Math.min(96, startCenterMidi + deltaSemitones));
        cam.centerMidi = nextCenter;
        cam.targetCenterMidi = nextCenter;
        if (cam.autoFollow) {
          cam.autoFollow = false;
          setAutoFollowUi(false);
        }
      }

      // Horizontal drag scrubs history timeline
      if (Math.abs(dx) > 6) {
        const pxPerMs = (rect.width * 0.8) / cam.timeWindowMs;
        const deltaMs = dx / Math.max(0.001, pxPerMs);
        const nextOffset = Math.max(0, Math.min(240000, startHistoryOffsetMs + deltaMs));
        cam.historyOffsetMs = nextOffset;
        setIsLookingAtHistory(nextOffset > 120);
      }
    };

    const handlePointerUpOrCancel = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      if (isTouchSynth && activePointers.size === 0) {
        engine.endTouchPitch();
        isTouchSynth = false;
      }
      if (activePointers.size === 0) {
        isDragging = false;
      }
    };

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cam = cameraRef.current;

      if (e.ctrlKey || e.metaKey) {
        // Zoom vertical pitch span
        const factor = e.deltaY > 0 ? 1.1 : 0.9;
        cam.spanSemitones = Math.max(8, Math.min(36, cam.spanSemitones * factor));
      } else if (e.shiftKey) {
        // Scrub history horizontally
        cam.historyOffsetMs = Math.max(0, Math.min(240000, cam.historyOffsetMs + e.deltaY * 12));
        setIsLookingAtHistory(cam.historyOffsetMs > 120);
      } else {
        // Default wheel: vertical pitch pan
        const step = (e.deltaY / 100) * 1.5;
        const nextCenter = Math.max(24, Math.min(96, cam.centerMidi - step));
        cam.centerMidi = nextCenter;
        cam.targetCenterMidi = nextCenter;
        if (cam.autoFollow) {
          cam.autoFollow = false;
          setAutoFollowUi(false);
        }
      }
    };

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerup', handlePointerUpOrCancel);
    canvas.addEventListener('pointercancel', handlePointerUpOrCancel);
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    canvas.addEventListener('contextmenu', handleContextMenu);

    return () => {
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerUpOrCancel);
      canvas.removeEventListener('pointercancel', handlePointerUpOrCancel);
      canvas.removeEventListener('wheel', handleWheel);
      canvas.removeEventListener('contextmenu', handleContextMenu);
    };
  }, [engine]);

  return (
    <div ref={containerRef} className="pitch-canvas-stage">
      <canvas ref={canvasRef} className="pitch-canvas-element" />

      {/* Lightweight floating camera & quick-action controls */}
      <div className="canvas-floating-controls">
        {(!autoFollowUi || isLookingAtHistory) && (
          <button
            type="button"
            className="canvas-pill-btn primary-pulse"
            onClick={snapToLiveAndAutoFollow}
            title="回到实时音高并开启自动跟随"
          >
            🎯 {isLookingAtHistory ? '回到实时 (LIVE)' : '开启自动跟随音高'}
          </button>
        )}

        <div className="canvas-zoom-group" aria-label="音域缩放">
          <button
            type="button"
            className="canvas-icon-btn"
            onClick={() => adjustZoomSemitones(-3)}
            title="放大音高网格 (Ctrl+滚轮 / 双指张开)"
          >
            ＋
          </button>
          <button
            type="button"
            className="canvas-icon-btn"
            onClick={() => adjustZoomSemitones(3)}
            title="缩小音高网格 (显示更宽音域)"
          >
            －
          </button>
        </div>
      </div>

      {config.touchSynthMode && (
        <div className="canvas-touch-banner">
          👆 指板触控试音模式已开启：在画布上按住并上下滑动即可实时发声并对比纯律/平均律音高线
        </div>
      )}
    </div>
  );
};
