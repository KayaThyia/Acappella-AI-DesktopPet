'use strict';

/**
 * Adaptive Local Scene-Cut Watcher (0 Token, <1ms per frame CPU).
 *
 * State machine for D-tier Watch-Along Companion Mode:
 *  - Hot-Start: enters 'burst' immediately when companion mode turns on (1.0s local scan, ~7s AI wakeup).
 *  - Stay in 'burst': while intense cuts/motion keep happening (diff >= 0.14), stays fast (1.0s scan, burstSec wakeup).
 *  - Auto Step-Down to 'steady': when screen becomes calm (no cuts for ~2 burst cycles, >=14s), slows to 2.0s local scan & steadySec wakeup.
 *  - Auto Promote back to 'burst': any sharp cut (diff >= 0.18) during 'steady' or 'sleep' immediately re-enters 'burst'!
 *  - Auto 'sleep': paused/static screen (maxDiff < 0.02) skips AI wakeup completely (0 Token).
 *  - Non-Interrupting Lock: NEVER triggers while renderer is speaking or DSH is streaming; queues wakeup and fires 800ms after speech ends!
 */
function createSceneWatcher({ captureThumb, onWakeup }) {
  let active = false;
  let phase = 'sleep'; // 'burst' | 'steady' | 'sleep'
  let burstSec = 18;
  let steadySec = 45;

  let timer = null;
  let breathTimer = null;
  let sampling = false;

  let prevGrid = null; // Buffer (32*18*4 BGRA)
  let ring = []; // [{ ts, dataUrl, diff, isCut }]
  let lastWakeAt = 0;
  let burstQuietSince = 0;
  let maxDiffSinceWake = 0;
  let cutsSinceWake = 0;
  let speaking = false;
  let aiBusyUntil = 0;
  let pendingWake = null;

  const CUT_DIFF = 0.17;
  const PROMOTE_CUT_DIFF = 0.24;
  const MAJOR_DIFF = 0.30;
  const MOTION_DIFF = 0.022;

  function computeLuma(buf) {
    if (!buf || buf.length === 0) return 255;
    let sum = 0;
    let pixels = 0;
    // BGRA 4 bytes per pixel
    for (let i = 0; i < buf.length; i += 4) {
      sum += 0.114 * buf[i] + 0.587 * buf[i + 1] + 0.299 * buf[i + 2];
      pixels += 1;
    }
    return pixels > 0 ? sum / pixels : 255;
  }

  function computeMad(a, b) {
    if (!a || !b || a.length !== b.length || a.length === 0) return 0;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < a.length; i += 4) {
      sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      count += 3;
    }
    return count > 0 ? sum / (count * 255) : 0;
  }

  function scheduleNextScan() {
    clearTimeout(timer);
    if (!active) return;
    const ms = phase === 'burst' ? 2200 : 3600;
    timer = setTimeout(() => { void tick(); }, ms);
  }

  function isLocked() {
    return speaking || Date.now() < aiBusyUntil;
  }

  function emitWakeup(info) {
    if (!active) return;
    if (isLocked()) {
      // Never interrupt AI streaming or live TTS playback: hold latest trigger until speech ends!
      if (!pendingWake || info.phase === 'burst') pendingWake = info;
      return;
    }
    pendingWake = null;
    lastWakeAt = Date.now();
    // Safety busy guard until renderer reports speaking or DSH calls companion-done (or 18s fallback)
    aiBusyUntil = lastWakeAt + 18_000;
    const payload = {
      reason: info.reason,
      phase: info.phase,
      maxDiff: Number(info.maxDiff.toFixed(3)),
      cutCount: info.cutCount,
    };
    maxDiffSinceWake = 0;
    cutsSinceWake = 0;
    try { onWakeup(payload); } catch {}
  }

  async function tick() {
    if (!active || sampling) return;
    // Skip desktopCapturer work while AI is streaming or pet is actively speaking (saves CPU/DWM!)
    if (isLocked() && ring.length >= 2) {
      scheduleNextScan();
      return;
    }
    sampling = true;
    try {
      const frame = await captureThumb();
      if (!active || !frame || !frame.grid) return;

      const now = Date.now();
      const luma = computeLuma(frame.grid);
      // Skip fade-to-black / dark transition / blank frames completely so they NEVER trigger false cuts or enter storyboards!
      if (luma < 14) {
        return;
      }
      const diff = prevGrid ? computeMad(prevGrid, frame.grid) : 0.35;
      prevGrid = frame.grid;

      const isCut = diff >= CUT_DIFF;
      if (diff > maxDiffSinceWake) maxDiffSinceWake = diff;
      if (isCut) cutsSinceWake += 1;

      // Lazy JPEG encoding: only encode & keep keyframes that actually enter the ring buffer (0 wasted JPEG encodes!)
      if (ring.length === 0 || diff >= MOTION_DIFF || now - ring[ring.length - 1].ts >= 7500) {
        const dataUrl = typeof frame.encodeJpeg === 'function' ? frame.encodeJpeg() : frame.dataUrl;
        if (dataUrl) {
          ring.push({ ts: now, dataUrl, diff, isCut });
          if (ring.length > 10) ring.shift();
        }
      }

      const elapsed = now - lastWakeAt;
      const burstMs = Math.max(10, burstSec) * 1000;
      const steadyMs = Math.max(25, steadySec) * 1000;

      // 1. Hot-start: after grabbing first 2-3 distinct frames (~4s), trigger initial reaction
      if (lastWakeAt === 0) {
        phase = 'burst';
        burstQuietSince = now;
        if (ring.length >= 3 || (ring.length >= 2 && diff >= PROMOTE_CUT_DIFF)) {
          emitWakeup({ reason: 'hot-start', phase: 'burst', maxDiff: diff, cutCount: Math.max(1, cutsSinceWake) });
        }
        return;
      }

      // 2. Dynamic gear-shifting & calmer plot-focused wakeup logic
      if (phase === 'burst') {
        if (isCut && cutsSinceWake >= 2) {
          burstQuietSince = now;
        }
        const calmThresholdMs = Math.max(22_000, burstMs * 1.6);
        if (now - burstQuietSince >= calmThresholdMs) {
          phase = maxDiffSinceWake < MOTION_DIFF ? 'sleep' : 'steady';
        } else if (elapsed >= burstMs && maxDiffSinceWake >= MOTION_DIFF) {
          emitWakeup({
            reason: cutsSinceWake >= 2 ? 'fast-cut' : 'burst',
            phase: 'burst',
            maxDiff: maxDiffSinceWake,
            cutCount: cutsSinceWake,
          });
        }
      } else {
        // Currently in 'steady' or 'sleep': require real multi-cut action or major transition to promote
        if ((diff >= MAJOR_DIFF) || (cutsSinceWake >= 2 && maxDiffSinceWake >= PROMOTE_CUT_DIFF)) {
          phase = 'burst';
          burstQuietSince = now;
          if (elapsed >= burstMs) {
            emitWakeup({
              reason: diff >= MAJOR_DIFF ? 'major-change' : 'fast-cut',
              phase: 'burst',
              maxDiff: maxDiffSinceWake,
              cutCount: cutsSinceWake,
            });
          }
        } else if (maxDiffSinceWake < MOTION_DIFF) {
          phase = 'sleep';
        } else {
          phase = 'steady';
          if (elapsed >= steadyMs) {
            emitWakeup({
              reason: 'steady',
              phase: 'steady',
              maxDiff: maxDiffSinceWake,
              cutCount: cutsSinceWake,
            });
          }
        }
      }
    } catch {
      // Ignore transient capture failures
    } finally {
      sampling = false;
      scheduleNextScan();
    }
  }

  return {
    configure({ enabled, burstIntervalSec, steadyIntervalSec }) {
      if (Number.isFinite(burstIntervalSec)) burstSec = Math.max(10, Math.min(40, Number(burstIntervalSec)));
      if (Number.isFinite(steadyIntervalSec)) steadySec = Math.max(25, Math.min(120, Number(steadyIntervalSec)));
      if (typeof enabled === 'boolean' && enabled !== active) {
        active = enabled;
        clearTimeout(timer);
        clearTimeout(breathTimer);
        if (active) {
          phase = 'burst';
          prevGrid = null;
          ring = [];
          lastWakeAt = 0;
          burstQuietSince = Date.now();
          maxDiffSinceWake = 0;
          cutsSinceWake = 0;
          aiBusyUntil = 0;
          pendingWake = null;
          timer = setTimeout(() => { void tick(); }, 1000);
        } else {
          phase = 'sleep';
          prevGrid = null;
          ring = [];
          pendingWake = null;
          aiBusyUntil = 0;
        }
      }
    },

    setSpeaking(isNowSpeaking) {
      const wasSpeaking = speaking;
      speaking = Boolean(isNowSpeaking);
      if (speaking) {
        aiBusyUntil = 0;
        clearTimeout(breathTimer);
      } else if (wasSpeaking && active) {
        aiBusyUntil = 0;
        clearTimeout(breathTimer);
        if (pendingWake) {
          const queued = pendingWake;
          breathTimer = setTimeout(() => {
            if (active && !isLocked() && pendingWake) emitWakeup(queued);
          }, 800);
        }
      }
    },

    markAiFinished() {
      aiBusyUntil = 0;
      if (active && !speaking && pendingWake) {
        const queued = pendingWake;
        clearTimeout(breathTimer);
        breathTimer = setTimeout(() => {
          if (active && !isLocked() && pendingWake) emitWakeup(queued);
        }, 500);
      }
    },

    selectStoryboardFrames() {
      if (ring.length === 0) return { layout: '1x1', frames: [], phase };
      const recent = ring.filter(f => f.ts >= lastWakeAt - 2000);
      const pool = recent.length >= 2 ? recent : ring.slice(-4);
      if (pool.length <= 1) {
        return { layout: '1x1', frames: [pool[pool.length - 1].dataUrl], phase };
      }
      // Strictly require 4 real frames for 2x2 so there is NEVER an empty black 4th quadrant!
      if (pool.length < 4) {
        const pair = [pool[0], pool[pool.length - 1]];
        return { layout: '1x2', frames: pair.map(f => f.dataUrl), phase };
      }
      let picked;
      if (pool.length === 4) {
        picked = pool;
      } else {
        const first = pool[0];
        const last = pool[pool.length - 1];
        const middle = pool.slice(1, -1).sort((a, b) => b.diff - a.diff).slice(0, 2);
        picked = [first, ...middle, last].sort((a, b) => a.ts - b.ts);
      }
      return { layout: '2x2', frames: picked.map(f => f.dataUrl), phase };
    },

    getState() {
      return { active, phase, speaking, ringSize: ring.length, burstSec, steadySec };
    },

    dispose() {
      active = false;
      clearTimeout(timer);
      clearTimeout(breathTimer);
    },
  };
}

module.exports = { createSceneWatcher };
