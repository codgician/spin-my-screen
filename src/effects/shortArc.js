// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {EASINGS, asymBell, clamp, lerp, smoothstep, subRange} from '../lib/motion.js';

/**
 * Scheme B: ChromeOS Short-Arc Relay.
 *
 * Inspired by Chromium Ash's ScreenRotationAnimator: instead of forcing a full
 * 90°/180° rigid spin across large 13" screens, the outgoing screen glides out
 * ~22° along the turn direction while the incoming screen sweeps cleanly in
 * along the same angular momentum. Zero distortion, minimal corner exposure,
 * ultra-snappy, and comfortable even on 180° flips.
 */
export const ShortArcEffect = {
    id: 'short-arc',

    requirements: Object.freeze({
        newFrame: true,
        waitForWindows: true,
        defaultBackdrop: 'blurred-frame',
    }),

    getDurationMs(ctx, config) {
        const base = ctx.isHalfTurn ? 320 : 280;
        return Math.round(base * clamp(config.durationScale ?? 1.0, 0.4, 3.0));
    },

    evaluateFrame(t, ctx, config) {
        const u = clamp(t, 0, 1);
        const baseArc = clamp(config.shortArcDegrees ?? 22, 8, 45);
        const arc = ctx.isHalfTurn ? Math.min(baseArc * 1.25, 45) : baseArc;
        const dir = ctx.direction;

        // Exit phase: old screen nudges in direction -dir (toward 0) and fades out.
        const pOut = EASINGS.exitPush(subRange(u, 0.0, 0.44));
        const oldRot = ctx.angle - dir * arc * pOut;
        const oldScale = lerp(1.0, 0.935, pOut);
        const oldOpacity = 1 - smoothstep(0.05, 0.44, u);

        // Enter phase: new screen glides in from +dir*arc -> 0 along the same direction.
        const pIn = EASINGS.enterSettle(subRange(u, 0.14, 1.0));
        const newRot = dir * arc * (1 - pIn);
        const newScale = lerp(0.93, 1.0, pIn);
        const newOpacity = smoothstep(0.14, 0.48, u);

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
                scaleX: oldScale,
                scaleY: oldScale,
                opacity: oldOpacity,
                blurRadius: 0,
            },
            newLayer: {
                width: ctx.newWidth,
                height: ctx.newHeight,
                rotationZ: newRot,
                scaleX: newScale,
                scaleY: newScale,
                opacity: newOpacity,
                blurRadius: 0,
            },
        };
    },
};
