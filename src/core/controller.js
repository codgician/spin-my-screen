// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {createTurnContext, dimensionsMatchRotation} from '../lib/geometry.js';
import {DEFAULT_CONFIG, resolveBackdropStyle} from '../effects/catalog.js';
import {getEffect, getEffectMeta} from '../effects/index.js';
import {computeRenderNeeds} from '../lib/renderNeeds.js';
import {advanceAnimationTime} from '../lib/motion.js';

export const State = Object.freeze({
    IDLE: 'IDLE',
    PENDING: 'PENDING',
    SETTLING: 'SETTLING',
    PLAYING: 'PLAYING',
});

/**
 * Platform-agnostic rotation transition state machine.
 *
 * Orchestrates:
 *   IDLE -> PENDING (pre-rotation capture)
 *        -> SETTLING (freeze counter-rotated oldFrame + wait for Wayland resize)
 *        -> PLAYING (offscreen capture of newFrame, one warm-up frame, then animation
 *           driven by stall-capped controller time)
 *        -> IDLE (full resource teardown)
 *
 * Uses a monotonic `runId` so stale async callbacks from aborted or interrupted
 * rotations can never leak or mutate newer runs.
 */
export class RotationController {
    /**
     * @param {object} deps
     * @param {object} deps.platform - Platform adapter (capture, settle, timeline, renderer)
     * @param {() => object} [deps.getConfig] - Returns current normalized config
     */
    constructor({platform, getConfig = () => DEFAULT_CONFIG}) {
        this._platform = platform;
        this._getConfig = getConfig;
        this._state = State.IDLE;
        this._runId = 0;
        this._pending = null;
        this._cancelSettle = null;
        this._cancelTimeline = null;
        this._hasOverlay = false;
    }

    get state() {
        return this._state;
    }

    get runId() {
        return this._runId;
    }

    /**
     * Called synchronously BEFORE Mutter applies an orientation change when
     * the target angle is already known (e.g. Meta.OrientationManager hook).
     *
     * Notice the ordering on mid-flight interruption: we capture the currently
     * visible stage (including any active overlay!) BEFORE tearing down the
     * previous run, so reversing mid-spin continues seamlessly without a jump.
     */
    onOrientationChanging({connector, angle, monitor, trackedWindows = []}) {
        const config = {...DEFAULT_CONFIG, ...this._getConfig()};
        if (angle === 0)
            return false;
        if (Math.abs(angle) === 180 && !config.animateHalfTurn) {
            this.abort();
            return false;
        }
        if (!this._platform.animationsEnabled()) {
            this.abort();
            return false;
        }

        // Capture BEFORE clearing any active overlay to preserve visual continuity
        // when the user flips back mid-animation.
        const oldContent = this._platform.captureMonitor(monitor);

        this._abortActiveRunOnly();
        const runId = ++this._runId;

        if (!oldContent) {
            this._state = State.IDLE;
            return false;
        }

        this._pending = {
            runId,
            kind: 'known-angle',
            connector,
            angle,
            oldWidth: monitor.width,
            oldHeight: monitor.height,
            scale: monitor.scale ?? 1,
            oldContent,
            trackedWindows,
        };
        this._state = State.PENDING;
        return true;
    }

    /**
     * Called on Meta.MonitorManager::monitors-changing (fires before Mutter
     * updates logical monitors, covering manual GNOME Settings rotation,
     * TouchUp rotate button, DisplayConfig D-Bus, and devkit virtual monitors).
     *
     * Because the target transform isn't known until `monitors-changed`, we
     * snapshot candidate monitors and resolve the actual rotation delta once
     * the new StageView transforms are published.
     */
    onMonitorsChanging(candidates) {
        // If OrientationManager already armed a pending capture for this change, keep it.
        if (this._state === State.PENDING && this._pending?.kind === 'known-angle')
            return true;
        if (!this._platform.animationsEnabled() || !candidates || candidates.length === 0)
            return false;

        const snapshots = [];
        for (const candidate of candidates) {
            const oldContent = this._platform.captureMonitor(candidate.monitor);
            if (!oldContent)
                continue;
            snapshots.push({
                connector: candidate.connector,
                oldTransform: candidate.transform,
                oldWidth: candidate.monitor.width,
                oldHeight: candidate.monitor.height,
                scale: candidate.monitor.scale ?? 1,
                oldContent,
                trackedWindows: candidate.trackedWindows ?? [],
            });
        }

        if (snapshots.length === 0)
            return false;

        this._abortActiveRunOnly();
        const runId = ++this._runId;
        this._pending = {
            runId,
            kind: 'detect-transform',
            snapshots,
        };
        this._state = State.PENDING;
        return true;
    }

    /**
     * Called after the orientation signal finishes without triggering a
     * monitor reconfiguration (e.g., cancelled or no-op signal).
     */
    cancelPendingIfUnused() {
        if (this._state === State.PENDING && this._pending?.kind === 'known-angle') {
            this._pending = null;
            this._state = State.IDLE;
        }
    }

    /**
     * Called on `monitors-changed` once Mutter has rebuilt logical monitors.
     */
    onMonitorsChanged() {
        if (this._state !== State.PENDING || !this._pending) {
            // An unrelated monitor change while settling/playing should tear down cleanly.
            if (this._state === State.SETTLING || this._state === State.PLAYING)
                this.abort();
            return false;
        }

        const pending = this._pending;
        this._pending = null;
        const {runId} = pending;
        if (runId !== this._runId)
            return false;

        const config = {...DEFAULT_CONFIG, ...this._getConfig()};
        const resolved = this._resolvePendingRotation(pending, config);
        if (!resolved) {
            this._state = State.IDLE;
            return false;
        }

        const {connector, angle, oldWidth, oldHeight, scale, oldContent, trackedWindows, monitor} = resolved;
        const effect = getEffect(config.effect);
        const effectMeta = getEffectMeta(effect.id);
        const backdropStyle = resolveBackdropStyle(effectMeta, config);
        const ctx = createTurnContext({
            oldWidth,
            oldHeight,
            newWidth: monitor.width,
            newHeight: monitor.height,
            angle,
            scale: monitor.scale ?? scale,
        });

        // Mount counter-rotated old snapshot immediately to mask layout churn.
        this._platform.mountFrozenOverlay({
            monitor,
            ctx,
            oldContent,
            backdropStyle,
            config,
        });
        this._hasOverlay = true;
        this._state = State.SETTLING;

        const timeoutMs = effect.requirements.waitForWindows
            ? Math.max(0, config.settleTimeoutMs ?? DEFAULT_CONFIG.settleTimeoutMs)
            : 0;

        this._cancelSettle = this._platform.waitUntilSettled({
            connector,
            trackedWindows: effect.requirements.waitForWindows ? trackedWindows : [],
            timeoutMs,
            onReady: () => {
                if (runId !== this._runId || this._state !== State.SETTLING)
                    return;
                this._cancelSettle = null;
                this._beginPlayback({
                    runId,
                    connector,
                    monitor,
                    ctx,
                    oldContent,
                    effect,
                    config,
                });
            },
        });

        return true;
    }

    _resolvePendingRotation(pending, config) {
        if (pending.kind === 'known-angle') {
            const monitor = this._platform.getMonitor(pending.connector);
            if (!monitor || !dimensionsMatchRotation(
                pending.oldWidth, pending.oldHeight, monitor.width, monitor.height, pending.angle))
                return null;
            return {...pending, monitor};
        }

        if (pending.kind === 'detect-transform') {
            for (const snap of pending.snapshots) {
                const monitor = this._platform.getMonitor(snap.connector);
                if (!monitor)
                    continue;
                const angle = this._platform.computeTransformDelta?.(snap.connector, snap.oldTransform) ?? 0;
                if (angle === 0)
                    continue;
                if (Math.abs(angle) === 180 && !config.animateHalfTurn)
                    continue;
                if (!dimensionsMatchRotation(snap.oldWidth, snap.oldHeight, monitor.width, monitor.height, angle))
                    continue;
                return {
                    connector: snap.connector,
                    angle,
                    oldWidth: snap.oldWidth,
                    oldHeight: snap.oldHeight,
                    scale: snap.scale,
                    oldContent: snap.oldContent,
                    trackedWindows: snap.trackedWindows,
                    monitor,
                };
            }
        }
        return null;
    }

    _beginPlayback({runId, connector, monitor, ctx, oldContent, effect, config}) {
        if (runId !== this._runId)
            return;

        let newContent = null;
        if (effect.requirements.newFrame) {
            // Same-tick offscreen capture with overlay momentarily hidden: 0 visible flicker.
            newContent = this._platform.captureUnderOverlay(monitor);
        }

        if (effect.requirements.newFrame && !newContent) {
            this.abort();
            return;
        }

        this._state = State.PLAYING;
        this._startTimeline({
            runId,
            connector,
            ctx,
            oldContent,
            newContent,
            effect,
            config,
        });
    }

    _startTimeline({runId, connector, ctx, oldContent, newContent, effect, config}) {
        const durationMs = Math.max(16, effect.getDurationMs(ctx, config));
        this._platform.preparePlayback({
            ctx,
            oldContent,
            newContent,
            // Sampled off the animation clock: the timeline has not started yet.
            renderNeeds: computeRenderNeeds(effect, ctx, config),
        });

        // Apply initial frame deterministically before the first tick.
        this._platform.applyFrame(effect.evaluateFrame(0, ctx, config), ctx);

        let elapsedMs = 0;
        this._cancelTimeline = this._platform.startTimeline({
            connector,
            onFrame: frameDeltaMs => {
                if (runId !== this._runId || this._state !== State.PLAYING)
                    return;
                elapsedMs = advanceAnimationTime(elapsedMs, frameDeltaMs);
                const progress = Math.min(1, elapsedMs / durationMs);
                this._platform.applyFrame(effect.evaluateFrame(progress, ctx, config), ctx);
                if (progress < 1)
                    return;
                this._abortActiveRunOnly();
                this._state = State.IDLE;
            },
        });
    }

    _abortActiveRunOnly() {
        this._pending = null;
        if (this._cancelSettle) {
            const cancel = this._cancelSettle;
            this._cancelSettle = null;
            cancel();
        }
        if (this._cancelTimeline) {
            const cancel = this._cancelTimeline;
            this._cancelTimeline = null;
            cancel();
        }
        this._teardownOverlay();
    }

    _teardownOverlay() {
        if (this._hasOverlay) {
            this._hasOverlay = false;
            this._platform.destroyOverlay();
        }
    }

    abort() {
        this._runId++;
        this._abortActiveRunOnly();
        this._state = State.IDLE;
    }

    destroy() {
        this.abort();
    }
}
