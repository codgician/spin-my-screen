// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {computeRotationAngle} from '../lib/geometry.js';

/**
 * GNOME Shell 51 / Mutter 51 platform adapter.
 *
 * Bridges Meta.OrientationManager emission hooks, multi-monitor safe GPU
 * snapshots, Wayland window resize settle barriers, and Clutter.Timeline onto
 * the pure-JS RotationController.
 */
export class MutterPlatformAdapter {
    constructor(renderer) {
        this._renderer = renderer;
        this._monitors = global.backend.get_monitor_manager();
        this._orientation = global.backend.get_orientation_manager();
        this._lastOrientation = this._monitors.get_panel_orientation_managed()
            ? this._orientation.get_orientation()
            : Meta.Orientation.NORMAL;
        this._hooks = new Map();
        this._afterHandlers = [];
        this._controller = null;
        this._lastSessionMode = Main.sessionMode.currentMode;
    }

    attach(controller) {
        this._controller = controller;
        this._lastSessionMode = Main.sessionMode.currentMode;

        for (const signal of ['orientation-changed', 'sensor-active']) {
            // Mutter connects its handler before extensions enable. An emission
            // hook fires synchronously before Mutter mutates stage/KMS geometry.
            const signalId = GObject.signal_lookup(signal, Meta.OrientationManager.$gtype);
            const hookId = GObject.signal_add_emission_hook(signalId, 0, (_hint, [source]) => {
                if (source === this._orientation)
                    this._handleOrientationSignal();
                return true;
            });
            this._hooks.set(signalId, hookId);
            this._afterHandlers.push(this._orientation.connect_after(signal, () => {
                this._controller?.cancelPendingIfUnused();
            }));
        }

        this._monitors.connectObject(
            'notify::panel-orientation-managed', () => {
                if (!this._monitors.get_panel_orientation_managed())
                    this._lastOrientation = Meta.Orientation.NORMAL;
            },
            'monitors-changing', () => {
                this._handleMonitorsChanging();
            },
            this
        );

        Main.layoutManager.connectObject('monitors-changed', () => {
            this._controller?.onMonitorsChanged();
        }, this);

        Main.sessionMode.connectObject('updated', () => {
            const current = Main.sessionMode.currentMode;
            if (current !== this._lastSessionMode) {
                this._lastSessionMode = current;
                // Immediately drop any cached desktop/lockscreen frames across mode boundaries.
                this._controller?.abort();
            }
        }, this);
    }

    detach() {
        for (const [signalId, hookId] of this._hooks)
            GObject.signal_remove_emission_hook(signalId, hookId);
        this._hooks.clear();

        for (const handlerId of this._afterHandlers)
            this._orientation.disconnect(handlerId);
        this._afterHandlers = [];

        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._monitors.disconnectObject(this);
        this._controller = null;
        this._renderer.destroy();
    }

    isLocked() {
        return Main.sessionMode.isLocked || Main.sessionMode.currentMode === 'unlock-dialog';
    }

    animationsEnabled() {
        return St.Settings.get().enable_animations;
    }

    getMonitor(connector) {
        const index = this._monitors.get_monitor_for_connector(connector);
        if (index < 0)
            return null;
        const monitor = Main.layoutManager.monitors[index];
        if (!monitor)
            return null;
        const logical = this._monitors.get_logical_monitors()
            .find(output => output.get_number() === index);
        // Mirrored outputs share their scene with another physical screen.
        if (logical?.get_monitors().length !== 1)
            return null;
        return {
            index,
            connector,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
            scale: monitor.geometry_scale ?? 1,
        };
    }

    captureMonitor(monitor) {
        const rect = new Mtk.Rectangle({
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });
        try {
            return global.stage.paint_to_content(
                rect,
                monitor.scale ?? 1,
                null,
                Clutter.PaintFlag.NO_CURSORS
            );
        } catch (error) {
            console.warn(`Spin My Screen: stage capture failed: ${error.message}`);
            return null;
        }
    }

    captureUnderOverlay(monitor) {
        return this._renderer.withHiddenOverlay(() => this.captureMonitor(monitor));
    }

    mountFrozenOverlay(params) {
        // Keep the lock screen non-reactive so animations never swallow unlock input.
        this._renderer.mountFrozen({...params, reactive: !this.isLocked()});
    }

    preparePlayback(params) {
        this._renderer.preparePlayback(params);
    }

    applyFrame(frame, ctx) {
        this._renderer.applyFrame(frame, ctx);
    }

    destroyOverlay() {
        this._renderer.destroy();
    }

    /**
     * Wayland smart settle barrier:
     *   1. Always wait for the rebuilt output's first `after-paint` (crosses KMS stall).
     *   2. If resizing windows are tracked and `timeoutMs > 0`, wait until all of
     *      them emit `size-changed` (or `unmanaged`) plus one paint, capped by `timeoutMs`.
     *   3. Invoke `onReady()` from a low-priority GLib idle (never re-entrantly
     *      inside Clutter's `after-paint` cycle, so `paint_to_content` stays safe),
     *      i.e. only after pending default/idle-priority work has run: other
     *      extensions' monitors-changed rebuilds queue St restyles as idles, and
     *      draining them here puts them before the new-frame capture instead of
     *      inside the animation.
     */
    waitUntilSettled({connector, trackedWindows, timeoutMs, onReady}) {
        let finished = false;
        let firstPaintDone = false;
        let waitingPostResizePaint = false;
        let stageAfterPaintId = 0;
        let timeoutId = 0;
        let hardCapId = 0;
        let idleId = 0;
        let drainCapId = 0;
        const pendingWindows = new Set(trackedWindows);
        const windowSignals = [];

        const cleanup = () => {
            if (stageAfterPaintId) {
                global.stage.disconnect(stageAfterPaintId);
                stageAfterPaintId = 0;
            }
            if (timeoutId) {
                GLib.source_remove(timeoutId);
                timeoutId = 0;
            }
            if (hardCapId) {
                GLib.source_remove(hardCapId);
                hardCapId = 0;
            }
            if (idleId) {
                GLib.source_remove(idleId);
                idleId = 0;
            }
            if (drainCapId) {
                GLib.source_remove(drainCapId);
                drainCapId = 0;
            }
            for (const {win, id} of windowSignals) {
                try {
                    win.disconnect(id);
                } catch {
                    // Window may already be finalized.
                }
            }
            windowSignals.length = 0;
            pendingWindows.clear();
        };

        const fireReady = () => {
            if (finished)
                return;
            finished = true;
            cleanup();
            const handOver = () => {
                cleanup();
                onReady();
                return GLib.SOURCE_REMOVE;
            };
            idleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                idleId = 0;
                return handOver();
            });
            // Safety net in case a busy idle source starves the low-priority drain.
            drainCapId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                drainCapId = 0;
                return handOver();
            });
        };

        const checkWindowsReady = () => {
            if (finished || !firstPaintDone)
                return;
            if (pendingWindows.size === 0 && !waitingPostResizePaint) {
                // Wait one paint after windows commit so Shell + clients are rasterized.
                waitingPostResizePaint = true;
                global.stage.queue_redraw();
            }
        };

        if (timeoutMs > 0 && pendingWindows.size > 0) {
            for (const win of pendingWindows) {
                const markDone = () => {
                    pendingWindows.delete(win);
                    checkWindowsReady();
                };
                try {
                    windowSignals.push({win, id: win.connect('size-changed', markDone)});
                    windowSignals.push({win, id: win.connect('unmanaged', markDone)});
                } catch {
                    pendingWindows.delete(win);
                }
            }
        } else {
            pendingWindows.clear();
        }

        stageAfterPaintId = global.stage.connect('after-paint', (_stage, paintedView) => {
            if (paintedView.name !== connector)
                return;

            if (!firstPaintDone) {
                firstPaintDone = true;
                if (timeoutMs <= 0 || pendingWindows.size === 0) {
                    fireReady();
                    return;
                }
                // Start timeout AFTER the rebuilt StageView finishes its first paint
                // so a slow KMS modeset doesn't consume the client resize budget.
                timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
                    timeoutId = 0;
                    fireReady();
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }

            if (waitingPostResizePaint)
                fireReady();
        });

        // Safety net in case the connector never emits after-paint (e.g. DPMS off).
        const hardCapMs = Math.max(450, timeoutMs + 350);
        hardCapId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, hardCapMs, () => {
            hardCapId = 0;
            fireReady();
            return GLib.SOURCE_REMOVE;
        });

        return () => {
            finished = true;
            cleanup();
        };
    }

    /**
     * Tick every frame of the rotating output with the real time since the
     * previous frame (ms) until cancelled; the controller owns animation time.
     *
     * When the run queues one-time GPU work (a blurred backdrop FBO or
     * pre-blurred layer frames), ticking starts only after one warm-up paint of
     * the t=0 pose (identical to the frozen pose) so that work never eats
     * animation time. Runs without any start immediately.
     */
    startTimeline({connector, onFrame}) {
        const overlay = this._renderer.overlay;
        // Open-ended: a frame-clock ticker, not a duration.
        const timeline = Clutter.Timeline.new_for_actor(overlay, 1000);
        timeline.set_repeat_count(-1);

        let stopped = false;
        let afterPaintId = 0;
        let idleId = 0;
        let fallbackId = 0;

        const disarmStart = () => {
            if (afterPaintId) {
                global.stage.disconnect(afterPaintId);
                afterPaintId = 0;
            }
            if (idleId) {
                GLib.source_remove(idleId);
                idleId = 0;
            }
            if (fallbackId) {
                GLib.source_remove(fallbackId);
                fallbackId = 0;
            }
        };
        const start = () => {
            disarmStart();
            if (!stopped)
                timeline.start();
        };

        const newFrameId = timeline.connect('new-frame', clock => {
            if (!stopped)
                onFrame(clock.get_delta());
        });

        if (!this._renderer.needsWarmup) {
            timeline.start();
        } else {
            afterPaintId = global.stage.connect('after-paint', (_stage, paintedView) => {
                if (paintedView.name !== connector)
                    return;
                global.stage.disconnect(afterPaintId);
                afterPaintId = 0;
                // Start outside Clutter's paint cycle, before the next frame dispatch.
                idleId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
                    idleId = 0;
                    start();
                    return GLib.SOURCE_REMOVE;
                });
            });
            // Safety net in case the connector never repaints (e.g. DPMS off).
            fallbackId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                fallbackId = 0;
                start();
                return GLib.SOURCE_REMOVE;
            });
            overlay.queue_redraw();
        }

        return () => {
            if (stopped)
                return;
            stopped = true;
            disarmStart();
            timeline.disconnect(newFrameId);
            timeline.stop();
        };
    }

    computeTransformDelta(connector, oldTransform) {
        const newTransform = this._getViewTransform(connector);
        if (oldTransform === null || newTransform === null)
            return 0;
        // Only animate standard 90/180/270 rotations (skip mirrored/flipped transforms 4..7).
        if (oldTransform >= 4 || newTransform >= 4)
            return 0;
        return computeRotationAngle(oldTransform, newTransform);
    }

    _getViewTransform(connector) {
        const views = global.stage.peek_stage_views();
        const view = views.find(v => v.name === connector);
        return view ? view.get_transform() : null;
    }

    _handleMonitorsChanging() {
        const candidates = [];
        for (const output of this._monitors.get_monitors()) {
            if (!output.is_active())
                continue;
            const connector = output.get_connector();
            const monitor = this.getMonitor(connector);
            if (!monitor)
                continue;
            const transform = this._getViewTransform(connector);
            if (transform === null || transform >= 4)
                continue;
            candidates.push({
                connector,
                monitor,
                transform,
                // Track maximized/fullscreen/large windows in case this turns out to be a 90° turn.
                trackedWindows: this._collectResizingWindows(monitor, 90),
            });
        }
        if (candidates.length > 0)
            this._controller?.onMonitorsChanging(candidates);
    }

    _handleOrientationSignal() {
        const orientation = this._orientation.get_orientation();
        if (!this._monitors.get_panel_orientation_managed() ||
            orientation === Meta.Orientation.UNDEFINED ||
            orientation === this._lastOrientation)
            return;

        const output = this._monitors.get_monitors()
            .find(monitor => monitor.is_builtin() && monitor.is_active());
        if (!output)
            return;

        const connector = output.get_connector();
        const monitor = this.getMonitor(connector);
        if (!monitor)
            return;

        const from = Meta.orientation_to_transform(this._lastOrientation);
        const to = Meta.orientation_to_transform(orientation);
        const angle = computeRotationAngle(from, to);
        this._lastOrientation = orientation;

        if (angle === 0)
            return;

        const trackedWindows = this._collectResizingWindows(monitor, angle);
        this._controller?.onOrientationChanging({
            connector,
            angle,
            monitor,
            trackedWindows,
        });
    }

    _collectResizingWindows(monitor, angle) {
        // On the lock screen no desktop windows are visible; skip window settle waits.
        if (this.isLocked())
            return [];

        const isQuarterTurn = Math.abs(angle) === 90;
        const nextWidth = isQuarterTurn ? monitor.height : monitor.width;
        const nextHeight = isQuarterTurn ? monitor.width : monitor.height;
        const windows = [];

        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            if (!win || !actor.visible || !win.showing_on_its_workspace())
                continue;
            if (win.get_monitor() !== monitor.index)
                continue;
            const type = win.get_window_type();
            if (type !== Meta.WindowType.NORMAL && type !== Meta.WindowType.DIALOG)
                continue;

            const rect = win.get_frame_rect();
            const willResize = win.is_fullscreen() ||
                win.is_maximized() ||
                win.get_maximize_flags() !== 0 ||
                rect.width > nextWidth ||
                rect.height > nextHeight;

            if (willResize)
                windows.push(win);
        }
        return windows;
    }
}
