// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {EASINGS, asymBell, clamp, lerp} from '../lib/motion.js';
import {computeCoverScale} from '../lib/geometry.js';
import {aospFadeIn} from './androidCoRotate.js';

// A little longer than AOSP's 283/383 ms so the card lift reads as a lift.
const TURN_90_MS = 300;
const TURN_180_MS = 400;

/**
 * Scheme A: GNOME Floating Morph Card.
 *
 * Lifts the desktop slightly off the glass into a rounded, aspect-morphing card
 * over a blurred dimmed backdrop, co-rotating old and new frames in lockstep
 * with AOSP's rotation curve and fade timing, zero font stretching, and zero
 * mid-crossfade luminance dip.
 */
export const FloatingCardEffect = {
    id: 'floating-card',

    requirements: Object.freeze({
        newFrame: true,
        waitForWindows: true,
    }),

    getDurationMs(ctx, config) {
        const base = ctx.isHalfTurn ? TURN_180_MS : TURN_90_MS;
        return Math.round(base * clamp(config.durationScale ?? 1.0, 0.4, 3.0));
    },

    evaluateFrame(t, ctx, config) {
        const u = clamp(t, 0, 1);
        // Rotation and aspect morph share one curve so the card's shape tracks its angle.
        const pTurn = EASINGS.screenRotation(u);
        const dip = asymBell(u, 0.36);

        const unit = ctx.unitScale ?? 1;
        const dipScale = clamp(config.cardDipScale ?? 0.86, 0.65, 1.0);
        const maxRadius = clamp(config.cardCornerRadius ?? 28, 0, 64) * unit;

        const clipWidth = lerp(ctx.oldWidth, ctx.newWidth, pTurn);
        const clipHeight = lerp(ctx.oldHeight, ctx.newHeight, pTurn);
        const cardScale = 1 - (1 - dipScale) * dip;

        const oldCover = computeCoverScale(clipWidth, clipHeight, ctx.oldWidth, ctx.oldHeight);
        const newCover = computeCoverScale(clipWidth, clipHeight, ctx.newWidth, ctx.newHeight);

        // Keep the bottom layer opaque while the top layer fades 0 -> 1 so the
        // backdrop never bleeds through mid-crossfade (zero luminance dip).
        const newOpacity = aospFadeIn(u, ctx);
        const oldOpacity = newOpacity < 1 ? 1 : 0;

        return {
            backdrop: {
                opacity: 1,
                scale: lerp(1.04, 1.08, dip),
                blurRadius: clamp(config.backdropBlurRadius ?? 48, 0, 120) * unit,
                brightness: config.backdropBrightness ?? 0.42,
            },
            clip: {
                width: clipWidth,
                height: clipHeight,
                rotationZ: ctx.angle * (1 - pTurn),
                scaleX: cardScale,
                scaleY: cardScale,
                cornerRadius: maxRadius * dip,
                shadowOpacity: 0.52 * dip,
                opacity: 1,
            },
            oldLayer: {
                width: ctx.oldWidth,
                height: ctx.oldHeight,
                rotationZ: 0,
                scaleX: oldCover,
                scaleY: oldCover,
                opacity: oldOpacity,
                blurRadius: 0,
            },
            newLayer: {
                width: ctx.newWidth,
                height: ctx.newHeight,
                rotationZ: 0,
                scaleX: newCover,
                scaleY: newCover,
                opacity: newOpacity,
                blurRadius: 0,
            },
        };
    },
};
