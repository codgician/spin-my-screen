// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {assert, assertEqual, test} from './harness.js';
import {DEFAULT_CONFIG} from '../src/effects/catalog.js';
import {getEffect} from '../src/effects/index.js';
import {RotationController, State} from '../src/core/controller.js';
import {createTurnContext} from '../src/lib/geometry.js';
import {MAX_FRAME_STEP_MS} from '../src/lib/motion.js';

function createMockPlatform() {
    const events = [];
    let animations = true;
    let overlayMounted = false;
    let monitor = {x: 0, y: 0, width: 2256, height: 1504, scale: 1.6};
    let captureSeq = 0;
    let settleCallback = null;
    let timelineCallbacks = null;
    let settleCancelled = 0;
    let timelineCancelled = 0;

    const platform = {
        events,
        setAnimationsEnabled(v) {
            animations = v;
        },
        setMonitor(next) {
            monitor = next;
        },
        get overlayMounted() {
            return overlayMounted;
        },
        get settleCancelled() {
            return settleCancelled;
        },
        get timelineCancelled() {
            return timelineCancelled;
        },
        triggerSettled() {
            const cb = settleCallback;
            settleCallback = null;
            cb?.();
        },
        // Deliver one frame `deltaMs` after the previous one.
        tickFrame(deltaMs) {
            timelineCallbacks?.onFrame(deltaMs);
        },
        // Tick like Clutter's frame clock at `hz` (integer-ms deltas, first tick 0) until
        // the controller cancels the ticker; returns frames delivered and real time elapsed.
        runTimelineToEnd(hz) {
            const periodMs = 1000 / hz;
            let frames = 0;
            let lastTickMs = 0;
            while (timelineCallbacks && frames < 1000) {
                const tickMs = Math.round(frames * periodMs);
                timelineCallbacks.onFrame(tickMs - lastTickMs);
                lastTickMs = tickMs;
                frames++;
            }
            return {frames, elapsedMs: lastTickMs};
        },
        animationsEnabled() {
            return animations;
        },
        getMonitor() {
            return monitor;
        },
        captureMonitor() {
            const tag = `frame-${++captureSeq}${overlayMounted ? '-with-overlay' : ''}`;
            events.push(`capture:${tag}`);
            return {tag};
        },
        captureUnderOverlay() {
            const tag = `new-frame-${++captureSeq}`;
            events.push(`captureUnderOverlay:${tag}`);
            return {tag};
        },
        mountFrozenOverlay({oldContent}) {
            overlayMounted = true;
            events.push(`mountFrozen:${oldContent.tag}`);
        },
        preparePlayback({oldContent, newContent, renderNeeds}) {
            events.push(`prepare:${oldContent.tag}->${newContent?.tag ?? 'live'}:blur=${renderNeeds?.layerBlurRadius}`);
        },
        applyFrame(frame) {
            events.push(`apply:${frame.clip.rotationZ.toFixed(1)}`);
        },
        destroyOverlay() {
            overlayMounted = false;
            events.push('destroyOverlay');
        },
        waitUntilSettled({onReady}) {
            settleCallback = onReady;
            events.push('waitSettle');
            return () => {
                settleCancelled++;
                settleCallback = null;
                events.push('cancelSettle');
            };
        },
        startTimeline({connector, onFrame}) {
            timelineCallbacks = {onFrame};
            events.push(`startTimeline:${connector}`);
            return () => {
                timelineCancelled++;
                timelineCallbacks = null;
                events.push('cancelTimeline');
            };
        },
    };

    return platform;
}

test('controller: full lifecycle IDLE -> PENDING -> SETTLING -> PLAYING -> IDLE', () => {
    const platform = createMockPlatform();
    const ctrl = new RotationController({platform, getConfig: () => DEFAULT_CONFIG});

    assertEqual(ctrl.state, State.IDLE);

    const started = ctrl.onOrientationChanging({
        connector: 'eDP-1',
        angle: 90,
        monitor: {x: 0, y: 0, width: 2256, height: 1504, scale: 1.6},
        trackedWindows: ['win1'],
    });
    assertEqual(started, true);
    assertEqual(ctrl.state, State.PENDING);

    // Mutter switches logical monitor to portrait.
    platform.setMonitor({x: 0, y: 0, width: 1504, height: 2256, scale: 1.6});
    assertEqual(ctrl.onMonitorsChanged(), true);
    assertEqual(ctrl.state, State.SETTLING);
    assertEqual(platform.overlayMounted, true);

    // Barrier completes -> captures under overlay -> starts timeline.
    platform.triggerSettled();
    assertEqual(ctrl.state, State.PLAYING);
    assert(platform.events.includes('captureUnderOverlay:new-frame-2'));
    assert(platform.events.includes('startTimeline:eDP-1'), 'startTimeline must receive rotating connector');
    // Default floating-card never blurs its layers, so nothing is pre-blurred.
    assert(platform.events.includes('prepare:frame-1->new-frame-2:blur=0'), 'preparePlayback must receive the run renderNeeds');

    platform.runTimelineToEnd(60);
    assertEqual(platform.events.at(-3), 'apply:0.0', 'last applied pose must be the t=1 pose');

    assertEqual(ctrl.state, State.IDLE);
    assertEqual(platform.overlayMounted, false);
});

test('controller: animation lasts its duration at any refresh rate', () => {
    const ctx = createTurnContext({oldWidth: 2256, oldHeight: 1504, newWidth: 1504, newHeight: 2256, angle: 90});
    const durationMs = getEffect('floating-card').getDurationMs(ctx, DEFAULT_CONFIG);
    for (const hz of [48, 60, 90, 120, 144, 165, 240]) {
        const platform = createMockPlatform();
        const ctrl = new RotationController({platform, getConfig: () => DEFAULT_CONFIG});
        ctrl.onOrientationChanging({
            connector: 'eDP-1',
            angle: 90,
            monitor: {x: 0, y: 0, width: 2256, height: 1504, scale: 1},
        });
        platform.setMonitor({x: 0, y: 0, width: 1504, height: 2256, scale: 1});
        ctrl.onMonitorsChanged();
        platform.triggerSettled();

        const {frames, elapsedMs} = platform.runTimelineToEnd(hz);
        const periodMs = 1000 / hz;
        assert(elapsedMs >= durationMs && elapsedMs < durationMs + periodMs + 1,
            `${hz} Hz: animation took ${elapsedMs} ms instead of ${durationMs} ms`);
        assert(frames >= Math.floor(durationMs / periodMs), `${hz} Hz: only ${frames} frames rendered`);
        assertEqual(platform.events.at(-3), 'apply:0.0', `${hz} Hz: last applied pose must be the t=1 pose`);
        assertEqual(ctrl.state, State.IDLE);
    }
});

test('controller: a compositor stall pauses the animation instead of skipping it', () => {
    const platform = createMockPlatform();
    const ctrl = new RotationController({platform, getConfig: () => DEFAULT_CONFIG});

    ctrl.onOrientationChanging({
        connector: 'eDP-1',
        angle: 90,
        monitor: {x: 0, y: 0, width: 2256, height: 1504, scale: 1},
    });
    platform.setMonitor({x: 0, y: 0, width: 1504, height: 2256, scale: 1});
    ctrl.onMonitorsChanged();
    platform.triggerSettled();

    // The first KMS commit after the rotation blocks the frame clock for 400 ms.
    platform.tickFrame(0);
    platform.tickFrame(400);
    const ctx = createTurnContext({oldWidth: 2256, oldHeight: 1504, newWidth: 1504, newHeight: 2256, angle: 90});
    const durationMs = getEffect('floating-card').getDurationMs(ctx, DEFAULT_CONFIG);
    assertEqual(ctrl.state, State.PLAYING, `one stalled frame must not finish a ${durationMs} ms animation`);
    const capped = getEffect('floating-card').evaluateFrame(MAX_FRAME_STEP_MS / durationMs, ctx, DEFAULT_CONFIG);
    assertEqual(platform.events.at(-1), `apply:${capped.clip.rotationZ.toFixed(1)}`,
        `a stalled frame must advance only ${MAX_FRAME_STEP_MS} ms of animation`);

    // The rest of the animation still plays frame by frame.
    const remainingFrames = Math.floor((durationMs - MAX_FRAME_STEP_MS) / (1000 / 60));
    assert(platform.runTimelineToEnd(60).frames >= remainingFrames, 'remaining animation must still be played');
    assertEqual(ctrl.state, State.IDLE);
});

test('controller: mid-flight interruption captures active visual frame BEFORE tearing down overlay', () => {
    const platform = createMockPlatform();
    const ctrl = new RotationController({platform, getConfig: () => DEFAULT_CONFIG});

    ctrl.onOrientationChanging({
        connector: 'eDP-1',
        angle: 90,
        monitor: {x: 0, y: 0, width: 2256, height: 1504, scale: 1},
    });
    platform.setMonitor({x: 0, y: 0, width: 1504, height: 2256, scale: 1});
    ctrl.onMonitorsChanged();
    platform.triggerSettled();
    platform.tickFrame(0);
    platform.tickFrame(140);
    assertEqual(ctrl.state, State.PLAYING);

    // User flips back mid-animation!
    ctrl.onOrientationChanging({
        connector: 'eDP-1',
        angle: -90,
        monitor: {x: 0, y: 0, width: 1504, height: 2256, scale: 1},
    });

    // Must capture WHILE overlay was still mounted, then cancel old timeline & destroy old overlay.
    const capIdx = platform.events.indexOf('capture:frame-3-with-overlay');
    const cancelIdx = platform.events.indexOf('cancelTimeline');
    const destroyIdx = platform.events.indexOf('destroyOverlay');
    assert(capIdx >= 0, 'expected capture while overlay still mounted');
    assert(capIdx < cancelIdx && cancelIdx < destroyIdx, 'capture must happen before teardown');
    assertEqual(ctrl.state, State.PENDING);
});

test('controller: stale async settle/timeline callbacks are ignored after abort()', () => {
    const platform = createMockPlatform();
    const ctrl = new RotationController({platform, getConfig: () => DEFAULT_CONFIG});

    let leakedReady = null;
    platform.waitUntilSettled = ({onReady}) => {
        leakedReady = onReady;
        return () => {};
    };

    ctrl.onOrientationChanging({
        connector: 'eDP-1',
        angle: 90,
        monitor: {x: 0, y: 0, width: 2256, height: 1504, scale: 1},
    });
    platform.setMonitor({x: 0, y: 0, width: 1504, height: 2256, scale: 1});
    ctrl.onMonitorsChanged();
    assertEqual(ctrl.state, State.SETTLING);

    ctrl.destroy();
    assertEqual(ctrl.state, State.IDLE);
    assertEqual(platform.overlayMounted, false);

    // Stale callback fires after disable/abort -> must be completely ignored.
    leakedReady();
    assertEqual(ctrl.state, State.IDLE);
    assertEqual(platform.overlayMounted, false);
});

test('controller: respects animateHalfTurn=false and animationsEnabled=false', () => {
    const platform = createMockPlatform();
    let cfg = {...DEFAULT_CONFIG, animateHalfTurn: false};
    const ctrl = new RotationController({platform, getConfig: () => cfg});

    assertEqual(ctrl.onOrientationChanging({
        connector: 'eDP-1',
        angle: 180,
        monitor: {x: 0, y: 0, width: 2256, height: 1504, scale: 1},
    }), false);
    assertEqual(ctrl.state, State.IDLE);

    cfg = {...DEFAULT_CONFIG, animateHalfTurn: true};
    platform.setAnimationsEnabled(false);
    assertEqual(ctrl.onOrientationChanging({
        connector: 'eDP-1',
        angle: 90,
        monitor: {x: 0, y: 0, width: 2256, height: 1504, scale: 1},
    }), false);
});

test('controller: onMonitorsChanging animates DisplayConfig rotations and ignores non-rotations', () => {
    const platform = createMockPlatform();
    let deltaAngle = 90;
    platform.computeTransformDelta = () => deltaAngle;
    const ctrl = new RotationController({platform, getConfig: () => DEFAULT_CONFIG});

    // Real 90° DisplayConfig rotation (e.g. GNOME Settings / TouchUp / devkit)
    assertEqual(ctrl.onMonitorsChanging([{
        connector: 'Meta-0',
        transform: 0,
        monitor: {x: 0, y: 0, width: 1200, height: 800, scale: 1.6},
        trackedWindows: [],
    }]), true);
    assertEqual(ctrl.state, State.PENDING);

    platform.setMonitor({x: 0, y: 0, width: 800, height: 1200, scale: 1.6});
    assertEqual(ctrl.onMonitorsChanged(), true);
    assertEqual(ctrl.state, State.SETTLING);
    platform.triggerSettled();
    assertEqual(ctrl.state, State.PLAYING);
    assert(platform.events.includes('startTimeline:Meta-0'), 'DisplayConfig rotation must pass connector to startTimeline');
    platform.runTimelineToEnd(60);
    assertEqual(ctrl.state, State.IDLE);

    // Non-rotation display change (e.g. resolution/scale change, deltaAngle === 0)
    deltaAngle = 0;
    ctrl.onMonitorsChanging([{
        connector: 'Meta-0',
        transform: 1,
        monitor: {x: 0, y: 0, width: 800, height: 1200, scale: 1.6},
        trackedWindows: [],
    }]);
    assertEqual(ctrl.onMonitorsChanged(), false);
    assertEqual(ctrl.state, State.IDLE);
    assertEqual(platform.overlayMounted, false);
});
