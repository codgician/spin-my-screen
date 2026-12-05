// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {EASINGS, asymBell, clamp, lerp, subRange} from '../lib/motion.js';
import {computeCoverScale} from '../lib/geometry.js';

/**
 * AOSP screen rotation choreography (frameworks/base core/res/res, main):
 * `config_screen_rotation_total_90/180` turn the old and new frames together
 * with `@interpolator/screen_rotation`, while the new frame fades in after
 * `config_screen_rotation_fade_in_delay` over `config_screen_rotation_fade_in`
 * with `@interpolator/screen_rotation_alpha_in`. AOSP also fades the old frame
 * out over its first 116 ms; full-angle effects keep it opaque under the
 * fading new frame instead, so the turn never dips toward the backdrop.
 */
const AOSP_ROTATION = Object.freeze({
    total90Ms: 283,
    total180Ms: 383,
    fadeInDelayMs: 83,
    fadeInMs: 200,
});

function aospTotalMs(ctx) {
    return ctx.isHalfTurn ? AOSP_ROTATION.total180Ms : AOSP_ROTATION.total90Ms;
}

/**
 * Opacity of the incoming frame at progress `u` of a turn, keeping AOSP's
 * fade-in timing relative to AOSP's own duration for that turn.
 */
export function aospFadeIn(u, ctx) {
    const totalMs = aospTotalMs(ctx);
    const start = AOSP_ROTATION.fadeInDelayMs / totalMs;
    const end = (AOSP_ROTATION.fadeInDelayMs + AOSP_ROTATION.fadeInMs) / totalMs;
    return EASINGS.screenRotationFadeIn(subRange(u, start, end));
}

/**
 * Scheme C: Android Co-Rotate & Soften.
 *
 * AOSP's full-angle synchronized rotation with its exact timing and curves,
 * enhanced with uniform cover scaling (no stretched fonts), a gentle zoom-through
 * surge to tame corner voids, and a velocity-coupled soft blur at peak spin.
 */
export const AndroidCoRotateEffect = {
    id: 'android-corotate',

    requirements: Object.freeze({
        newFrame: true,
        waitForWindows: true,
    }),

    getDurationMs(ctx, config) {
        return Math.round(aospTotalMs(ctx) * clamp(config.durationScale ?? 1.0, 0.4, 3.0));
    },

    evaluateFrame(t, ctx, config) {
        const u = clamp(t, 0, 1);
        // Rotation and aspect morph share one curve so the frame's shape tracks its angle.
        const pTurn = EASINGS.screenRotation(u);
        const surge = asymBell(u, 0.38);

        const clipWidth = lerp(ctx.oldWidth, ctx.newWidth, pTurn);
        const clipHeight = lerp(ctx.oldHeight, ctx.newHeight, pTurn);
        const zoomScale = 1 + 0.08 * surge;

        const oldCover = computeCoverScale(clipWidth, clipHeight, ctx.oldWidth, ctx.oldHeight);
        const newCover = computeCoverScale(clipWidth, clipHeight, ctx.newWidth, ctx.newHeight);

        const newOpacity = aospFadeIn(u, ctx);
        const oldOpacity = newOpacity < 1 ? 1 : 0;

        const unit = ctx.unitScale ?? 1;
        const maxBlur = clamp(config.motionBlurRadius ?? 5.0, 0, 16) * unit;
        const blurRadius = maxBlur * asymBell(u, 0.35);

        return {
            backdrop: {
                opacity: 1,
                scale: lerp(1.04, 1.07, surge),
                blurRadius: clamp(config.backdropBlurRadius ?? 48, 0, 120) * unit,
                brightness: config.backdropBrightness ?? 0.42,
            },
            clip: {
                width: clipWidth,
                height: clipHeight,
                rotationZ: ctx.angle * (1 - pTurn),
                scaleX: zoomScale,
                scaleY: zoomScale,
                cornerRadius: 12 * unit * surge,
                shadowOpacity: 0.25 * surge,
                opacity: 1,
            },
            oldLayer: {
                width: ctx.oldWidth,
                height: ctx.oldHeight,
                rotationZ: 0,
                scaleX: oldCover,
                scaleY: oldCover,
                opacity: oldOpacity,
                blurRadius,
            },
            newLayer: {
                width: ctx.newWidth,
                height: ctx.newHeight,
                rotationZ: 0,
                scaleX: newCover,
                scaleY: newCover,
                opacity: newOpacity,
                blurRadius,
            },
        };
    },
};
