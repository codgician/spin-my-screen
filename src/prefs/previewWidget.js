// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import Adw from 'gi://Adw';
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {
    readSettingsConfig,
    resolveBackdropStyle,
} from '../effects/catalog.js';
import {getEffect, getEffectMeta} from '../effects/index.js';
import {computeCoverScale, createTurnContext} from '../lib/geometry.js';
import {clamp} from '../lib/motion.js';
import {
    createEmbeddedPreviewTimings,
    evaluatePreviewStage,
} from '../lib/previewChoreography.js';

const MOCK_LONG = 360;
const MOCK_SHORT = 240;
const DEG2RAD = Math.PI / 180;

function roundedRectPath(cr, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    if (rr <= 0.25) {
        cr.rectangle(x, y, w, h);
        return;
    }
    cr.newSubPath();
    cr.arc(x + w - rr, y + rr, rr, -Math.PI / 2, 0);
    cr.arc(x + w - rr, y + h - rr, rr, 0, Math.PI / 2);
    cr.arc(x + rr, y + h - rr, rr, Math.PI / 2, Math.PI);
    cr.arc(x + rr, y + rr, rr, Math.PI, (3 * Math.PI) / 2);
    cr.closePath();
}

/**
 * Paint the mock GNOME wallpaper (gradient + atmospheric orbs) shared by the
 * mock desktop and the blurred-wallpaper backdrop.
 */
function paintMockWallpaper(cr, width, height, dark) {
    const bg = new Cairo.LinearGradient(0, 0, width, height);
    if (dark) {
        bg.addColorStopRGB(0, 0.08, 0.14, 0.25);
        bg.addColorStopRGB(0.5, 0.12, 0.11, 0.23);
        bg.addColorStopRGB(1, 0.16, 0.10, 0.20);
    } else {
        bg.addColorStopRGB(0, 0.78, 0.87, 0.97);
        bg.addColorStopRGB(0.5, 0.89, 0.85, 0.96);
        bg.addColorStopRGB(1, 0.97, 0.87, 0.83);
    }
    cr.setSource(bg);
    cr.paint();

    const maxDim = Math.max(width, height);
    const orb1 = new Cairo.RadialGradient(
        width * 0.28, height * 0.30, 4,
        width * 0.28, height * 0.30, maxDim * 0.52
    );
    if (dark)
        orb1.addColorStopRGBA(0, 0.38, 0.63, 0.92, 0.40);
    else
        orb1.addColorStopRGBA(0, 0.21, 0.52, 0.89, 0.25);
    orb1.addColorStopRGBA(1, 0, 0, 0, 0);
    cr.setSource(orb1);
    cr.paint();

    const orb2 = new Cairo.RadialGradient(
        width * 0.78, height * 0.74, 4,
        width * 0.78, height * 0.74, maxDim * 0.45
    );
    orb2.addColorStopRGBA(0, 0.88, 0.39, 0.71, dark ? 0.28 : 0.22);
    orb2.addColorStopRGBA(1, 0, 0, 0, 0);
    cr.setSource(orb2);
    cr.paint();
}

function renderMockWallpaperSurface(width, height, dark) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
    paintMockWallpaper(new Cairo.Context(surface), width, height, dark);
    return surface;
}

/**
 * Render a clean, iconic mock GNOME Adwaita desktop (3:2 landscape or 2:3 portrait)
 * onto an offscreen Cairo.ImageSurface. Landscape shows side-by-side windows;
 * portrait genuinely reflows them vertically so 90° previews look authentic.
 */
function renderMockDesktopSurface(width, height, dark) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
    const cr = new Cairo.Context(surface);
    const isPortrait = height > width;

    // 1. Wallpaper gradient + atmospheric orbs
    paintMockWallpaper(cr, width, height, dark);

    // 2. GNOME Top Bar
    const panelH = 14;
    if (dark)
        cr.setSourceRGBA(0.07, 0.08, 0.10, 0.84);
    else
        cr.setSourceRGBA(0.97, 0.98, 0.99, 0.86);
    cr.rectangle(0, 0, width, panelH);
    cr.fill();

    // Activities pill (left), clock pill (center), indicators (right)
    if (dark)
        cr.setSourceRGBA(0.92, 0.94, 0.97, 0.88);
    else
        cr.setSourceRGBA(0.16, 0.18, 0.22, 0.82);
    roundedRectPath(cr, 7, 5, 14, 4, 2);
    cr.fill();
    roundedRectPath(cr, width / 2 - 18, 5, 36, 4, 2);
    cr.fill();
    roundedRectPath(cr, width - 25, 5, 18, 4, 2);
    cr.fill();

    // 3. Reflowed mock windows (side-by-side in landscape, stacked in portrait)
    const pad = 10;
    const dockReserve = 30;
    const workY = panelH + pad;
    const workW = width - pad * 2;
    const workH = height - workY - dockReserve;

    if (isPortrait) {
        const topH = Math.round(workH * 0.56);
        drawMockWindow(cr, pad, workY, workW, topH, dark, 'editor');
        drawMockWindow(cr, pad, workY + topH + 8, workW, workH - topH - 8, dark, 'terminal');
    } else {
        const leftW = Math.round(workW * 0.60);
        drawMockWindow(cr, pad, workY, leftW, workH, dark, 'editor');
        drawMockWindow(cr, pad + leftW + 8, workY, workW - leftW - 8, workH, dark, 'terminal');
    }

    // 4. Floating Dash-to-Dock + TouchUp gesture bar
    const dockW = Math.min(width - 28, 128);
    const dockH = 20;
    const dockX = (width - dockW) / 2;
    const dockY = height - dockH - 7;
    if (dark)
        cr.setSourceRGBA(0.11, 0.13, 0.17, 0.82);
    else
        cr.setSourceRGBA(1.0, 1.0, 1.0, 0.82);
    roundedRectPath(cr, dockX, dockY, dockW, dockH, 7);
    cr.fill();

    const appColors = [
        [0.21, 0.52, 0.89],
        [0.18, 0.76, 0.49],
        [0.90, 0.65, 0.04],
        [0.57, 0.25, 0.67],
        [0.88, 0.11, 0.14],
        [0.38, 0.63, 0.92],
    ];
    const iconSize = 12;
    const gap = 6;
    const totalW = appColors.length * iconSize + (appColors.length - 1) * gap;
    let ix = (width - totalW) / 2;
    for (const [r, g, b] of appColors) {
        cr.setSourceRGB(r, g, b);
        roundedRectPath(cr, ix, dockY + 4, iconSize, iconSize, 3.2);
        cr.fill();
        ix += iconSize + gap;
    }

    // Gesture bar pill
    if (dark)
        cr.setSourceRGBA(1, 1, 1, 0.45);
    else
        cr.setSourceRGBA(0.1, 0.12, 0.16, 0.35);
    roundedRectPath(cr, width / 2 - 22, height - 4, 44, 2, 1);
    cr.fill();

    return surface;
}

function drawMockWindow(cr, x, y, w, h, dark, kind) {
    // Soft window drop shadow
    cr.save();
    cr.setSourceRGBA(0, 0, 0, dark ? 0.32 : 0.15);
    roundedRectPath(cr, x, y + 3, w, h, 7);
    cr.fill();

    // Window body
    roundedRectPath(cr, x, y, w, h, 7);
    cr.clip();

    if (kind === 'terminal')
        cr.setSourceRGB(0.09, 0.10, 0.13);
    else if (dark)
        cr.setSourceRGB(0.13, 0.15, 0.18);
    else
        cr.setSourceRGB(0.97, 0.98, 0.99);
    cr.rectangle(x, y, w, h);
    cr.fill();

    // Headerbar
    const headerH = 15;
    if (kind === 'terminal')
        cr.setSourceRGB(0.15, 0.16, 0.20);
    else if (dark)
        cr.setSourceRGB(0.17, 0.19, 0.23);
    else
        cr.setSourceRGB(0.90, 0.92, 0.95);
    cr.rectangle(x, y, w, headerH);
    cr.fill();

    // Title bar pill + close dot
    if (kind === 'terminal' || dark)
        cr.setSourceRGBA(0.85, 0.88, 0.94, 0.65);
    else
        cr.setSourceRGBA(0.20, 0.23, 0.28, 0.65);
    roundedRectPath(cr, x + w / 2 - 22, y + 5.5, 44, 4, 2);
    cr.fill();

    cr.setSourceRGBA(0.88, 0.30, 0.32, 0.80);
    cr.arc(x + w - 9, y + headerH / 2, 2.6, 0, Math.PI * 2);
    cr.fill();

    // Stylized syntax / terminal lines (high-contrast geometry so rotation clarity shines)
    const palette = kind === 'terminal'
        ? [
            [0.56, 0.94, 0.64, 0.55],
            [0.38, 0.63, 0.92, 0.40],
            [0.88, 0.90, 0.95, 0.72],
            [0.88, 0.90, 0.95, 0.64],
            [0.56, 0.94, 0.64, 0.50],
            [0.38, 0.63, 0.92, 0.45],
        ]
        : [
            [0.38, 0.63, 0.92, 0.58],
            [0.56, 0.94, 0.64, 0.42],
            [0.96, 0.84, 0.36, 0.74],
            [0.86, 0.54, 0.87, 0.62],
            [0.60, 0.76, 0.95, 0.80],
            [0.56, 0.94, 0.64, 0.52],
            [0.96, 0.84, 0.36, 0.66],
            [0.38, 0.63, 0.92, 0.38],
        ];

    const lineStartY = y + headerH + 9;
    const lineStep = 10;
    const maxLines = Math.max(1, Math.floor((h - headerH - 14) / lineStep));
    const innerW = Math.max(20, w - 20);
    for (let i = 0; i < Math.min(maxLines, palette.length); i++) {
        const [r, g, b, frac] = palette[i];
        const indent = kind === 'editor' && (i > 0 && i < 6) ? 10 : 0;
        const barW = Math.max(14, (innerW - indent) * frac);
        if (!dark && kind === 'editor')
            cr.setSourceRGBA(r * 0.72, g * 0.72, b * 0.72, 0.85);
        else
            cr.setSourceRGBA(r, g, b, 0.88);
        roundedRectPath(cr, x + 10 + indent, lineStartY + i * lineStep, barW, 4, 2);
        cr.fill();
    }

    cr.restore();

    // Subtle 1px window outline
    cr.setSourceRGBA(dark ? 1 : 0, dark ? 1 : 0, dark ? 1 : 0, dark ? 0.09 : 0.12);
    cr.setLineWidth(1);
    roundedRectPath(cr, x + 0.5, y + 0.5, w - 1, h - 1, 7);
    cr.stroke();
}

/**
 * Produce a soft-blurred cached copy of a Cairo surface using multi-step
 * bilinear downscale/upscale (zero per-frame blur cost).
 */
function createSoftSurface(source, downscaleFactor) {
    const sw = source.getWidth();
    const sh = source.getHeight();
    const tw = Math.max(8, Math.round(sw / downscaleFactor));
    const th = Math.max(8, Math.round(sh / downscaleFactor));

    const small = new Cairo.ImageSurface(Cairo.Format.ARGB32, tw, th);
    const scr = new Cairo.Context(small);
    scr.scale(tw / sw, th / sh);
    const pat1 = new Cairo.SurfacePattern(source);
    pat1.setFilter(Cairo.Filter.BILINEAR);
    scr.setSource(pat1);
    scr.paint();

    const out = new Cairo.ImageSurface(Cairo.Format.ARGB32, sw, sh);
    const ocr = new Cairo.Context(out);
    ocr.scale(sw / tw, sh / th);
    const pat2 = new Cairo.SurfacePattern(small);
    pat2.setFilter(Cairo.Filter.BILINEAR);
    ocr.setSource(pat2);
    ocr.paint();
    return out;
}

/**
 * Embedded GNOME Settings-style interactive animation preview widget.
 *
 * Uses the exact same pure-JS `src/effects/*.js` + `src/lib/previewChoreography.js`
 * as the compositor runtime and browser sandbox, rendered onto a GTK4 DrawingArea
 * synced to VSync via add_tick_callback().
 */
export class EmbeddedPreviewCard {
    constructor(settings) {
        this._settings = settings;
        this._angle = 90;
        this._elapsedMs = 0;
        this._startTimeUs = null;
        this._tickId = 0;
        this._replayTimeoutId = 0;
        this._styleHandlerId = 0;
        this._settingsHandlerId = 0;
        this._surfaces = null;
        this._backdropBlurCache = new Map();

        this._styleManager = Adw.StyleManager.get_default();
        this._rebuildSurfaces();

        // Outer Adwaita card container
        this.widget = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            css_classes: ['card'],
            overflow: Gtk.Overflow.HIDDEN,
        });

        this._drawingArea = new Gtk.DrawingArea({
            content_height: 256,
            hexpand: true,
        });
        this._drawingArea.set_draw_func((_area, cr, width, height) => {
            this._draw(cr, width, height);
        });

        const click = new Gtk.GestureClick();
        click.connect('released', () => this.replay());
        this._drawingArea.add_controller(click);
        this.widget.append(this._drawingArea);

        this.widget.append(new Gtk.Separator({orientation: Gtk.Orientation.HORIZONTAL}));

        // Compact footer bar: 90° CW / 90° CCW / 180° pills + Replay + Duration readout
        const footer = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 12,
            margin_top: 8,
            margin_bottom: 8,
            margin_start: 12,
            margin_end: 12,
            valign: Gtk.Align.CENTER,
        });

        const angleBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            css_classes: ['linked'],
        });
        let firstToggle = null;
        for (const [label, angle] of [['90° CW', 90], ['90° CCW', -90], ['180°', 180]]) {
            const btn = new Gtk.ToggleButton({
                label,
                active: angle === this._angle,
            });
            if (firstToggle)
                btn.set_group(firstToggle);
            else
                firstToggle = btn;
            btn.connect('toggled', () => {
                if (btn.active && this._angle !== angle) {
                    this._angle = angle;
                    this.replay();
                }
            });
            angleBox.append(btn);
        }
        footer.append(angleBox);

        this._durationLabel = new Gtk.Label({
            hexpand: true,
            halign: Gtk.Align.END,
            css_classes: ['dim-label', 'numeric'],
        });
        footer.append(this._durationLabel);

        const replayBtn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            tooltip_text: 'Replay Preview',
            css_classes: ['flat'],
        });
        replayBtn.connect('clicked', () => this.replay());
        footer.append(replayBtn);

        this.widget.append(footer);

        // Live theme & GSettings listeners
        this._styleHandlerId = this._styleManager.connect('notify::dark', () => {
            this._rebuildSurfaces();
            this._drawingArea.queue_draw();
        });
        this._settingsHandlerId = this._settings.connect('changed', () => {
            this.scheduleReplay(110);
        });
        this.widget.connect('destroy', () => this.destroy());

        this._updateDurationLabel();
        this.scheduleReplay(180);
    }

    _readConfig() {
        return readSettingsConfig(this._settings);
    }

    _rebuildSurfaces() {
        const dark = this._styleManager.dark;
        const landscape = renderMockDesktopSurface(MOCK_LONG, MOCK_SHORT, dark);
        const portrait = renderMockDesktopSurface(MOCK_SHORT, MOCK_LONG, dark);
        this._surfaces = {
            landscape,
            landscapeSoft: createSoftSurface(landscape, 3.5),
            portrait,
            portraitSoft: createSoftSurface(portrait, 3.5),
            landscapeWallpaper: renderMockWallpaperSurface(MOCK_LONG, MOCK_SHORT, dark),
            portraitWallpaper: renderMockWallpaperSurface(MOCK_SHORT, MOCK_LONG, dark),
        };
        this._backdropBlurCache.clear();
    }

    /**
     * Dynamically reflect the user's backdropBlurRadius setting on the blurred
     * screen or wallpaper (cached per quantized radius bucket so dragging the
     * slider visibly updates blur).
     */
    _getBackdropSurface(wallpaper, isQuarter, scaledBlurRadius) {
        const surfaces = this._surfaces;
        const base = wallpaper
            ? (isQuarter ? surfaces.portraitWallpaper : surfaces.landscapeWallpaper)
            : (isQuarter ? surfaces.portrait : surfaces.landscape);
        if (scaledBlurRadius <= 0.5)
            return base;
        const bucket = Math.round(scaledBlurRadius);
        const cacheKey = `${wallpaper ? 'W' : 'F'}${isQuarter ? 'P' : 'L'}:${bucket}`;
        let cached = this._backdropBlurCache.get(cacheKey);
        if (!cached) {
            const downscale = clamp(1 + bucket * 0.65, 1.5, 22);
            cached = createSoftSurface(base, downscale);
            if (this._backdropBlurCache.size > 16)
                this._backdropBlurCache.clear();
            this._backdropBlurCache.set(cacheKey, cached);
        }
        return cached;
    }

    _currentTurn() {
        const config = this._readConfig();
        const isQuarter = Math.abs(this._angle) === 90;
        const ctx = createTurnContext({
            oldWidth: MOCK_LONG,
            oldHeight: MOCK_SHORT,
            newWidth: isQuarter ? MOCK_SHORT : MOCK_LONG,
            newHeight: isQuarter ? MOCK_LONG : MOCK_SHORT,
            angle: this._angle,
            scale: 1,
        });
        const effect = getEffect(config.effect);
        const meta = getEffectMeta(effect.id);
        const effectDurationMs = effect.getDurationMs(ctx, config);
        const timings = createEmbeddedPreviewTimings(effectDurationMs, this._angle);
        return {config, ctx, effect, meta, effectDurationMs, timings, isQuarter};
    }

    _updateDurationLabel() {
        const {effectDurationMs} = this._currentTurn();
        this._durationLabel.label = `${effectDurationMs} ms`;
    }

    scheduleReplay(delayMs = 100) {
        this._updateDurationLabel();
        if (this._replayTimeoutId) {
            GLib.source_remove(this._replayTimeoutId);
            this._replayTimeoutId = 0;
        }
        this._replayTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._replayTimeoutId = 0;
            this.replay();
            return GLib.SOURCE_REMOVE;
        });
    }

    replay() {
        this._stopTick();
        this._elapsedMs = 0;
        this._startTimeUs = null;
        this._updateDurationLabel();
        this._drawingArea.queue_draw();

        this._tickId = this._drawingArea.add_tick_callback((widget, frameClock) => {
            const nowUs = frameClock.get_frame_time();
            if (this._startTimeUs === null)
                this._startTimeUs = nowUs;

            const {timings} = this._currentTurn();
            this._elapsedMs = (nowUs - this._startTimeUs) / 1000;
            widget.queue_draw();

            if (this._elapsedMs >= timings.totalMs) {
                this._elapsedMs = timings.totalMs;
                this._tickId = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _draw(cr, areaW, areaH) {
        const {config, ctx, effect, meta, timings, isQuarter} = this._currentTurn();
        const dark = this._styleManager.dark;

        // Subtle stage backdrop inside the Adwaita card
        const bgGrad = new Cairo.RadialGradient(
            areaW / 2, areaH / 2, 10,
            areaW / 2, areaH / 2, Math.max(areaW, areaH) * 0.65
        );
        if (dark) {
            bgGrad.addColorStopRGB(0, 0.14, 0.16, 0.21);
            bgGrad.addColorStopRGB(1, 0.09, 0.10, 0.13);
        } else {
            bgGrad.addColorStopRGB(0, 0.93, 0.94, 0.97);
            bgGrad.addColorStopRGB(1, 0.86, 0.88, 0.92);
        }
        cr.setSource(bgGrad);
        cr.paint();

        const stage = evaluatePreviewStage(this._elapsedMs, timings, this._angle, 1.0);
        const frame = effect.evaluateFrame(stage.effectProgress, ctx, config);
        const backdropStyle = resolveBackdropStyle(meta, config);

        // Fit rotated tablet bezel comfortably inside the card at every intermediate angle
        const bezelPad = 14;
        const maxSpan = Math.hypot(MOCK_LONG + bezelPad * 2, MOCK_SHORT + bezelPad * 2);
        const fitScale = Math.min((areaW - 24) / maxSpan, (areaH - 20) / maxSpan) * 1.16;

        cr.save();
        cr.translate(areaW / 2, areaH / 2);
        cr.scale(fitScale, fitScale);
        cr.rotate(stage.bezelRotZ * DEG2RAD);

        const chassisW = ctx.newWidth + bezelPad * 2;
        const chassisH = ctx.newHeight + bezelPad * 2;

        // Tablet outer shadow
        cr.setSourceRGBA(0, 0, 0, dark ? 0.45 : 0.22);
        roundedRectPath(cr, -chassisW / 2, -chassisH / 2 + 8, chassisW, chassisH, 24);
        cr.fill();

        // Dark aluminum tablet bezel
        cr.setSourceRGB(0.11, 0.13, 0.16);
        roundedRectPath(cr, -chassisW / 2, -chassisH / 2, chassisW, chassisH, 22);
        cr.fill();

        cr.setSourceRGBA(1, 1, 1, 0.14);
        cr.setLineWidth(1.5);
        roundedRectPath(cr, -chassisW / 2 + 0.75, -chassisH / 2 + 0.75, chassisW - 1.5, chassisH - 1.5, 21.5);
        cr.stroke();

        // Top bezel camera dot (makes physical hand rotation visually unmistakable)
        cr.setSourceRGBA(1, 1, 1, 0.28);
        cr.arc(0, -chassisH / 2 + bezelPad / 2, 3.2, 0, Math.PI * 2);
        cr.fill();

        // Clip to the virtual tablet screen glass
        roundedRectPath(cr, -ctx.newWidth / 2, -ctx.newHeight / 2, ctx.newWidth, ctx.newHeight, 6);
        cr.clip();

        // 1. Backdrop layer inside the tablet glass
        if (backdropStyle === 'black') {
            cr.setSourceRGB(0, 0, 0);
            cr.paint();
        } else if (backdropStyle === 'dark') {
            cr.setSourceRGB(0.08, 0.09, 0.10);
            cr.paint();
        } else {
            const blurSrc = this._getBackdropSurface(
                backdropStyle === 'blurred-wallpaper', isQuarter, frame.backdrop.blurRadius);
            cr.save();
            const cover = computeCoverScale(ctx.newWidth, ctx.newHeight, blurSrc.getWidth(), blurSrc.getHeight());
            const bs = cover * frame.backdrop.scale;
            cr.scale(bs, bs);
            cr.translate(-blurSrc.getWidth() / 2, -blurSrc.getHeight() / 2);
            const pat = new Cairo.SurfacePattern(blurSrc);
            pat.setFilter(Cairo.Filter.BILINEAR);
            cr.setSource(pat);
            cr.paintWithAlpha(clamp(frame.backdrop.opacity, 0, 1));
            cr.restore();

            // Dim to match Shell.BlurEffect brightness
            const dim = 1 - clamp(frame.backdrop.brightness, 0.1, 1.0);
            if (dim > 0.01) {
                cr.setSourceRGBA(0, 0, 0, dim);
                cr.paint();
            }
        }

        const {clip, oldLayer, newLayer} = frame;
        // cornerRadius is already proportionally scaled by ctx.unitScale inside evaluateFrame().
        const previewCornerR = clip.cornerRadius;

        // 2. Soft drop shadow behind floating card
        if ((clip.shadowOpacity ?? 0) > 0.01) {
            cr.save();
            cr.rotate(clip.rotationZ * DEG2RAD);
            cr.scale(clip.scaleX, clip.scaleY);
            for (const [spread, alphaScale] of [[10, 0.16], [5, 0.24], [1, 0.30]]) {
                cr.setSourceRGBA(0, 0, 0, clip.shadowOpacity * alphaScale);
                roundedRectPath(
                    cr,
                    -clip.width / 2 - spread,
                    -clip.height / 2 - spread + 5,
                    clip.width + spread * 2,
                    clip.height + spread * 2,
                    previewCornerR + spread * 0.6
                );
                cr.fill();
            }
            cr.restore();
        }

        // 3. Morphing rounded clip container + co-rotating old/new layers
        cr.save();
        cr.rotate(clip.rotationZ * DEG2RAD);
        cr.scale(clip.scaleX, clip.scaleY);
        roundedRectPath(cr, -clip.width / 2, -clip.height / 2, clip.width, clip.height, previewCornerR);
        cr.clip();

        this._drawLayer(
            cr,
            this._surfaces.landscape,
            this._surfaces.landscapeSoft,
            oldLayer,
            ctx.unitScale
        );
        this._drawLayer(
            cr,
            isQuarter ? this._surfaces.portrait : this._surfaces.landscape,
            isQuarter ? this._surfaces.portraitSoft : this._surfaces.landscapeSoft,
            newLayer,
            ctx.unitScale
        );
        cr.restore();

        cr.restore();
    }

    _drawLayer(cr, sharpSurface, softSurface, layer, unitScale) {
        const alpha = clamp(layer.opacity, 0, 1);
        if (alpha <= 0.002)
            return;

        cr.save();
        cr.rotate(layer.rotationZ * DEG2RAD);
        cr.scale(layer.scaleX, layer.scaleY);

        const maxRefBlur = Math.max(0.5, 8.0 * unitScale);
        const blurMix = clamp((layer.blurRadius ?? 0) / maxRefBlur, 0, 1);
        const w = sharpSurface.getWidth();
        const h = sharpSurface.getHeight();
        cr.translate(-w / 2, -h / 2);

        if (blurMix < 0.99) {
            const pSharp = new Cairo.SurfacePattern(sharpSurface);
            pSharp.setFilter(Cairo.Filter.BILINEAR);
            cr.setSource(pSharp);
            cr.paintWithAlpha(alpha * (1 - blurMix * 0.65));
        }
        if (blurMix > 0.02) {
            const pSoft = new Cairo.SurfacePattern(softSurface);
            pSoft.setFilter(Cairo.Filter.BILINEAR);
            cr.setSource(pSoft);
            cr.paintWithAlpha(alpha * blurMix);
        }
        cr.restore();
    }

    _stopTick() {
        if (this._tickId) {
            this._drawingArea.remove_tick_callback(this._tickId);
            this._tickId = 0;
        }
    }

    destroy() {
        this._stopTick();
        if (this._replayTimeoutId) {
            GLib.source_remove(this._replayTimeoutId);
            this._replayTimeoutId = 0;
        }
        if (this._styleHandlerId) {
            this._styleManager.disconnect(this._styleHandlerId);
            this._styleHandlerId = 0;
        }
        if (this._settingsHandlerId) {
            this._settings.disconnect(this._settingsHandlerId);
            this._settingsHandlerId = 0;
        }
        this._surfaces = null;
        this._backdropBlurCache.clear();
    }
}
