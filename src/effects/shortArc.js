// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {EASINGS, asymBell, clamp, lerp} from '../lib/motion.js';

// Chromium ash/rotator/screen_rotation_animator.cc (main): kRotationDurationInMs
// for every turn, kRotationDegrees as the default arc, and FAST_OUT_LINEAR_IN
// for both rotation and opacity.
const CHROMEOS_ROTATION_MS = 250;

/**
 * Scheme B: ChromeOS Short-Arc Relay.
 *
 * Chromium Ash's ScreenRotationAnimator: instead of a full 90°/180° rigid
 * spin, the outgoing screen swings 20° along the turn direction while fading
 * out and the incoming screen sweeps the last 20° in, both on one 250 ms
 * FAST_OUT_LINEAR_IN tween. Zero distortion and comfortable even on 180° flips.
 */
export const ShortArcEffect = {
    id: 'short-arc',

    requirements: Object.freeze({
        newFrame: true,
        waitForWindows: true,
    }),

    getDurationMs(ctx, config) {
        return Math.round(CHROMEOS_ROTATION_MS * clamp(config.durationScale ?? 1.0, 0.4, 3.0));
    },

    evaluateFrame(t, ctx, config) {
        const u = clamp(t, 0, 1);
        const arc = clamp(config.shortArcDegrees ?? 20, 8, 45);
        const dir = ctx.direction;
        const p = EASINGS.fastOutLinearIn(u);

        // Old screen leaves its counter-rotated pose by `arc` toward 0.
        const oldRot = ctx.angle - dir * arc * p;
        // New screen arrives from +dir*arc -> 0 along the same direction.
        const newRot = dir * arc * (1 - p);
        // ChromeOS fades the old layer out over the opaque new one; drawing the
        // new layer on top with the complementary opacity composites identically.
        const newOpacity = p;
        const oldOpacity = p < 1 ? 1 : 0;

        const unit = ctx.unitScale ?? 1;
        const dip = asymBell(u, 0.32);

        return {
            backdrop: {
                opacity: 1,
                scale: lerp(1.04, 1.06, dip),
                blurRadius: clamp(config.backdropBlurRadius ?? 48, 0, 120) * unit,
                brightness: config.backdropBrightness ?? 0.38,
            },
            clip: {
                width: ctx.newWidth,
                height: ctx.newHeight,
                rotationZ: 0,
                scaleX: 1,
                scaleY: 1,
                cornerRadius: 0,
                shadowOpacity: 0,
                opacity: 1,
            },
            oldLayer: {
                width: ctx.oldWidth,
                height: ctx.oldHeight,
                rotationZ: oldRot,
                scaleX: 1,
                scaleY: 1,
                opacity: oldOpacity,
                blurRadius: 0,
            },
            newLayer: {
                width: ctx.newWidth,
                height: ctx.newHeight,
                rotationZ: newRot,
                scaleX: 1,
                scaleY: 1,
                opacity: newOpacity,
                blurRadius: 0,
            },
        };
    },
};
