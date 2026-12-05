// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {assert, assertApprox, assertEqual, test} from './harness.js';
import {
    EASINGS,
    asymBell,
    clamp,
    cubicBezier,
    lerp,
    smoothstep,
    subRange,
} from '../src/lib/motion.js';
import {
    computeCoverScale,
    computeRotationAngle,
    createTurnContext,
    dimensionsMatchRotation,
} from '../src/lib/geometry.js';
import {
    createPreviewTimings,
    evaluatePreviewStage,
} from '../src/lib/previewChoreography.js';
import {DEFAULT_CONFIG} from '../src/effects/catalog.js';
import {getEffect} from '../src/effects/index.js';

test('motion: clamp, lerp, smoothstep, subRange endpoints', () => {
    assertEqual(clamp(-2, 0, 1), 0);
    assertEqual(clamp(5, 0, 1), 1);
    assertApprox(lerp(10, 20, 0.25), 12.5);
    assertEqual(smoothstep(0.2, 0.8, 0.1), 0);
    assertEqual(smoothstep(0.2, 0.8, 0.9), 1);
    assertApprox(smoothstep(0.2, 0.8, 0.5), 0.5);
    assertEqual(subRange(0.1, 0.2, 0.6), 0);
    assertApprox(subRange(0.4, 0.2, 0.6), 0.5);
    assertEqual(subRange(0.8, 0.2, 0.6), 1);
});

test('motion: asymBell is 0 at endpoints and peaks at 1.0 at target peak', () => {
    assertEqual(asymBell(0, 0.36), 0);
    assertEqual(asymBell(1, 0.36), 0);
    assertApprox(asymBell(0.36, 0.36), 1.0, 1e-6);
    assert(asymBell(0.2, 0.36) > 0 && asymBell(0.2, 0.36) < 1);
    assert(asymBell(0.7, 0.36) > 0 && asymBell(0.7, 0.36) < 1);
});

test('motion: all EASINGS are monotonic and exact at 0 and 1', () => {
    for (const [name, fn] of Object.entries(EASINGS)) {
        assertEqual(fn(0), 0, `${name}(0)`);
        assertEqual(fn(1), 1, `${name}(1)`);
        let prev = 0;
        for (let i = 1; i <= 100; i++) {
            const v = fn(i / 100);
            assert(Number.isFinite(v), `${name} produced non-finite value`);
            assert(v >= prev - 1e-6, `${name} regressed at t=${i / 100}: ${prev} -> ${v}`);
            prev = v;
        }
    }
    const linear = cubicBezier(0, 0, 1, 1);
    assertApprox(linear(0.37), 0.37, 1e-4);
});

test('geometry: signed rotation angle covers all transform pairs', () => {
    assertEqual(computeRotationAngle(0, 0), 0);
    assertEqual(computeRotationAngle(0, 1), 90);
    assertEqual(computeRotationAngle(0, 2), 180);
    assertEqual(computeRotationAngle(0, 3), -90);
    assertEqual(computeRotationAngle(3, 0), 90);
    assertEqual(computeRotationAngle(1, 3), 180);
    assertEqual(computeRotationAngle(2, 1), -90);
});

test('geometry: dimensionsMatchRotation & coverScale', () => {
    assert(dimensionsMatchRotation(2256, 1504, 1504, 2256, 90));
    assert(dimensionsMatchRotation(2256, 1504, 1504, 2256, -90));
    assert(dimensionsMatchRotation(2256, 1504, 2256, 1504, 180));
    assert(!dimensionsMatchRotation(2256, 1504, 2256, 1504, 90));

    // Cover scale ensures scaled content >= container in both axes.
    const s = computeCoverScale(1880, 1880, 2256, 1504);
    assert(2256 * s >= 1880 - 1e-6);
    assert(1504 * s >= 1880 - 1e-6);

    const ctx = createTurnContext({
        oldWidth: 2256,
        oldHeight: 1504,
        newWidth: 1504,
        newHeight: 2256,
        angle: -90,
    });
    assertEqual(ctx.direction, -1);
    assertEqual(ctx.isQuarterTurn, true);
    assertEqual(ctx.isHalfTurn, false);
});

test('preview: virtual tablet choreography starts at exact net 0° (zero frame-0 jump)', () => {
    const effect = getEffect('floating-card');

    for (const angle of [90, -90, 180]) {
        const isQuarter = Math.abs(angle) === 90;
        const ctx = createTurnContext({
            oldWidth: 360,
            oldHeight: 240,
            newWidth: isQuarter ? 240 : 360,
            newHeight: isQuarter ? 360 : 240,
            angle,
            scale: 1,
        });

        const timings = createPreviewTimings(360, angle);
        const s0 = evaluatePreviewStage(0, timings, angle);
        const f0 = effect.evaluateFrame(s0.effectProgress, ctx, DEFAULT_CONFIG);

        // Net screen rotation at elapsed=0 must be 0° (pixel-identical to upright desktop!).
        assertApprox(s0.bezelRotZ + f0.clip.rotationZ + f0.oldLayer.rotationZ, 0, 1e-4, `net t=0 rot angle=${angle}`);
        assertApprox(s0.effectProgress, 0, 1e-4);

        // Right after hand turn completes, bezel rests at 0° while effect begins 0 -> 1.
        const sTurnEnd = evaluatePreviewStage(timings.turnMs, timings, angle);
        assertApprox(sTurnEnd.bezelRotZ, 0, 1e-4);
        assertApprox(sTurnEnd.effectProgress, 0, 1e-4);

        // End of effect reaches effectProgress=1 and holds it.
        const effectEndMs = timings.turnMs + timings.pauseMs + timings.effectMs;
        assertApprox(evaluatePreviewStage(effectEndMs, timings, angle).effectProgress, 1, 1e-4);
        assertApprox(evaluatePreviewStage(timings.totalMs, timings, angle).effectProgress, 1, 1e-4);

        // A turn that is not animated snaps to the new orientation after the pause.
        const instant = createPreviewTimings(0, angle);
        const instantStartMs = instant.turnMs + instant.pauseMs;
        assertApprox(evaluatePreviewStage(instantStartMs - 1, instant, angle).effectProgress, 0, 1e-4);
        assertApprox(evaluatePreviewStage(instantStartMs + 1, instant, angle).effectProgress, 1, 1e-4);
    }
});
