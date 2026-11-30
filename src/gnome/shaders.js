// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

import {ROUNDED_CLIP_MIN_RADIUS, SOFT_BLUR_MIN_RADIUS} from '../lib/renderNeeds.js';

const ROUNDED_CLIP_DECL = `
uniform vec2 u_size;
uniform float u_radius;
uniform float u_feather;

float smsSdRoundRect(vec2 p, vec2 halfSize, float r) {
    vec2 q = abs(p) - halfSize + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}
`;

const ROUNDED_CLIP_CODE = `
vec2 smsHalfSize = max(u_size * 0.5, vec2(1.0));
float smsRadius = min(max(u_radius, 0.0), min(smsHalfSize.x, smsHalfSize.y));
vec2 smsP = (cogl_tex_coord0_in.xy - vec2(0.5)) * u_size;
float smsDist = smsSdRoundRect(smsP, smsHalfSize, smsRadius);
float smsMask = clamp(0.5 - smsDist / max(u_feather, 0.5), 0.0, 1.0);
cogl_color_out *= smsMask;
`;

/**
 * Single-pass SDF rounded-rectangle clip effect for Clutter.Actor.
 *
 * Clutter's clip_to_allocation clips strictly to a rectangle even when an
 * St.Widget sets CSS border-radius; this lightweight offscreen fragment
 * snippet gives true anti-aliased rounded clipping on the morphing card and
 * disables itself automatically when radius <= ROUNDED_CLIP_MIN_RADIUS.
 */
export const RoundedClipEffect = GObject.registerClass(
class RoundedClipEffect extends Clutter.ShaderEffect {
    constructor() {
        super();
        this._width = 1;
        this._height = 1;
        this._radius = 0;
        this.enabled = false;
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(
            Cogl.SnippetHook.FRAGMENT,
            ROUNDED_CLIP_DECL,
            ROUNDED_CLIP_CODE
        );
    }

    vfunc_paint_target(node, paintContext) {
        const actor = this.get_actor();
        const scale = actor ? Math.max(actor.get_resource_scale(), 1.0) : 1.0;
        this.set_uniform_float('u_size', 2, [this._width, this._height]);
        this.set_uniform_float('u_radius', 1, [this._radius]);
        this.set_uniform_float('u_feather', 1, [1.0 / scale]);
        super.vfunc_paint_target(node, paintContext);
    }

    setShape(width, height, radius) {
        this._width = Math.max(1, width);
        this._height = Math.max(1, height);
        this._radius = Math.max(0, radius);
        this.enabled = this._radius > ROUNDED_CLIP_MIN_RADIUS;
    }
});

const SOFT_BLUR_DECL = `
uniform vec2 u_texel_step;
`;

const SOFT_BLUR_CODE = `
vec2 uv = cogl_tex_coord0_in.xy;
vec2 outer = u_texel_step;
vec2 outerDiag = outer * 0.70710678;
vec2 inner = outer * 0.48;

// 2-ring 13-tap Gaussian-weighted disk kernel (weights sum to 1.00) avoids
// single-ring bokeh ghosting while remaining single-pass on iGPUs.
vec4 sum = texture2D(cogl_sampler0, uv) * 0.20;

// Inner ring (4 taps @ 0.48r, 0.10 each = 0.40)
sum += texture2D(cogl_sampler0, clamp(uv + vec2( inner.x,  inner.y), vec2(0.001), vec2(0.999))) * 0.10;
sum += texture2D(cogl_sampler0, clamp(uv + vec2(-inner.x,  inner.y), vec2(0.001), vec2(0.999))) * 0.10;
sum += texture2D(cogl_sampler0, clamp(uv + vec2( inner.x, -inner.y), vec2(0.001), vec2(0.999))) * 0.10;
sum += texture2D(cogl_sampler0, clamp(uv + vec2(-inner.x, -inner.y), vec2(0.001), vec2(0.999))) * 0.10;

// Outer ring (8 taps @ 1.0r, 0.05 each = 0.40)
sum += texture2D(cogl_sampler0, clamp(uv + vec2( outer.x, 0.0), vec2(0.001), vec2(0.999))) * 0.05;
sum += texture2D(cogl_sampler0, clamp(uv + vec2(-outer.x, 0.0), vec2(0.001), vec2(0.999))) * 0.05;
sum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0,  outer.y), vec2(0.001), vec2(0.999))) * 0.05;
sum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0, -outer.y), vec2(0.001), vec2(0.999))) * 0.05;
sum += texture2D(cogl_sampler0, clamp(uv + vec2( outerDiag.x,  outerDiag.y), vec2(0.001), vec2(0.999))) * 0.05;
sum += texture2D(cogl_sampler0, clamp(uv + vec2(-outerDiag.x,  outerDiag.y), vec2(0.001), vec2(0.999))) * 0.05;
sum += texture2D(cogl_sampler0, clamp(uv + vec2( outerDiag.x, -outerDiag.y), vec2(0.001), vec2(0.999))) * 0.05;
sum += texture2D(cogl_sampler0, clamp(uv + vec2(-outerDiag.x, -outerDiag.y), vec2(0.001), vec2(0.999))) * 0.05;

cogl_color_out = sum * cogl_color_in.a;
`;

/**
 * Lightweight 13-tap 2-ring Gaussian disk blur for velocity softening and
 * optical refocus. Disabled automatically when radius <= SOFT_BLUR_MIN_RADIUS
 * so sharp effects pay zero FBO cost.
 */
export const SoftBlurEffect = GObject.registerClass(
class SoftBlurEffect extends Clutter.ShaderEffect {
    constructor() {
        super();
        this._width = 1;
        this._height = 1;
        this._radius = 0;
        this.enabled = false;
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(
            Cogl.SnippetHook.FRAGMENT,
            SOFT_BLUR_DECL,
            SOFT_BLUR_CODE
        );
    }

    vfunc_paint_target(node, paintContext) {
        const stepX = this._radius / Math.max(this._width, 1);
        const stepY = this._radius / Math.max(this._height, 1);
        this.set_uniform_float('u_texel_step', 2, [stepX, stepY]);
        super.vfunc_paint_target(node, paintContext);
    }

    setBlur(width, height, radius) {
        this._width = Math.max(1, width);
        this._height = Math.max(1, height);
        this._radius = Math.max(0, radius);
        this.enabled = this._radius > SOFT_BLUR_MIN_RADIUS;
    }
});
