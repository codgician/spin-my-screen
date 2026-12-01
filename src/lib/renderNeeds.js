// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

/**
 * Per-rotation layer render planning shared by the controller, every
 * renderer (GNOME Shell, GTK preview, browser preview), and tests. Zero
 * platform/GI dependencies.
 *
 * Layers never blur per frame: each rotation pre-blurs its frames once at the
 * run's peak layer blur radius, and renderers crossfade from the sharp to the
 * pre-blurred texture by `layerBlurMix()`.
 */

/** Corner radius (px) at or below which the rounded corner mask is off. */
export const ROUNDED_CLIP_MIN_RADIUS = 0.5;

/** Layer blur radius (px) at or below which a layer renders sharp. */
export const SOFT_BLUR_MIN_RADIUS = 0.25;

/** Progress samples taken across one rotation's timeline. */
export const RENDER_NEEDS_SAMPLES = 33;

/**
 * Sample an effect's whole timeline for one rotation and report the peak
 * layer blur radius (logical px), or 0 when no frame blurs beyond
 * `SOFT_BLUR_MIN_RADIUS`, in which case nothing gets pre-blurred.
 *
 * @returns {{layerBlurRadius: number}}
 */
export function computeRenderNeeds(effect, ctx, config, samples = RENDER_NEEDS_SAMPLES) {
    const count = Math.max(2, samples);
    let peak = 0;
    for (let i = 0; i < count; i++) {
        const {oldLayer, newLayer} = effect.evaluateFrame(i / (count - 1), ctx, config);
        peak = Math.max(peak, oldLayer.blurRadius ?? 0, newLayer.blurRadius ?? 0);
    }
    return {layerBlurRadius: peak > SOFT_BLUR_MIN_RADIUS ? peak : 0};
}

/**
 * Weight of the pre-blurred texture for a layer blurred by `blurRadius` when
 * the run pre-blurs at `layerBlurRadius`: 0 = sharp, 1 = fully pre-blurred.
 */
export function layerBlurMix(blurRadius, layerBlurRadius) {
    if (layerBlurRadius <= 0 || blurRadius <= SOFT_BLUR_MIN_RADIUS)
        return 0;
    return Math.min(1, blurRadius / layerBlurRadius);
}
