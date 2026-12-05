// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {clamp, cubicBezier} from './motion.js';

const handTurnEase = cubicBezier(0.4, 0.0, 0.2, 1.0);

/**
 * Virtual-tablet preview timeline shared by the GTK4 prefs preview
 * (EmbeddedPreviewCard) and the browser sandbox (preview/app.js):
 *   1. Turn (300/380 ms): the tablet chassis turns -angle -> 0° by hand with
 *      the content glued to its glass, so frame 0 shows the upright desktop.
 *   2. Pause (90 ms): the accelerometer beat before the OS reacts.
 *   3. Effect (effectDurationMs): production evaluateFrame(0 -> 1) inside the
 *      now-upright tablet; 0 ms snaps straight to the new orientation.
 *   4. Hold (420 ms): the settled result.
 */
export function createPreviewTimings(effectDurationMs, angle) {
    const turnMs = Math.abs(angle) === 180 ? 380 : 300;
    const pauseMs = 90;
    const holdMs = 420;
    return {
        turnMs,
        pauseMs,
        effectMs: effectDurationMs,
        holdMs,
        totalMs: turnMs + pauseMs + effectDurationMs + holdMs,
    };
}

export function evaluatePreviewStage(elapsedMs, timings, angle) {
    const turn = handTurnEase(clamp(elapsedMs / timings.turnMs, 0, 1));
    const effectStartMs = timings.turnMs + timings.pauseMs;
    return {
        bezelRotZ: -angle * (1 - turn),
        effectProgress: clamp((elapsedMs - effectStartMs) / Math.max(1, timings.effectMs), 0, 1),
    };
}
