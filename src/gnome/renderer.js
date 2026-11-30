// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {computeCoverScale} from '../lib/geometry.js';
import {clamp} from '../lib/motion.js';
import {RoundedClipEffect, SoftBlurEffect} from './shaders.js';

/**
 * Thin Clutter scene-graph renderer for Spin My Screen.
 *
 * Maps the platform-agnostic frame descriptor emitted by effects/*.js onto
 * lightweight GPU-resident Clutter actors:
 *   overlay (monitor-clipped; non-reactive on lock screen)
 *     ├── backdrop (static blurred texture or charcoal/black fill)
 *     ├── shadow   (soft CSS drop shadow, GPU-transformed without CSS re-parse)
 *     └── clip     (centered morphing container + optional SDF RoundedClipEffect)
 *           ├── oldActor (Clutter.Content + optional SoftBlurEffect)
 *           └── newActor (Clutter.Content + optional SoftBlurEffect)
 */
export class ClutterRenderer {
    constructor() {
        this._overlay = null;
        this._backdrop = null;
        this._backdropBlur = null;
        this._shadow = null;
        this._clip = null;
        this._clipEffect = null;
        this._oldActor = null;
        this._oldBlur = null;
        this._newActor = null;
        this._newBlur = null;
        this._backdropStyle = 'blurred-frame';
    }

    get overlay() {
        return this._overlay;
    }

    /**
     * Mount an opaque overlay immediately after monitors-changed, displaying
     * the pre-rotation snapshot counter-rotated to match the physical glass.
     */
    mountFrozen({monitor, ctx, oldContent, backdropStyle, config, reactive = true}) {
        this.destroy();
        this._backdropStyle = backdropStyle;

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

        const backdrop = new Clutter.Actor({
            x: 0,
            y: 0,
            width: monitor.width,
            height: monitor.height,
            visible: backdropStyle === 'blurred-frame',
        });
        backdrop.set_pivot_point(0.5, 0.5);
        if (backdropStyle === 'blurred-frame') {
            const scaledRadius = Math.round((config.backdropBlurRadius ?? 48) * (ctx.unitScale ?? 1));
            this._backdropBlur = new Shell.BlurEffect({
                mode: Shell.BlurMode.ACTOR,
                radius: scaledRadius,
                brightness: config.backdropBrightness ?? 0.42,
            });
            backdrop.add_effect(this._backdropBlur);
            this._setBackdropTexture(backdrop, oldContent, ctx.oldWidth, ctx.oldHeight, monitor.width, monitor.height);
        }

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
     * Attach newly captured post-rotation texture and finalize backdrop before
     * starting the Clutter.Timeline.
     */
    preparePlayback({ctx, oldContent, newContent, backdropStyle, config}) {
        if (!this._overlay)
            return;

        if (newContent && this._newActor) {
            this._newActor.content = newContent;
            this._newActor.visible = true;
        }

        if (backdropStyle === 'blurred-frame' && this._backdrop) {
            const source = newContent ?? oldContent;
            const srcW = newContent ? ctx.newWidth : ctx.oldWidth;
            const srcH = newContent ? ctx.newHeight : ctx.oldHeight;
            this._setBackdropTexture(this._backdrop, source, srcW, srcH, ctx.newWidth, ctx.newHeight);
            if (this._backdropBlur) {
                this._backdropBlur.radius = Math.round((config.backdropBlurRadius ?? 48) * (ctx.unitScale ?? 1));
                this._backdropBlur.brightness = config.backdropBrightness ?? 0.42;
            }
            this._backdrop.visible = true;
        }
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

        if (this._backdrop && this._backdropStyle === 'blurred-frame') {
            this._backdrop.opacity = Math.round(clamp(backdrop.opacity, 0, 1) * 255);
            const baseScale = this._backdrop._smsBaseScale ?? 1;
            const s = baseScale * backdrop.scale;
            this._backdrop.set_scale(s, s);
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

    _setBackdropTexture(actor, content, srcW, srcH, targetW, targetH) {
        actor.content = content;
        const baseScale = computeCoverScale(targetW, targetH, srcW, srcH);
        actor._smsBaseScale = baseScale;
        this._centerActor(actor, srcW, srcH, targetW, targetH);
        actor.set_scale(baseScale * 1.04, baseScale * 1.04);
    }

    _centerActor(actor, width, height, parentW, parentH) {
        actor.set_size(width, height);
        actor.set_position((parentW - width) / 2, (parentH - height) / 2);
    }

    destroy() {
        const overlay = this._overlay;
        this._overlay = null;
        this._backdrop = null;
        this._backdropBlur = null;
        this._shadow = null;
        this._clip = null;
        this._clipEffect = null;
        this._oldActor = null;
        this._oldBlur = null;
        this._newActor = null;
        this._newBlur = null;
        overlay?.destroy();
    }
}
