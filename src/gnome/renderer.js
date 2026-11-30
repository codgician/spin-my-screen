// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {clamp} from '../lib/motion.js';
import {RoundedClipEffect, SoftBlurEffect} from './shaders.js';

// Logical size of the hidden actors that prime clip/layer effect shaders.
const WARMUP_PROXY_SIZE = 4;

// Shader programs live for the whole shell process: Clutter shares one snippet
// per effect class and Cogl caches the program by pipeline shape, so each
// class needs priming once per process, not once per rotation. Best effort:
// should Cogl prune an unused program, the next first-enable simply compiles
// inside the animation, exactly as without priming.
const primedShaders = {roundedClip: false, layerBlur: false};

/**
 * Thin Clutter scene-graph renderer for Spin My Screen.
 *
 * Maps the platform-agnostic frame descriptor emitted by effects/*.js onto
 * lightweight GPU-resident Clutter actors:
 *   overlay (monitor-clipped; non-reactive on lock screen)
 *     ├── backdrop (blurred styles only: animated opacity/scale wrapper)
 *     │     └── source (post-rotation frame or wallpaper + Shell.BlurEffect)
 *     ├── shadow   (soft CSS drop shadow, GPU-transformed without CSS re-parse)
 *     └── clip     (centered morphing container + optional SDF RoundedClipEffect)
 *           ├── oldActor (Clutter.Content + optional SoftBlurEffect)
 *           └── newActor (Clutter.Content + optional SoftBlurEffect)
 *   warm-up proxies (bottom of overlay, warm-up frame only, until each effect
 *   class is primed: tiny actors with enabled RoundedClipEffect /
 *   SoftBlurEffect hidden under the opaque clip)
 *
 * The blurred source itself is never transformed or faded: any such change
 * marks it dirty and makes Shell.BlurEffect re-blur. Animating only the
 * wrapper keeps the backdrop to a single blur per rotation, after which each
 * frame just re-composites the cached result.
 */
export class ClutterRenderer {
    constructor() {
        this._overlay = null;
        this._backdrop = null;
        this._backdropFrame = null;
        this._bgManager = null;
        this._shadow = null;
        this._clip = null;
        this._clipEffect = null;
        this._oldActor = null;
        this._oldBlur = null;
        this._newActor = null;
        this._newBlur = null;
        this._warmupProxies = [];
    }

    get overlay() {
        return this._overlay;
    }

    /**
     * Whether one paint must precede the timeline clock: a blurred backdrop
     * or warm-up proxies carry one-time FBO and shader setup.
     */
    get needsWarmup() {
        return this._backdrop !== null || this._warmupProxies.length > 0;
    }

    /**
     * Mount an opaque overlay immediately after monitors-changed, displaying
     * the pre-rotation snapshot counter-rotated to match the physical glass.
     */
    mountFrozen({monitor, ctx, oldContent, backdropStyle, config, reactive = true}) {
        this.destroy();

        const bgColor = backdropStyle === 'black' ? '#000000' : '#14161a';
        const overlay = new St.Widget({
            name: 'spin-my-screen-overlay',
            style: `background-color: ${bgColor};`,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
            clip_to_allocation: true,
            reactive,
        });

        const backdrop = this._createBackdrop(monitor, ctx, backdropStyle, config);

        const shadow = new St.Widget({
            name: 'spin-my-screen-shadow',
            style: 'background-color: rgba(0, 0, 0, 0.42); border-radius: 26px; box-shadow: 0 22px 60px 6px rgba(0, 0, 0, 0.65);',
            opacity: 0,
            visible: false,
        });
        shadow.set_pivot_point(0.5, 0.5);

        const clip = new Clutter.Actor({
            clip_to_allocation: true,
        });
        clip.set_pivot_point(0.5, 0.5);
        this._clipEffect = new RoundedClipEffect();
        clip.add_effect(this._clipEffect);

        const oldActor = new Clutter.Actor({
            content: oldContent,
            width: ctx.oldWidth,
            height: ctx.oldHeight,
        });
        oldActor.set_pivot_point(0.5, 0.5);
        this._oldBlur = new SoftBlurEffect();
        oldActor.add_effect(this._oldBlur);

        const newActor = new Clutter.Actor({
            width: ctx.newWidth,
            height: ctx.newHeight,
            opacity: 0,
            visible: false,
        });
        newActor.set_pivot_point(0.5, 0.5);
        this._newBlur = new SoftBlurEffect();
        newActor.add_effect(this._newBlur);

        clip.add_child(oldActor);
        clip.add_child(newActor);

        if (backdrop)
            overlay.add_child(backdrop);
        overlay.add_child(shadow);
        overlay.add_child(clip);
        Main.uiGroup.add_child(overlay);

        this._overlay = overlay;
        this._backdrop = backdrop;
        this._shadow = shadow;
        this._clip = clip;
        this._oldActor = oldActor;
        this._newActor = newActor;

        // Frozen initial pose: oldContent covers the viewport 1:1.
        this._centerActor(clip, ctx.oldWidth, ctx.oldHeight, ctx.newWidth, ctx.newHeight);
        clip.rotation_angle_z = ctx.angle;
        this._centerActor(oldActor, ctx.oldWidth, ctx.oldHeight, ctx.oldWidth, ctx.oldHeight);
    }

    /**
     * Build the static blurred backdrop for blurred styles (null otherwise).
     * The frozen pose fully covers the glass until playback, so only the
     * end-state source is ever visible behind the card.
     */
    _createBackdrop(monitor, ctx, backdropStyle, config) {
        if (backdropStyle !== 'blurred-frame' && backdropStyle !== 'blurred-wallpaper')
            return null;

        const backdrop = new Clutter.Actor({
            width: monitor.width,
            height: monitor.height,
            visible: false,
        });
        backdrop.set_pivot_point(0.5, 0.5);

        const source = new Clutter.Actor({
            width: monitor.width,
            height: monitor.height,
        });
        // Shell.BlurEffect radius is in physical framebuffer pixels (matching
        // GNOME Shell's unlockDialog.js), so multiply logical radius by scale.
        const blurRadius = Math.round(
            clamp(config.backdropBlurRadius ?? 48, 0, 120) * (ctx.unitScale ?? 1) * (ctx.scale ?? 1)
        );
        const brightness = clamp(config.backdropBrightness ?? 0.42, 0.1, 1.0);
        source.add_effect(new Shell.BlurEffect({
            mode: Shell.BlurMode.ACTOR,
            radius: blurRadius,
            brightness,
        }));
        backdrop.add_child(source);

        if (backdropStyle === 'blurred-wallpaper') {
            // Already laid out for the post-rotation monitor.
            this._bgManager = new Background.BackgroundManager({
                container: source,
                monitorIndex: monitor.index,
                controlPosition: false,
            });
        } else {
            // Bound to the post-rotation frame in preparePlayback().
            this._backdropFrame = source;
        }
        return backdrop;
    }

    /**
     * Attach newly captured post-rotation texture and finalize backdrop before
     * starting the Clutter.Timeline.
     */
    preparePlayback({ctx, oldContent, newContent, renderNeeds}) {
        if (!this._overlay)
            return;

        if (newContent && this._newActor) {
            this._newActor.content = newContent;
            this._newActor.visible = true;
        }

        if (this._backdropFrame) {
            this._backdropFrame.content = newContent ?? oldContent;
            if (!newContent) {
                // Counter-rotate the pre-rotation frame onto the glass instead.
                this._centerActor(this._backdropFrame, ctx.oldWidth, ctx.oldHeight, ctx.newWidth, ctx.newHeight);
                this._backdropFrame.set_pivot_point(0.5, 0.5);
                this._backdropFrame.rotation_angle_z = ctx.angle;
            }
        }
        // Reveal only now: the frozen pose covers the glass until playback, and
        // hiding the overlay for the new-frame capture would re-dirty (re-blur)
        // an already visible backdrop.
        this._backdrop?.show();

        this._mountWarmupProxies(newContent ?? oldContent, ctx, renderNeeds);
    }

    /**
     * Prime the shared GLSL programs of the clip/layer effects this run will
     * enable and this shell process has not compiled yet. The real instances
     * must stay disabled at t = 0 (the pose is unclipped and unblurred), so
     * tiny proxies carrying enabled instances paint once beneath the opaque
     * full-viewport clip during the warm-up frame, invisible yet compiling the
     * very same Cogl programs. Only compilation is primed: the proxies' own
     * FBOs die with them, and the real instances still allocate their
     * full-size FBOs when they first enable.
     */
    _mountWarmupProxies(content, ctx, {roundedClip = false, layerBlur = false} = {}) {
        this.endWarmup(false);
        const pending = [];
        if (roundedClip && !primedShaders.roundedClip) {
            const effect = new RoundedClipEffect();
            effect.setShape(WARMUP_PROXY_SIZE, WARMUP_PROXY_SIZE, WARMUP_PROXY_SIZE / 2);
            pending.push({kind: 'roundedClip', effect});
        }
        if (layerBlur && !primedShaders.layerBlur) {
            const effect = new SoftBlurEffect();
            effect.setBlur(WARMUP_PROXY_SIZE, WARMUP_PROXY_SIZE, 1);
            pending.push({kind: 'layerBlur', effect});
        }
        for (const {kind, effect} of pending) {
            const actor = new Clutter.Actor({content});
            // Centered, so it sits under the clip and away from its edges.
            this._centerActor(actor, WARMUP_PROXY_SIZE, WARMUP_PROXY_SIZE, ctx.newWidth, ctx.newHeight);
            actor.add_effect(effect);
            this._overlay.insert_child_below(actor, null);
            this._warmupProxies.push({kind, actor});
        }
    }

    /**
     * Drop warm-up proxies before the timeline starts. Only a real warm-up
     * paint (`painted`) marks their shaders as primed; the timeout fallback
     * may have fired without painting them.
     */
    endWarmup(painted) {
        for (const {kind, actor} of this._warmupProxies) {
            if (painted)
                primedShaders[kind] = true;
            actor.destroy();
        }
        this._warmupProxies = [];
    }

    /**
     * Temporarily hide the overlay for a same-tick offscreen paint_to_content().
     */
    withHiddenOverlay(fn) {
        if (!this._overlay)
            return fn();
        const wasVisible = this._overlay.visible;
        this._overlay.hide();
        try {
            return fn();
        } finally {
            if (wasVisible && this._overlay)
                this._overlay.show();
        }
    }

    /**
     * Apply one evaluated frame descriptor to Clutter actors.
     */
    applyFrame(frame, ctx) {
        if (!this._overlay)
            return;

        const {backdrop, clip, oldLayer, newLayer} = frame;

        if (this._backdrop) {
            this._backdrop.opacity = Math.round(clamp(backdrop.opacity, 0, 1) * 255);
            this._backdrop.set_scale(backdrop.scale, backdrop.scale);
        }

        this._centerActor(this._clip, clip.width, clip.height, ctx.newWidth, ctx.newHeight);
        this._clip.rotation_angle_z = clip.rotationZ;
        this._clip.set_scale(clip.scaleX, clip.scaleY);
        this._clip.opacity = Math.round(clamp(clip.opacity, 0, 1) * 255);
        this._clipEffect.setShape(clip.width, clip.height, clip.cornerRadius);

        if (this._shadow) {
            const shadowAlpha = clamp(clip.shadowOpacity ?? 0, 0, 1);
            this._shadow.visible = shadowAlpha > 0.01;
            if (this._shadow.visible) {
                const inset = Math.min(4, clip.cornerRadius * 0.15);
                this._centerActor(
                    this._shadow,
                    Math.max(1, clip.width - inset * 2),
                    Math.max(1, clip.height - inset * 2),
                    ctx.newWidth,
                    ctx.newHeight
                );
                this._shadow.rotation_angle_z = clip.rotationZ;
                this._shadow.set_scale(clip.scaleX, clip.scaleY);
                this._shadow.opacity = Math.round(shadowAlpha * 255);
            }
        }

        this._applyContentLayer(this._oldActor, this._oldBlur, oldLayer, clip.width, clip.height);
        this._applyContentLayer(this._newActor, this._newBlur, newLayer, clip.width, clip.height);
    }

    _applyContentLayer(actor, blurEffect, layer, parentW, parentH) {
        if (!actor)
            return;
        const opacity = clamp(layer.opacity, 0, 1);
        actor.visible = opacity > 0.002 && actor.content !== null;
        if (!actor.visible) {
            blurEffect.setBlur(layer.width, layer.height, 0);
            return;
        }
        this._centerActor(actor, layer.width, layer.height, parentW, parentH);
        actor.rotation_angle_z = layer.rotationZ;
        actor.set_scale(layer.scaleX, layer.scaleY);
        actor.opacity = Math.round(opacity * 255);
        blurEffect.setBlur(layer.width, layer.height, layer.blurRadius ?? 0);
    }

    _centerActor(actor, width, height, parentW, parentH) {
        actor.set_size(width, height);
        actor.set_position((parentW - width) / 2, (parentH - height) / 2);
    }

    destroy() {
        const overlay = this._overlay;
        this._overlay = null;
        this._bgManager?.destroy();
        this._bgManager = null;
        this._backdrop = null;
        this._backdropFrame = null;
        this._shadow = null;
        this._clip = null;
        this._clipEffect = null;
        this._oldActor = null;
        this._oldBlur = null;
        this._newActor = null;
        this._newBlur = null;
        this._warmupProxies = [];
        overlay?.destroy();
    }
}
