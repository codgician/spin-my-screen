// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isBlurredBackdrop} from '../effects/catalog.js';
import {ROUNDED_CLIP_MIN_RADIUS, layerBlurMix} from '../lib/renderNeeds.js';
import {clamp} from '../lib/motion.js';
import {LayerContent, blurTexture, primeLayerShaders} from './shaders.js';

/**
 * Thin Clutter scene-graph renderer for Spin My Screen.
 *
 * Maps the platform-agnostic frame descriptor emitted by effects/*.js onto
 * lightweight GPU-resident Clutter actors:
 *   overlay (monitor-clipped; non-reactive on lock screen)
 *     ├── backdrop (blurred styles only: animated opacity/scale wrapper)
 *     │     └── source (post-rotation frame or wallpaper + Shell.BlurEffect)
 *     ├── shadow   (soft CSS drop shadow, GPU-transformed without CSS re-parse)
 *     └── clip     (centered morphing container; clips only while a layer
 *           │       rotates within it, axis-aligned layers draw just their part
 *           │       inside it, so a rotated clip needs no stencil)
 *           ├── oldActor (LayerContent: pre-blur crossfade + SDF corner mask)
 *           └── newActor (LayerContent: pre-blur crossfade + SDF corner mask)
 *
 * Nothing renders through a per-frame offscreen FBO. The blurred backdrop
 * source is never transformed or faded (any such change re-blurs it), so it
 * blurs once per rotation; layers pre-blur their frames once per rotation
 * and only crossfade toward them while playing.
 *
 * While the opaque overlay covers the only monitor, everything stacked below
 * it in Main.uiGroup (windows, panel, docks, other extensions' per-frame
 * blurs) is culled with a zero opacity override, so each frame paints only
 * the overlay. Nothing is hidden or re-allocated, so no relayout, strut or
 * work-area change follows, and the override is lifted for stage captures.
 */
export class ClutterRenderer {
    constructor() {
        this._overlay = null;
        this._backdrop = null;
        this._backdropFrame = null;
        this._bgManager = null;
        this._shadow = null;
        this._clip = null;
        this._oldActor = null;
        this._newActor = null;
        this._layerBlurRadius = 0;
        // Culled actor -> its 'destroy' handler id.
        this._culled = new Map();
        primeLayerShaders();
    }

    get overlay() {
        return this._overlay;
    }

    /**
     * Whether one paint must precede the timeline clock: a blurred backdrop
     * or pre-blurred layers queue one-time GPU work.
     */
    get needsWarmup() {
        return this._backdrop !== null || this._layerBlurRadius > 0;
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

        const oldActor = new Clutter.Actor({
            content: new LayerContent(oldContent.get_texture()),
            width: ctx.oldWidth,
            height: ctx.oldHeight,
        });
        oldActor.set_pivot_point(0.5, 0.5);

        const newActor = new Clutter.Actor({
            width: ctx.newWidth,
            height: ctx.newHeight,
            opacity: 0,
            visible: false,
        });
        newActor.set_pivot_point(0.5, 0.5);

        clip.add_child(oldActor);
        clip.add_child(newActor);

        if (backdrop)
            overlay.add_child(backdrop);
        overlay.add_child(shadow);
        overlay.add_child(clip);
        Main.uiGroup.add_child(overlay);
        this._cullUnderlay(overlay);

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
        if (!isBlurredBackdrop(backdropStyle))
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
            this._newActor.content = new LayerContent(newContent.get_texture());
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
        // Catch actors other extensions added while the layout settled.
        this._cullUnderlay(this._overlay);

        this._layerBlurRadius = renderNeeds.layerBlurRadius;
        if (this._layerBlurRadius > 0) {
            for (const [actor, logicalWidth] of [[this._oldActor, ctx.oldWidth], [this._newActor, ctx.newWidth]]) {
                const content = actor.content;
                if (!content)
                    continue;
                // Layer blur radii are logical px; textures hold physical texels.
                const texelsPerPx = content.texture.get_width() / logicalWidth;
                content.setBlurredTexture(blurTexture(content.texture, this._layerBlurRadius * texelsPerPx));
            }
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
        for (const actor of this._culled.keys())
            actor.set_opacity_override(-1);
        try {
            return fn();
        } finally {
            for (const actor of this._culled.keys())
                actor.set_opacity_override(0);
            if (wasVisible && this._overlay)
                this._overlay.show();
        }
    }

    /**
     * Skip painting everything below `overlay` in Main.uiGroup while it
     * covers the only monitor (other monitors would show those actors).
     */
    _cullUnderlay(overlay) {
        if (Main.layoutManager.monitors.length !== 1)
            return;
        for (const actor of Main.uiGroup.get_children()) {
            if (actor === overlay)
                break;
            if (this._culled.has(actor))
                continue;
            actor.set_opacity_override(0);
            this._culled.set(actor, actor.connect('destroy', () => this._culled.delete(actor)));
        }
    }

    _uncullUnderlay() {
        for (const [actor, destroyId] of this._culled) {
            actor.disconnect(destroyId);
            actor.set_opacity_override(-1);
        }
        this._culled.clear();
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

        const clipShape = {
            clipWidth: clip.width,
            clipHeight: clip.height,
            cornerRadius: clip.cornerRadius > ROUNDED_CLIP_MIN_RADIUS ? clip.cornerRadius : 0,
            // One physical pixel in clip-local units.
            feather: 1 / (Math.max(clip.scaleX, clip.scaleY) * (ctx.scale ?? 1)),
        };
        this._applyContentLayer(this._oldActor, oldLayer, clipShape);
        this._applyContentLayer(this._newActor, newLayer, clipShape);

        const needsClip = [this._oldActor, this._newActor]
            .some(actor => actor.visible && actor.content.needsClip);
        if (this._clip.clip_to_allocation !== needsClip)
            this._clip.clip_to_allocation = needsClip;
    }

    _applyContentLayer(actor, layer, clipShape) {
        if (!actor)
            return;
        const opacity = clamp(layer.opacity, 0, 1);
        actor.visible = opacity > 0.002 && actor.content !== null;
        if (!actor.visible)
            return;
        this._centerActor(actor, layer.width, layer.height, clipShape.clipWidth, clipShape.clipHeight);
        actor.rotation_angle_z = layer.rotationZ;
        actor.set_scale(layer.scaleX, layer.scaleY);
        actor.opacity = Math.round(opacity * 255);
        actor.content.setShape({
            ...clipShape,
            layerWidth: layer.width,
            layerHeight: layer.height,
            scaleX: layer.scaleX,
            scaleY: layer.scaleY,
            rotationZ: layer.rotationZ,
            blurMix: layerBlurMix(layer.blurRadius ?? 0, this._layerBlurRadius),
        });
    }

    _centerActor(actor, width, height, parentW, parentH) {
        actor.set_size(width, height);
        actor.set_position((parentW - width) / 2, (parentH - height) / 2);
    }

    destroy() {
        this._uncullUnderlay();
        const overlay = this._overlay;
        this._overlay = null;
        this._bgManager?.destroy();
        this._bgManager = null;
        this._backdrop = null;
        this._backdropFrame = null;
        this._shadow = null;
        this._clip = null;
        this._oldActor = null;
        this._newActor = null;
        this._layerBlurRadius = 0;
        overlay?.destroy();
    }
}
