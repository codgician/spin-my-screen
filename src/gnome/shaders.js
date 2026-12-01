// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

/**
 * Single-pass layer shading: no Clutter.OffscreenEffect and no per-frame FBO.
 *
 * Each content layer draws its texture once through one Cogl pipeline that
 * crossfades the sharp frame with a pre-blurred copy (blurred once per
 * rotation by `blurTexture()`), applies the clip's anti-aliased SDF
 * rounded-corner mask, and applies paint opacity.
 */

const LAYER_DECL = `
uniform vec2 u_layer_size;
uniform vec2 u_layer_scale;
uniform vec2 u_rotation;
uniform vec2 u_clip_half;
uniform float u_radius;
uniform float u_feather;
uniform float u_blur_mix;

float smsSdRoundRect(vec2 p, vec2 halfSize, float r) {
    vec2 q = abs(p) - halfSize + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}
`;

// The mask is evaluated in clip-local space: the layer is centered in the clip
// and transformed about its center as Clutter does (scale, then rotate).
const LAYER_CODE = `
vec2 smsUv = cogl_tex_coord0_in.st;
vec4 smsColor = mix(texture2D(cogl_sampler0, smsUv), texture2D(cogl_sampler1, smsUv), u_blur_mix);
float smsMask = 1.0;
if (u_radius > 0.0) {
    vec2 smsLocal = (smsUv - vec2(0.5)) * u_layer_size * u_layer_scale;
    vec2 smsP = vec2(u_rotation.x * smsLocal.x - u_rotation.y * smsLocal.y,
                     u_rotation.y * smsLocal.x + u_rotation.x * smsLocal.y);
    float smsRadius = min(u_radius, min(u_clip_half.x, u_clip_half.y));
    float smsDist = smsSdRoundRect(smsP, u_clip_half, smsRadius);
    smsMask = clamp(0.5 - smsDist / max(u_feather, 0.001), 0.0, 1.0);
}
cogl_color_out = smsColor * cogl_color_in * smsMask;
`;

// Separable 9-tap Gaussian whose weights encode sigma = 2 tap spacings.
const BLUR_DECL = `
uniform vec2 u_step;
`;

const BLUR_CODE = `
vec2 smsUv = cogl_tex_coord0_in.st;
vec4 smsSum = texture2D(cogl_sampler0, smsUv) * 0.2042;
smsSum += (texture2D(cogl_sampler0, smsUv + u_step) + texture2D(cogl_sampler0, smsUv - u_step)) * 0.1802;
smsSum += (texture2D(cogl_sampler0, smsUv + 2.0 * u_step) + texture2D(cogl_sampler0, smsUv - 2.0 * u_step)) * 0.1238;
smsSum += (texture2D(cogl_sampler0, smsUv + 3.0 * u_step) + texture2D(cogl_sampler0, smsUv - 3.0 * u_step)) * 0.0663;
smsSum += (texture2D(cogl_sampler0, smsUv + 4.0 * u_step) + texture2D(cogl_sampler0, smsUv - 4.0 * u_step)) * 0.0276;
cogl_color_out = smsSum;
`;

// Pre-blur halves the texture until the Gaussian sigma fits this many texels.
const BLUR_MAX_SIGMA = 2;

// Pre-blur never halves a texture whose short edge is at or below this.
const BLUR_MIN_EDGE = 32;

const LAYER_UNIFORMS = [
    'u_layer_size',
    'u_layer_scale',
    'u_rotation',
    'u_clip_half',
    'u_radius',
    'u_feather',
    'u_blur_mix',
];

// Pipelines copied from a template share its codegen state, so Cogl keeps the
// compiled program on the template; holding the templates for the process
// lifetime keeps the primed programs compiled.
let templates = null;

function coglContext() {
    return global.stage.get_context().get_backend().get_cogl_context();
}

function getTemplates() {
    if (templates)
        return templates;

    const context = coglContext();
    const layer = Cogl.Pipeline.new(context);
    for (const index of [0, 1]) {
        layer.set_layer_null_texture(index);
        layer.set_layer_filters(index, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        layer.set_layer_wrap_mode(index, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    }
    layer.add_snippet(Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, LAYER_DECL, LAYER_CODE));

    const copy = Cogl.Pipeline.new(context);
    copy.set_layer_null_texture(0);
    copy.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    copy.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    copy.set_blend('RGBA = ADD(SRC_COLOR, 0)');

    const blur = copy.copy();
    blur.add_snippet(Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, BLUR_DECL, BLUR_CODE));

    templates = {layer, copy, blur};
    return templates;
}

/**
 * Draw `source` through `template` into a new `width` x `height` texture.
 * The target is always a fresh texture: sampling the texture a framebuffer
 * renders into makes Cogl's journal depend on itself and recurse forever.
 */
function renderPass(template, source, width, height, step) {
    const target = Cogl.Texture2D.new_with_size(coglContext(), width, height);
    const framebuffer = Cogl.Offscreen.new_with_texture(target);
    framebuffer.allocate();
    framebuffer.orthographic(0, 0, width, height, -1, 100);

    const pipeline = template.copy();
    pipeline.set_layer_texture(0, source);
    if (step)
        pipeline.set_uniform_float(pipeline.get_uniform_location('u_step'), 2, 1, step);
    framebuffer.draw_textured_rectangle(pipeline, 0, 0, width, height, 0, 0, 1, 1);
    // Submit now: an offscreen finalized with a pending journal drops its drawing.
    framebuffer.flush();
    return target;
}

/**
 * Blur a texture once on the GPU (no CPU readback): halve it until the
 * Gaussian fits `BLUR_MAX_SIGMA` texels, then run a separable Gaussian.
 * `radius` is in source texels; sigma = radius / 2 matches the extent of the
 * former per-frame disk kernel.
 */
export function blurTexture(texture, radius) {
    const {copy, blur} = getTemplates();
    let source = texture;
    let width = texture.get_width();
    let height = texture.get_height();
    let sigma = radius / 2;
    while (sigma > BLUR_MAX_SIGMA && Math.min(width, height) > BLUR_MIN_EDGE) {
        width = Math.ceil(width / 2);
        height = Math.ceil(height / 2);
        source = renderPass(copy, source, width, height, null);
        sigma /= 2;
    }
    const spacing = sigma / 2;
    source = renderPass(blur, source, width, height, [spacing / width, 0]);
    return renderPass(blur, source, width, height, [0, spacing / height]);
}

/**
 * Compile the layer and pre-blur programs ahead of any rotation by drawing
 * each template once into a 1x1 offscreen.
 */
export function primeLayerShaders() {
    const {layer, copy, blur} = getTemplates();
    const context = coglContext();
    const source = Cogl.Texture2D.new_with_size(context, 1, 1);
    const framebuffer = Cogl.Offscreen.new_with_texture(Cogl.Texture2D.new_with_size(context, 1, 1));
    framebuffer.allocate();
    framebuffer.orthographic(0, 0, 1, 1, -1, 100);
    for (const template of [layer, copy, blur]) {
        const pipeline = template.copy();
        for (let index = 0; index < template.get_n_layers(); index++)
            pipeline.set_layer_texture(index, source);
        framebuffer.draw_rectangle(pipeline, 0, 0, 1, 1);
    }
    framebuffer.flush();
}

/**
 * Clutter.Content drawing one rotation frame through the layer pipeline.
 * Until `setShape()` says otherwise it renders its texture 1:1, pixel-identical
 * to a Clutter.TextureContent.
 */
export const LayerContent = GObject.registerClass({
    Implements: [Clutter.Content],
}, class LayerContent extends GObject.Object {
    constructor(texture) {
        super();
        this._texture = texture;
        this._opacity = -1;
        this._pipeline = getTemplates().layer.copy();
        this._pipeline.set_layer_texture(0, texture);
        this._pipeline.set_layer_texture(1, texture);
        this._uniforms = Object.fromEntries(
            LAYER_UNIFORMS.map(name => [name, this._pipeline.get_uniform_location(name)]));
        this._pipeline.set_uniform_1f(this._uniforms.u_radius, 0);
        this._pipeline.set_uniform_1f(this._uniforms.u_blur_mix, 0);
        // Visible part of the frame, in texture coordinates.
        this._texCoords = [0, 0, 1, 1];
        this._needsClip = false;
        this._visibleBox = Clutter.ActorBox.new(0, 0, 0, 0);
    }

    get texture() {
        return this._texture;
    }

    /**
     * Whether the clip container must clip this layer itself: only a layer
     * rotating within the clip can spill past it, since an axis-aligned
     * layer draws just the part inside the clip.
     */
    get needsClip() {
        return this._needsClip;
    }

    setBlurredTexture(texture) {
        this._pipeline.set_layer_texture(1, texture);
        this.invalidate();
    }

    /**
     * Update per-frame shading. Sizes are logical px; `cornerRadius` and
     * `feather` (one physical px) are clip-local; radius 0 disables the mask.
     */
    setShape({layerWidth, layerHeight, scaleX, scaleY, rotationZ, clipWidth, clipHeight, cornerRadius, feather, blurMix}) {
        const pipeline = this._pipeline;
        const uniforms = this._uniforms;
        const angle = rotationZ * Math.PI / 180;
        pipeline.set_uniform_float(uniforms.u_layer_size, 2, 1, [layerWidth, layerHeight]);
        pipeline.set_uniform_float(uniforms.u_layer_scale, 2, 1, [scaleX, scaleY]);
        pipeline.set_uniform_float(uniforms.u_rotation, 2, 1, [Math.cos(angle), Math.sin(angle)]);
        pipeline.set_uniform_float(uniforms.u_clip_half, 2, 1, [clipWidth / 2, clipHeight / 2]);
        pipeline.set_uniform_1f(uniforms.u_radius, cornerRadius);
        pipeline.set_uniform_1f(uniforms.u_feather, feather);
        pipeline.set_uniform_1f(uniforms.u_blur_mix, blurMix);

        // Axis-aligned with the clip: draw only the texture region inside it,
        // so no stencil clip is needed and nothing outside the clip is shaded.
        this._needsClip = rotationZ % 360 !== 0;
        if (this._needsClip) {
            this._texCoords = [0, 0, 1, 1];
        } else {
            const halfU = clipWidth / (2 * scaleX * layerWidth);
            const halfV = clipHeight / (2 * scaleY * layerHeight);
            this._texCoords = [
                Math.max(0, 0.5 - halfU),
                Math.max(0, 0.5 - halfV),
                Math.min(1, 0.5 + halfU),
                Math.min(1, 0.5 + halfV),
            ];
        }
        this.invalidate();
    }

    vfunc_get_preferred_size() {
        return [true, this._texture.get_width(), this._texture.get_height()];
    }

    vfunc_paint_content(actor, node, _paintContext) {
        const opacity = actor.get_paint_opacity();
        if (opacity !== this._opacity) {
            this._opacity = opacity;
            // Premultiplied paint opacity, as Clutter.TextureContent applies it.
            this._pipeline.set_color(new Cogl.Color({red: opacity, green: opacity, blue: opacity, alpha: opacity}));
        }
        // Leave node and pipeline unnamed: Clutter stores name pointers, and a
        // JS string's buffer would not outlive this call.
        const pipelineNode = Clutter.PipelineNode.new(this._pipeline);
        const box = actor.get_content_box();
        const [u1, v1, u2, v2] = this._texCoords;
        const width = box.x2 - box.x1;
        const height = box.y2 - box.y1;
        this._visibleBox.init(box.x1 + u1 * width, box.y1 + v1 * height, box.x1 + u2 * width, box.y1 + v2 * height);
        pipelineNode.add_texture_rectangle(this._visibleBox, u1, v1, u2, v2);
        node.add_child(pipelineNode);
    }
});
