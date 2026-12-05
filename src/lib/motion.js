// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

/**
 * Pure math & motion primitives shared by GNOME Shell runtime, browser preview,
 * and headless unit tests. Zero platform/GI dependencies.
 */

export function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

export function lerp(a, b, t) {
    return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
    if (edge0 === edge1)
        return x < edge0 ? 0 : 1;
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

/**
 * Map global progress t ∈ [0, 1] into a local sub-interval [start, end] → [0, 1].
 */
export function subRange(t, start, end) {
    if (end <= start)
        return t >= end ? 1 : 0;
    return clamp((t - start) / (end - start), 0, 1);
}

/**
 * Smooth asymmetric bell curve: 0 at t=0 and t=1, peaking smoothly at 1.0
 * around t = peak (e.g. peak = 0.35 gives an early lift and long gentle landing).
 */
export function asymBell(t, peak = 0.5) {
    const u = clamp(t, 0, 1);
    if (u <= 0 || u >= 1)
        return 0;
    const p = clamp(peak, 0.05, 0.95);
    const warped = u < p
        ? 0.5 * (u / p)
        : 0.5 + 0.5 * ((u - p) / (1 - p));
    const s = Math.sin(Math.PI * warped);
    return s * s;
}

/**
 * CSS-compatible cubic-bezier(x1, y1, x2, y2) solver using Newton-Raphson with
 * binary-search fallback for guaranteed monotonic convergence.
 */
export function cubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;

    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;

    const sampleX = u => ((ax * u + bx) * u + cx) * u;
    const sampleY = u => ((ay * u + by) * u + cy) * u;
    const sampleDerivX = u => (3 * ax * u + 2 * bx) * u + cx;

    return x => {
        if (x <= 0)
            return 0;
        if (x >= 1)
            return 1;

        let u = x;
        for (let i = 0; i < 6; i++) {
            const dx = sampleX(u) - x;
            if (Math.abs(dx) < 1e-6)
                return sampleY(u);
            const deriv = sampleDerivX(u);
            if (Math.abs(deriv) < 1e-6)
                break;
            u -= dx / deriv;
            if (u < 0 || u > 1)
                break;
        }

        let lo = 0;
        let hi = 1;
        u = clamp(x, 0, 1);
        for (let i = 0; i < 16; i++) {
            const val = sampleX(u);
            if (Math.abs(val - x) < 1e-6)
                break;
            if (val < x)
                lo = u;
            else
                hi = u;
            u = 0.5 * (lo + hi);
        }
        return sampleY(u);
    };
}

/**
 * Normalized critically damped spring curve mapping t ∈ [0, 1] → [0, 1].
 * Starts briskly and settles without overshoot.
 */
export function criticallyDampedSpring(omega = 9.0) {
    const endRaw = 1 - (1 + omega) * Math.exp(-omega);
    return t => {
        if (t <= 0)
            return 0;
        if (t >= 1)
            return 1;
        const raw = 1 - (1 + omega * t) * Math.exp(-omega * t);
        return raw / endRaw;
    };
}

/**
 * Longest stretch of animation time (ms) one frame may advance. Frames at any
 * refresh rate above 20 Hz stay below it, so normal playback follows real
 * time; a compositor stall (the first KMS commit after a rotation, another
 * extension's monitors-changed work, GC) then pauses the animation instead of
 * skipping it, so it always plays in full.
 */
export const MAX_FRAME_STEP_MS = 50;

/**
 * Advance controller-owned animation time by one frame's real delta, capped
 * at `MAX_FRAME_STEP_MS`.
 */
export function advanceAnimationTime(elapsedMs, frameDeltaMs) {
    return elapsedMs + clamp(frameDeltaMs, 0, MAX_FRAME_STEP_MS);
}

export const EASINGS = {
    // Brisk responsive start with silky long settle (iPadOS / Fluent feel).
    smoothDecel: cubicBezier(0.2, 0.9, 0.25, 1.0),
    // Full-angle spins: moves on the first frame, then decelerates with peak
    // angular velocity capped near 2x the average (~8 deg/frame for 90 deg in
    // 360 ms at 60 Hz) so large turns never jump visibly between frames.
    spin: cubicBezier(0.2, 0.3, 0.4, 1.0),
    // Gentle ease-in push for short-arc exit handoff.
    exitPush: cubicBezier(0.4, 0.0, 1.0, 1.0),
    // Ultra-silky arrival for short-arc & optical refocus enter phase.
    enterSettle: cubicBezier(0.14, 0.95, 0.25, 1.0),
    // Critically damped spring curve.
    spring: criticallyDampedSpring(8.5),
};
