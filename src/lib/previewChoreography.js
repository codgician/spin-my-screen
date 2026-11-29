// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {EASINGS, clamp, cubicBezier, lerp, smoothstep} from './motion.js';

const handTurnEase = cubicBezier(0.4, 0.0, 0.2, 1.0);

/**
 * Pure multi-phase choreography for Virtual Tablet Live Preview (Scheme 1).
 *
 * Timeline:
 *   1. Lift (180ms):   Screen lifts cleanly off the glass (scale 1 -> tabletScale)
 *                      with net rotation 0° (bezel = -angle, inner oldFrame = +angle),
 *                      so frame 0 is 100% pixel-identical to the live desktop.
 *   2. Turn (300/380ms): Virtual tablet chassis rotates -angle -> 0° rigidly
 *                      (simulating physical hand turn); content turns with the glass.
 *   3. Pause (90ms):   Brief realistic gravity-sensor beat before OS reacts.
 *   4. Effect (effectDurationMs): Exact production evaluateFrame(0 -> 1) plays
 *                      inside the now-stationary rotated virtual tablet!
 *   5. Hold (420ms):   Admire settled result in the rotated tablet.
 *   6. Exit (220ms):   Gentle fade back to the live desktop.
 */
export function createPreviewTimings(effectDurationMs, angle) {
    const liftMs = 180;
    const turnMs = Math.abs(angle) === 180 ? 380 : 300;
    const pauseMs = 90;
    const holdMs = 420;
    const exitMs = 220;
    const totalMs = liftMs + turnMs + pauseMs + effectDurationMs + holdMs + exitMs;

    return {
        liftMs,
        turnMs,
        pauseMs,
        effectMs: effectDurationMs,
        holdMs,
        exitMs,
        totalMs,
    };
}

/**
 * Embedded/sandbox variant without full-screen lift or fade-out exit so the
 * interactive tablet remains cleanly visible at progress 0 and 1.
 * Shared by both GTK4 prefs (EmbeddedPreviewCard) and browser preview (preview/app.js).
 */
export function createEmbeddedPreviewTimings(effectDurationMs, angle) {
    const full = createPreviewTimings(effectDurationMs, angle);
    return {
        ...full,
        liftMs: 0,
        exitMs: 0,
        totalMs: full.turnMs + full.pauseMs + full.effectMs + full.holdMs,
    };
}

export function evaluatePreviewStage(elapsedMs, timings, angle, tabletScale) {
    const tLiftEnd = timings.liftMs;
    const tTurnEnd = tLiftEnd + timings.turnMs;
    const tPauseEnd = tTurnEnd + timings.pauseMs;
    const tEffectEnd = tPauseEnd + timings.effectMs;
    const tHoldEnd = tEffectEnd + timings.holdMs;

    let bezelScale = tabletScale;
    let bezelRotZ = 0;
    let bezelBorderOpacity = 1;
    let scrimOpacity = 0.84;
    let effectProgress = 0;
    let overlayOpacity = 1;

    if (elapsedMs < tLiftEnd) {
        const p = EASINGS.smoothDecel(clamp(elapsedMs / timings.liftMs, 0, 1));
        bezelScale = lerp(1.0, tabletScale, p);
        bezelRotZ = -angle;
        bezelBorderOpacity = smoothstep(0.15, 0.9, elapsedMs / timings.liftMs);
        scrimOpacity = 0.84 * p;
        effectProgress = 0;
    } else if (elapsedMs < tTurnEnd) {
        const p = handTurnEase(clamp((elapsedMs - tLiftEnd) / timings.turnMs, 0, 1));
        bezelRotZ = -angle * (1 - p);
        effectProgress = 0;
    } else if (elapsedMs < tPauseEnd) {
        bezelRotZ = 0;
        effectProgress = 0;
    } else if (elapsedMs < tEffectEnd) {
        bezelRotZ = 0;
        effectProgress = clamp((elapsedMs - tPauseEnd) / Math.max(1, timings.effectMs), 0, 1);
    } else if (elapsedMs < tHoldEnd) {
        bezelRotZ = 0;
        effectProgress = 1;
    } else {
        const p = smoothstep(0, 1, clamp((elapsedMs - tHoldEnd) / timings.exitMs, 0, 1));
        bezelRotZ = 0;
        effectProgress = 1;
        overlayOpacity = 1 - p;
    }

    return {
        bezelScale,
        bezelRotZ,
        bezelBorderOpacity,
        scrimOpacity,
        effectProgress,
        overlayOpacity,
    };
}
