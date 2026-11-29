// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

/**
 * Pure rotation geometry helpers. Zero platform/GI dependencies.
 */

/**
 * Compute signed counter-rotation angle in degrees (-90, +90, or +180)
 * given integer 90-degree transform indices (0..3).
 *
 * Rotating the pre-rotation snapshot by this angle inside the post-rotation
 * viewport aligns it 1:1 with the physical glass right after KMS switches.
 */
export function computeRotationAngle(fromTransform, toTransform) {
    const delta = (((toTransform - fromTransform) % 4) + 4) % 4;
    if (delta === 0)
        return 0;
    if (delta === 1)
        return 90;
    if (delta === 2)
        return 180;
    return -90;
}

/**
 * Check whether post-rotation monitor dimensions match what is expected for
 * a given pre-rotation size and rotation angle.
 */
export function dimensionsMatchRotation(oldWidth, oldHeight, newWidth, newHeight, angle) {
    const isQuarterTurn = Math.abs(angle) === 90;
    const expectedWidth = isQuarterTurn ? oldHeight : oldWidth;
    const expectedHeight = isQuarterTurn ? oldWidth : oldHeight;
    return newWidth === expectedWidth && newHeight === expectedHeight;
}

/**
 * Compute uniform CSS `object-fit: cover` scale so `contentW x contentH`
 * completely fills `containerW x containerH` with zero aspect distortion.
 */
export function computeCoverScale(containerW, containerH, contentW, contentH) {
    if (contentW <= 0 || contentH <= 0)
        return 1;
    return Math.max(containerW / contentW, containerH / contentH);
}

/**
 * Reference short-edge size (in logical pixels) used to scale pixel-based visual
 * parameters (corner radius, blur radius) proportionally across real displays,
 * browser sandboxes, and embedded mini previews so geometry stays identical.
 */
export const REFERENCE_SHORT_EDGE = 1000;

/**
 * Build normalized immutable rotation metrics consumed by effects.
 */
export function createTurnContext({
    oldWidth,
    oldHeight,
    newWidth,
    newHeight,
    angle,
    scale = 1,
}) {
    const absAngle = Math.abs(angle);
    const shortEdge = Math.max(1, Math.min(newWidth, newHeight));
    return {
        oldWidth,
        oldHeight,
        newWidth,
        newHeight,
        angle,
        direction: angle >= 0 ? 1 : -1,
        isQuarterTurn: absAngle === 90,
        isHalfTurn: absAngle === 180,
        scale,
        unitScale: shortEdge / REFERENCE_SHORT_EDGE,
    };
}
