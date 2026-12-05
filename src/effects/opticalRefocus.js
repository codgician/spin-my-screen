// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {EASINGS, clamp, lerp, smoothstep, subRange} from '../lib/motion.js';

/**
 * Scheme D: Optical Refocus.
 *
 * Calm, productivity-first transition inspired by macOS / visionOS focus shifts.
 * Avoids large-angle geometry mismatch entirely by exhaling the old screen with
 * a gentle shrink + blur + whisper-subtle directional tilt, then snapping the
 * new orientation sharply into focus.
 */
export const OpticalRefocusEffect = {
    id: 'optical-refocus',

    requirements: Object.freeze({
        newFrame: true,
        waitForWindows: true,
    }),

    getDurationMs(ctx, config) {
        // GNOME Shell's ANIMATION_TIME (overview) for the 90° pace.
        const base = ctx.isHalfTurn ? 300 : 250;
        return Math.round(base * clamp(config.durationScale ?? 1.0, 0.4, 3.0));
    },

    evaluateFrame(t, ctx, config) {
        const unit = ctx.unitScale ?? 1;
        const u = clamp(t, 0, 1);
        const dir = ctx.direction;
        const tilt = ctx.isHalfTurn ? 7 : 5;
        const maxBlur = clamp((config.motionBlurRadius ?? 5.0) * 1.6, 0, 20) * unit;

        const pOut = EASINGS.fastOutLinearIn(subRange(u, 0.0, 0.46));
        const oldRot = ctx.angle - dir * tilt * pOut;
        const oldScale = lerp(1.0, 0.96, pOut);
        const oldBlur = maxBlur * pOut;
        const oldOpacity = 1 - smoothstep(0.04, 0.46, u);

        const pIn = EASINGS.enterSettle(subRange(u, 0.16, 1.0));
        const newRot = dir * tilt * (1 - pIn);
        const newScale = lerp(1.035, 1.0, pIn);
        const newBlur = maxBlur * (1 - pIn);
        const newOpacity = smoothstep(0.16, 0.56, u);

        return {
            backdrop: {
                opacity: 1,
                scale: 1.04,
                blurRadius: clamp(config.backdropBlurRadius ?? 48, 0, 120) * unit,
                brightness: config.backdropBrightness ?? 0.35,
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
                scaleX: oldScale,
                scaleY: oldScale,
                opacity: oldOpacity,
                blurRadius: oldBlur,
            },
            newLayer: {
                width: ctx.newWidth,
                height: ctx.newHeight,
                rotationZ: newRot,
                scaleX: newScale,
                scaleY: newScale,
                opacity: newOpacity,
                blurRadius: newBlur,
            },
        };
    },
};
