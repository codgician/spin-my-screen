// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

/**
 * Per-rotation detection of lazily initialized offscreen effects, shared by
 * the controller, the GNOME shader effects, and tests. Zero platform/GI
 * dependencies.
 */

/** Corner radius (px) at or below which the rounded clip stays disabled. */
export const ROUNDED_CLIP_MIN_RADIUS = 0.5;

/** Layer blur radius (px) at or below which the soft blur stays disabled. */
export const SOFT_BLUR_MIN_RADIUS = 0.25;

/** Progress samples taken across one rotation's timeline. */
export const RENDER_NEEDS_SAMPLES = 33;

/**
 * Sample an effect's whole timeline for one rotation and report which
 * offscreen effects it will enable, so the renderer primes exactly those (and
 * nothing else) before the timeline clock starts.
 *
 * @returns {{roundedClip: boolean, layerBlur: boolean}}
 */
export function computeRenderNeeds(effect, ctx, config, samples = RENDER_NEEDS_SAMPLES) {
    const count = Math.max(2, samples);
    let maxCornerRadius = 0;
    let maxBlurRadius = 0;
    for (let i = 0; i < count; i++) {
        const {clip, oldLayer, newLayer} = effect.evaluateFrame(i / (count - 1), ctx, config);
        maxCornerRadius = Math.max(maxCornerRadius, clip.cornerRadius ?? 0);
        maxBlurRadius = Math.max(maxBlurRadius, oldLayer.blurRadius ?? 0, newLayer.blurRadius ?? 0);
    }
    return {
        roundedClip: maxCornerRadius > ROUNDED_CLIP_MIN_RADIUS,
        layerBlur: maxBlurRadius > SOFT_BLUR_MIN_RADIUS,
    };
}
