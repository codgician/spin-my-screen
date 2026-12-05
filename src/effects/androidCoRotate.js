// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {EASINGS, asymBell, clamp, lerp, smoothstep} from '../lib/motion.js';
import {computeCoverScale} from '../lib/geometry.js';

/**
 * Scheme C: Android Co-Rotate & Soften.
 *
 * Full-angle synchronized rotation modeled after AOSP's ScreenRotationAnimation,
 * enhanced with uniform cover scaling (no stretched fonts), a gentle zoom-through
 * surge to tame corner voids, and a velocity-coupled soft blur at peak spin.
 */
export const AndroidCoRotateEffect = {
    id: 'android-corotate',

    requirements: Object.freeze({
        newFrame: true,
        waitForWindows: true,
        defaultBackdrop: 'blurred-frame',
    }),

    getDurationMs(ctx, config) {
        const base = ctx.isHalfTurn ? 430 : 350;
        return Math.round(base * clamp(config.durationScale ?? 1.0, 0.4, 3.0));
    },

    evaluateFrame(t, ctx, config) {
        const u = clamp(t, 0, 1);
        // Rotation and aspect morph share one curve so the frame's shape tracks its angle.
        const pTurn = EASINGS.spin(u);
        const surge = asymBell(u, 0.38);

        const clipWidth = lerp(ctx.oldWidth, ctx.newWidth, pTurn);
        const clipHeight = lerp(ctx.oldHeight, ctx.newHeight, pTurn);
        const zoomScale = 1 + 0.08 * surge;

        const oldCover = computeCoverScale(clipWidth, clipHeight, ctx.oldWidth, ctx.oldHeight);
        const newCover = computeCoverScale(clipWidth, clipHeight, ctx.newWidth, ctx.newHeight);

        const newOpacity = smoothstep(0.12, 0.56, u);
        const oldOpacity = 1 - smoothstep(0.56, 0.74, u);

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
