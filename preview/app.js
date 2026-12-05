// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {
    BACKDROP_STYLES,
    DEFAULT_CONFIG,
    EFFECT_CATALOG,
    isBlurredBackdrop,
    resolveBackdropStyle,
} from '../src/effects/catalog.js';
import {getEffect, getEffectMeta} from '../src/effects/index.js';
import {computeCoverScale, createTurnContext} from '../src/lib/geometry.js';
import {computeRenderNeeds, layerBlurMix} from '../src/lib/renderNeeds.js';
import {createPreviewTimings, evaluatePreviewStage} from '../src/lib/previewChoreography.js';

// Spin My Screen blur radii (Shell.BlurEffect, layer pre-blur) span ~2*sigma of CSS blur().
const CSS_BLUR_SIGMA_RATIO = 0.5;

if (window.location.protocol === 'file:')
    document.getElementById('file-warning')?.classList.remove('hidden');

const ASPECT_PRESETS = {
    '3:2': {w: 720, h: 480},    // Scaled 2256x1504 (Odette)
    '16:10': {w: 720, h: 450},
    '16:9': {w: 736, h: 414},
};

const state = {
    config: {...DEFAULT_CONFIG},
    angle: 90,
    startOrientation: 'landscape',
    aspect: '3:2',
    viewMode: 'physical',
    slowMo: 1.0,
    theme: 'dark',
    loop: false,
    progress: 0,
    playing: false,
    rafId: 0,
    startTime: 0,
    customOldUrl: null,
    customNewUrl: null,
    oldMockUrl: null,
    newMockUrl: null,
    wallpaperMockUrl: null,
    backdropUrl: null,
};

// DOM references
const chassisEl = document.getElementById('tablet-chassis');
const overlayEl = document.getElementById('stage-overlay');
const backdropEl = document.getElementById('layer-backdrop');
const backdropImg = document.getElementById('img-backdrop');
const shadowEl = document.getElementById('layer-shadow');
const clipEl = document.getElementById('layer-clip');
const oldEl = document.getElementById('layer-old');
const newEl = document.getElementById('layer-new');
const oldImg = document.getElementById('img-old');
const newImg = document.getElementById('img-new');
const oldSoftImg = document.getElementById('img-old-soft');
const newSoftImg = document.getElementById('img-new-soft');
const scrubber = document.getElementById('scrubber');
const lblProgress = document.getElementById('lbl-progress');
const lblDuration = document.getElementById('lbl-duration');
const telemetryEl = document.getElementById('telemetry');
const presetListEl = document.getElementById('preset-list');
const presetSummaryEl = document.getElementById('preset-summary');
const backdropSelect = document.getElementById('sel-backdrop');

/**
 * Paint the mock GNOME wallpaper (gradient + atmospheric orbs) shared by the
 * mock desktop and the blurred-wallpaper backdrop.
 */
function paintMockWallpaper(g, width, height, dark) {
    const bg = g.createLinearGradient(0, 0, width, height);
    if (dark) {
        bg.addColorStop(0, '#13223b');
        bg.addColorStop(0.5, '#1d1b38');
        bg.addColorStop(1, '#261830');
    } else {
        bg.addColorStop(0, '#c8dff8');
        bg.addColorStop(0.5, '#e5d8f5');
        bg.addColorStop(1, '#f8dfd4');
    }
    g.fillStyle = bg;
    g.fillRect(0, 0, width, height);

    const orb1 = g.createRadialGradient(width * 0.28, height * 0.3, 10, width * 0.28, height * 0.3, Math.max(width, height) * 0.5);
    orb1.addColorStop(0, dark ? 'rgba(98, 160, 234, 0.38)' : 'rgba(53, 132, 228, 0.25)');
    orb1.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = orb1;
    g.fillRect(0, 0, width, height);

    const orb2 = g.createRadialGradient(width * 0.78, height * 0.72, 10, width * 0.78, height * 0.72, Math.max(width, height) * 0.45);
    orb2.addColorStop(0, dark ? 'rgba(224, 98, 180, 0.28)' : 'rgba(224, 118, 170, 0.24)');
    orb2.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = orb2;
    g.fillRect(0, 0, width, height);
}

function renderMockWallpaper(width, height, theme) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    paintMockWallpaper(g, width, height, theme === 'dark');
    return canvas.toDataURL('image/png');
}

/**
 * Draw a crisp, realistic GNOME 51 desktop scene onto an offscreen canvas so
 * aspect-ratio morphing, font sharpness, top bar, dock, and dark/light contrast
 * can be judged faithfully without needing real screenshots.
 */
function renderMockDesktop(width, height, theme, label) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    const dark = theme === 'dark';
    const isPortrait = height > width;

    // 1. Wallpaper gradient + atmospheric orbs
    paintMockWallpaper(g, width, height, dark);

    // 2. GNOME Top Panel (frosted)
    const panelH = 22;
    g.fillStyle = dark ? 'rgba(18, 20, 26, 0.78)' : 'rgba(248, 249, 252, 0.82)';
    g.fillRect(0, 0, width, panelH);

    // Activities pill
    g.fillStyle = dark ? '#e6eaf2' : '#242934';
    roundRect(g, 10, 7, 22, 7, 3.5);
    g.fill();
    g.globalAlpha = 0.45;
    roundRect(g, 36, 8, 6, 5, 2.5);
    g.fill();
    g.globalAlpha = 1;

    // Centered clock
    g.font = '600 11px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = dark ? '#f0f3f8' : '#1f232b';
    g.fillText(`Sun 10:48 PM · ${label}`, width / 2, panelH / 2 + 0.5);

    // Right system indicators
    g.textAlign = 'right';
    g.fillText('Wi-Fi  94%', width - 12, panelH / 2 + 0.5);

    // 3. Application windows (reflowed naturally between landscape & portrait!)
    const pad = 18;
    const dockReserve = 50;
    const workY = panelH + pad;
    const workH = height - workY - dockReserve;
    const workW = width - pad * 2;

    if (isPortrait) {
        // Stacked layout in portrait: Editor on top, Terminal below
        const topH = Math.round(workH * 0.58);
        drawMockWindow(g, pad, workY, workW, topH, dark, 'Code — spin-my-screen', 'editor');
        drawMockWindow(g, pad, workY + topH + 12, workW, workH - topH - 12, dark, 'Ghostty — zsh', 'terminal');
    } else {
        // Side-by-side layout in landscape
        const leftW = Math.round(workW * 0.62);
        drawMockWindow(g, pad, workY, leftW, workH, dark, 'Code — spin-my-screen', 'editor');
        drawMockWindow(g, pad + leftW + 12, workY, workW - leftW - 12, workH, dark, 'Ghostty — zsh', 'terminal');
    }

    // 4. Floating Dash-to-Dock + TouchUp home pill
    const dockW = Math.min(width - 40, 210);
    const dockH = 34;
    const dockX = (width - dockW) / 2;
    const dockY = height - dockH - 12;
    g.fillStyle = dark ? 'rgba(28, 32, 42, 0.78)' : 'rgba(255, 255, 255, 0.78)';
    roundRect(g, dockX, dockY, dockW, dockH, 12);
    g.fill();
    g.strokeStyle = dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.1)';
    g.lineWidth = 1;
    g.stroke();

    const colors = ['#3584e4', '#2ec27e', '#e5a50a', '#9141ac', '#e01b24', '#62a0ea'];
    const iconSize = 20;
    const gap = 10;
    const totalIconsW = colors.length * iconSize + (colors.length - 1) * gap;
    let ix = (width - totalIconsW) / 2;
    for (const c of colors) {
        g.fillStyle = c;
        roundRect(g, ix, dockY + 7, iconSize, iconSize, 5);
        g.fill();
        ix += iconSize + gap;
    }

    // TouchUp gesture bar pill
    g.fillStyle = dark ? 'rgba(255, 255, 255, 0.45)' : 'rgba(20, 24, 32, 0.35)';
    roundRect(g, width / 2 - 36, height - 6, 72, 3, 1.5);
    g.fill();

    return canvas.toDataURL('image/png');
}

function drawMockWindow(g, x, y, w, h, dark, title, kind) {
    g.save();
    // Window shadow + rounded body
    g.shadowColor = 'rgba(0, 0, 0, 0.35)';
    g.shadowBlur = 18;
    g.shadowOffsetY = 6;
    g.fillStyle = kind === 'terminal'
        ? (dark ? '#17191e' : '#1f232b')
        : (dark ? '#20242c' : '#f7f8fa');
    roundRect(g, x, y, w, h, 11);
    g.fill();
    g.restore();

    g.save();
    roundRect(g, x, y, w, h, 11);
    g.clip();

    // Headerbar
    const headerH = 26;
    g.fillStyle = kind === 'terminal'
        ? '#242832'
        : (dark ? '#282d38' : '#e6e9f0');
    g.fillRect(x, y, w, headerH);

    // Header title
    g.font = '600 10.5px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = kind === 'terminal' || dark ? '#e1e6f0' : '#262b36';
    g.fillText(title, x + w / 2, y + headerH / 2);

    // Adwaita window controls (right side)
    const btnColors = ['#6b7280', '#6b7280', '#c061cb'];
    btnColors.forEach((c, idx) => {
        g.fillStyle = idx === 2 ? 'rgba(224, 27, 36, 0.72)' : 'rgba(140, 150, 170, 0.45)';
        g.beginPath();
        g.arc(x + w - 42 + idx * 14, y + headerH / 2, 4, 0, Math.PI * 2);
        g.fill();
    });

    // Window body content (crisp code/terminal lines to judge aliasing & legibility)
    g.textAlign = 'left';
    g.font = '11px ui-monospace, monospace';
    const bodyY = y + headerH + 14;
    const lineH = 15;
    const maxLines = Math.max(1, Math.floor((h - headerH - 20) / lineH));

    if (kind === 'editor') {
        const lines = [
            ['#62a0ea', 'export const FloatingCardEffect = {'],
            ['#8ff0a4', '  id: "floating-card",'],
            ['#9aa3b2', '  evaluateFrame(t, ctx, config) {'],
            ['#f9f06b', '    const pTurn = EASINGS.screenRotation(t);'],
            ['#f9f06b', '    const dip  = asymBell(t, 0.36);'],
            ['#99c1f1', '    const scale = 1 - (1 - dipScale) * dip;'],
            ['#dc8add', '    return { backdrop, clip, oldLayer, newLayer };'],
            ['#9aa3b2', '  },'],
            ['#62a0ea', '};'],
            ['#77767b', '// Seamless 60/120fps dual-texture rotation'],
            ['#8ff0a4', 'const cover = computeCoverScale(w, h, ow, oh);'],
            ['#f8e45c', 'const newOpacity = smoothstep(0.14, 0.56, t);'],
            ['#99c1f1', 'clip.rotation_angle_z = angle * (1 - pTurn);'],
        ];
        for (let i = 0; i < Math.min(maxLines, lines.length); i++) {
            const [color, text] = lines[i];
            g.fillStyle = dark ? 'rgba(154,163,178,0.4)' : 'rgba(60,70,90,0.4)';
            g.fillText(String(i + 1).padStart(2, ' '), x + 12, bodyY + i * lineH);
            g.fillStyle = dark ? color : darkenForLight(color);
            g.fillText(text, x + 36, bodyY + i * lineH);
        }
    } else {
        const lines = [
            ['#8ff0a4', 'codgi@odette ~/GitHub/spin-my-screen'],
            ['#62a0ea', '❯ make test'],
            ['#e6eaf2', '✓ motion & geometry (12 passed)'],
            ['#e6eaf2', '✓ effects invariants (64 passed)'],
            ['#e6eaf2', '✓ controller state machine (9 passed)'],
            ['#8ff0a4', 'All 85 checks passed in 14 ms'],
            ['#62a0ea', '❯ nix build .#default'],
            ['#9aa3b2', '→ spin-my-screen@codgician.me'],
        ];
        for (let i = 0; i < Math.min(maxLines, lines.length); i++) {
            const [color, text] = lines[i];
            g.fillStyle = color;
            g.fillText(text, x + 12, bodyY + i * lineH);
        }
    }

    g.restore();

    // Subtle border
    g.strokeStyle = dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.12)';
    g.lineWidth = 1;
    roundRect(g, x, y, w, h, 11);
    g.stroke();
}

function darkenForLight(hex) {
    const map = {
        '#62a0ea': '#1c71d8',
        '#8ff0a4': '#26a269',
        '#9aa3b2': '#5e687a',
        '#f9f06b': '#a56700',
        '#99c1f1': '#1a5fb4',
        '#dc8add': '#813d9c',
        '#77767b': '#6e7684',
        '#f8e45c': '#9c6500',
    };
    return map[hex] ?? '#242934';
}

function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
}

function currentDimensions() {
    const base = ASPECT_PRESETS[state.aspect];
    const startLandscape = state.startOrientation === 'landscape';
    const oldWidth = startLandscape ? base.w : base.h;
    const oldHeight = startLandscape ? base.h : base.w;
    const isQuarter = Math.abs(state.angle) === 90;
    const newWidth = isQuarter ? oldHeight : oldWidth;
    const newHeight = isQuarter ? oldWidth : oldHeight;
    return {oldWidth, oldHeight, newWidth, newHeight};
}

function rebuildMockFrames() {
    const {oldWidth, oldHeight, newWidth, newHeight} = currentDimensions();
    const oldLabel = oldWidth >= oldHeight ? 'Landscape' : 'Portrait';
    const newLabel = newWidth >= newHeight ? 'Landscape' : 'Portrait';

    state.oldMockUrl = renderMockDesktop(oldWidth, oldHeight, state.theme, `Before (${oldLabel})`);
    state.newMockUrl = renderMockDesktop(newWidth, newHeight, state.theme, `After (${newLabel})`);
    state.wallpaperMockUrl = renderMockWallpaper(newWidth, newHeight, state.theme);

    oldImg.src = oldSoftImg.src = state.customOldUrl ?? state.oldMockUrl;
    newImg.src = newSoftImg.src = state.customNewUrl ?? state.newMockUrl;

    overlayEl.style.width = `${newWidth}px`;
    overlayEl.style.height = `${newHeight}px`;

    // Fit stage nicely inside the available viewport container.
    const wrap = document.querySelector('.viewport-wrap');
    const maxDim = Math.hypot(newWidth, newHeight) + 56;
    const avail = Math.min(wrap.clientWidth, wrap.clientHeight) - 16;
    const fitScale = Math.min(1, Math.max(0.45, avail / maxDim));
    chassisEl.dataset.fitScale = String(fitScale);

    renderAtProgress(state.progress);
}

function renderAtProgress(t) {
    state.progress = t;
    scrubber.value = String(t);

    const dims = currentDimensions();
    const ctx = createTurnContext({...dims, angle: state.angle, scale: 1});
    const effect = getEffect(state.config.effect);
    const meta = getEffectMeta(effect.id);
    const effectDurationMs = effect.getDurationMs(ctx, state.config);

    let effectProgress = t;
    let chassisRot = 0;
    let phaseLabel = '';

    if (state.viewMode === 'physical') {
        const timings = createPreviewTimings(effectDurationMs, state.angle);
        const elapsedMs = t * timings.totalMs;
        const stage = evaluatePreviewStage(elapsedMs, timings, state.angle);
        chassisRot = stage.bezelRotZ;
        effectProgress = stage.effectProgress;
        lblDuration.textContent = `${timings.totalMs} ms`;
        lblProgress.textContent = `${Math.round(elapsedMs)} ms`;

        if (elapsedMs < timings.turnMs)
            phaseLabel = 'HAND TURN · ';
        else if (elapsedMs < timings.turnMs + timings.pauseMs)
            phaseLabel = 'SENSOR PAUSE · ';
        else if (elapsedMs < timings.turnMs + timings.pauseMs + timings.effectMs)
            phaseLabel = `EFFECT t=${effectProgress.toFixed(2)} · `;
        else
            phaseLabel = 'SETTLED · ';
    } else {
        lblDuration.textContent = `${effectDurationMs} ms`;
        lblProgress.textContent = `t = ${t.toFixed(3)}`;
    }

    const frame = effect.evaluateFrame(effectProgress, ctx, state.config);
    const {layerBlurRadius} = computeRenderNeeds(effect, ctx, state.config);
    const backdropStyle = resolveBackdropStyle(meta, state.config);

    const fitScale = Number(chassisEl.dataset.fitScale || '1');
    chassisEl.style.transform = `scale(${fitScale}) rotate(${chassisRot.toFixed(2)}deg)`;

    // Backdrop
    if (backdropStyle === 'black') {
        overlayEl.style.background = '#000000';
        backdropEl.style.display = 'none';
    } else if (backdropStyle === 'dark') {
        overlayEl.style.background = '#14161a';
        backdropEl.style.display = 'none';
    } else {
        overlayEl.style.background = '#14161a';
        backdropEl.style.display = 'block';
        const backdropUrl = backdropStyle === 'blurred-wallpaper'
            ? state.wallpaperMockUrl
            : state.customNewUrl ?? state.newMockUrl;
        if (state.backdropUrl !== backdropUrl) {
            state.backdropUrl = backdropUrl;
            backdropImg.src = backdropUrl;
        }
        const cover = computeCoverScale(ctx.newWidth, ctx.newHeight, ctx.newWidth, ctx.newHeight);
        backdropImg.style.width = `${ctx.newWidth}px`;
        backdropImg.style.height = `${ctx.newHeight}px`;
        backdropImg.style.transform = `translate(-50%, -50%) scale(${(cover * frame.backdrop.scale).toFixed(4)})`;
        backdropImg.style.filter = `blur(${(frame.backdrop.blurRadius * CSS_BLUR_SIGMA_RATIO).toFixed(1)}px) brightness(${frame.backdrop.brightness.toFixed(2)})`;
        backdropEl.style.opacity = String(frame.backdrop.opacity);
    }

    // Shadow behind floating card
    const {clip, oldLayer, newLayer} = frame;
    if ((clip.shadowOpacity ?? 0) > 0.01) {
        shadowEl.style.display = 'block';
        shadowEl.style.width = `${clip.width}px`;
        shadowEl.style.height = `${clip.height}px`;
        shadowEl.style.borderRadius = `${clip.cornerRadius.toFixed(1)}px`;
        shadowEl.style.opacity = clip.shadowOpacity.toFixed(3);
        shadowEl.style.transform = `translate(-50%, -50%) rotate(${clip.rotationZ.toFixed(2)}deg) scale(${clip.scaleX.toFixed(4)}, ${clip.scaleY.toFixed(4)})`;
    } else {
        shadowEl.style.display = 'none';
    }

    // Clip container
    clipEl.style.width = `${clip.width}px`;
    clipEl.style.height = `${clip.height}px`;
    clipEl.style.borderRadius = `${clip.cornerRadius.toFixed(1)}px`;
    clipEl.style.opacity = clip.opacity.toFixed(3);
    clipEl.style.transform = `translate(-50%, -50%) rotate(${clip.rotationZ.toFixed(2)}deg) scale(${clip.scaleX.toFixed(4)}, ${clip.scaleY.toFixed(4)})`;

    // Old & new content layers
    applyLayerCss(oldEl, oldSoftImg, oldLayer, layerBlurRadius);
    applyLayerCss(newEl, newSoftImg, newLayer, layerBlurRadius);

    telemetryEl.textContent =
        `${phaseLabel}clip(${Math.round(clip.width)}×${Math.round(clip.height)}, rot=${clip.rotationZ.toFixed(1)}°, scale=${clip.scaleX.toFixed(2)}, r=${clip.cornerRadius.toFixed(0)}px) · ` +
        `old(α=${oldLayer.opacity.toFixed(2)}, rot=${oldLayer.rotationZ.toFixed(1)}°, blur=${oldLayer.blurRadius.toFixed(1)}) · ` +
        `new(α=${newLayer.opacity.toFixed(2)}, rot=${newLayer.rotationZ.toFixed(1)}°, blur=${newLayer.blurRadius.toFixed(1)})`;
}

/**
 * Project one layer like the GNOME renderer: the sharp frame crossfaded toward
 * a statically pre-blurred copy by `layerBlurMix()`, faded as one group.
 */
function applyLayerCss(el, softImg, layer, layerBlurRadius) {
    if (layer.opacity <= 0.002) {
        el.style.display = 'none';
        return;
    }
    el.style.display = 'block';
    el.style.width = `${layer.width}px`;
    el.style.height = `${layer.height}px`;
    el.style.opacity = layer.opacity.toFixed(3);
    el.style.transform = `translate(-50%, -50%) rotate(${layer.rotationZ.toFixed(2)}deg) scale(${layer.scaleX.toFixed(4)}, ${layer.scaleY.toFixed(4)})`;
    const blurMix = layerBlurMix(layer.blurRadius ?? 0, layerBlurRadius);
    softImg.style.display = blurMix > 0 ? 'block' : 'none';
    softImg.style.opacity = blurMix.toFixed(3);
    softImg.style.filter = `blur(${(layerBlurRadius * CSS_BLUR_SIGMA_RATIO).toFixed(2)}px)`;
}

function play() {
    cancelAnimationFrame(state.rafId);
    state.playing = true;
    state.startTime = performance.now();

    const step = now => {
        if (!state.playing)
            return;
        const dims = currentDimensions();
        const ctx = createTurnContext({...dims, angle: state.angle, scale: 1});
        const effect = getEffect(state.config.effect);
        const effectDurationMs = effect.getDurationMs(ctx, state.config);
        const baseDurationMs = state.viewMode === 'physical'
            ? createPreviewTimings(effectDurationMs, state.angle).totalMs
            : effectDurationMs;
        const durationMs = baseDurationMs / state.slowMo;
        const elapsed = now - state.startTime;
        const t = Math.min(1, elapsed / Math.max(16, durationMs));
        renderAtProgress(t);

        if (t < 1) {
            state.rafId = requestAnimationFrame(step);
        } else if (state.loop) {
            setTimeout(() => {
                if (state.loop && state.playing)
                    play();
            }, 550);
        } else {
            state.playing = false;
        }
    };
    state.rafId = requestAnimationFrame(step);
}

function stopPlayback() {
    state.playing = false;
    cancelAnimationFrame(state.rafId);
}

function buildControls() {
    // Preset buttons
    for (const item of EFFECT_CATALOG) {
        const btn = document.createElement('button');
        btn.textContent = item.name;
        btn.dataset.effectId = item.id;
        if (item.id === state.config.effect)
            btn.classList.add('active');
        btn.addEventListener('click', () => {
            state.config.effect = item.id;
            updatePresetUI();
            play();
        });
        presetListEl.appendChild(btn);
    }

    // Backdrop select
    for (const item of BACKDROP_STYLES) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.label;
        backdropSelect.appendChild(opt);
    }
    backdropSelect.value = state.config.backdropStyle;
    backdropSelect.addEventListener('change', () => {
        state.config.backdropStyle = backdropSelect.value;
        updatePresetUI();
    });

    // Segmented controls
    wireSegmented('#seg-angle', btn => {
        state.angle = Number(btn.dataset.angle);
        rebuildMockFrames();
        play();
    });
    wireSegmented('#seg-orient', btn => {
        state.startOrientation = btn.dataset.orient;
        rebuildMockFrames();
        play();
    });
    wireSegmented('#seg-aspect', btn => {
        state.aspect = btn.dataset.aspect;
        rebuildMockFrames();
        play();
    });
    wireSegmented('#seg-view', btn => {
        state.viewMode = btn.dataset.view;
        renderAtProgress(state.progress);
        play();
    });
    wireSegmented('#seg-slowmo', btn => {
        state.slowMo = Number(btn.dataset.speed);
        play();
    });
    wireSegmented('#seg-theme', btn => {
        state.theme = btn.dataset.theme;
        rebuildMockFrames();
    });

    // Sliders
    wireSlider('cardDipScale', v => v.toFixed(2));
    wireSlider('cardCornerRadius', v => `${Math.round(v)} px`);
    wireSlider('shortArcDegrees', v => `${Math.round(v)}°`);
    wireSlider('motionBlurRadius', v => `${v.toFixed(1)} px`);
    wireSlider('durationScale', v => `${v.toFixed(2)}×`);
    wireSlider('backdropBlurRadius', v => `${Math.round(v)} px`);
    wireSlider('backdropBrightness', v => v.toFixed(2));

    // Scrubber
    scrubber.addEventListener('input', () => {
        stopPlayback();
        renderAtProgress(Number(scrubber.value));
    });

    // Play / Loop
    document.getElementById('btn-play').addEventListener('click', play);
    const loopBtn = document.getElementById('btn-loop');
    loopBtn.addEventListener('click', () => {
        state.loop = !state.loop;
        loopBtn.textContent = `↻ Loop: ${state.loop ? 'On' : 'Off'}`;
        loopBtn.classList.toggle('active', state.loop);
        if (state.loop)
            play();
    });

    // Custom screenshot uploads
    wireUpload('file-old', url => {
        state.customOldUrl = url;
        oldImg.src = oldSoftImg.src = url;
        renderAtProgress(state.progress);
    });
    wireUpload('file-new', url => {
        state.customNewUrl = url;
        newImg.src = newSoftImg.src = url;
        renderAtProgress(state.progress);
    });
    document.getElementById('btn-reset-img').addEventListener('click', () => {
        state.customOldUrl = null;
        state.customNewUrl = null;
        rebuildMockFrames();
    });

    // Export Home Manager Nix block
    document.getElementById('btn-copy-nix').addEventListener('click', async () => {
        const c = state.config;
        const snippet = [
            'dconf.settings."org/gnome/shell/extensions/spin-my-screen" = {',
            `  effect = "${c.effect}";`,
            `  duration-scale = ${c.durationScale.toFixed(2)};`,
            `  backdrop-style = "${c.backdropStyle}";`,
            `  backdrop-blur-radius = ${Math.round(c.backdropBlurRadius)};`,
            `  backdrop-brightness = ${c.backdropBrightness.toFixed(2)};`,
            `  card-dip-scale = ${c.cardDipScale.toFixed(2)};`,
            `  card-corner-radius = ${Math.round(c.cardCornerRadius)};`,
            `  short-arc-degrees = ${Math.round(c.shortArcDegrees)};`,
            `  motion-blur-radius = ${c.motionBlurRadius.toFixed(1)};`,
            '};',
        ].join('\n');
        const status = document.getElementById('copy-status');
        try {
            await navigator.clipboard.writeText(snippet);
            status.textContent = 'Copied dconf.settings block to clipboard.';
        } catch {
            status.textContent = snippet;
        }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', event => {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement)
            return;
        if (event.code === 'Space') {
            event.preventDefault();
            play();
        }
    });

    window.addEventListener('resize', rebuildMockFrames);
    updatePresetUI();
}

function updatePresetUI() {
    const meta = getEffectMeta(state.config.effect);
    presetSummaryEl.textContent = meta.summary;
    for (const btn of presetListEl.querySelectorAll('button'))
        btn.classList.toggle('active', btn.dataset.effectId === meta.id);

    // Show only the controls the preset and its resolved backdrop use.
    const active = new Set(meta.tunables ?? []);
    for (const row of document.querySelectorAll('[data-tunable]'))
        row.classList.toggle('hidden', !active.has(row.dataset.tunable));
    const blurred = isBlurredBackdrop(resolveBackdropStyle(meta, state.config));
    for (const row of document.querySelectorAll('[data-blurred-backdrop]'))
        row.classList.toggle('hidden', !blurred);

    renderAtProgress(state.progress);
}

function wireSegmented(selector, onChange) {
    const group = document.querySelector(selector);
    for (const btn of group.querySelectorAll('button')) {
        btn.addEventListener('click', () => {
            for (const sibling of group.querySelectorAll('button'))
                sibling.classList.remove('active');
            btn.classList.add('active');
            onChange(btn);
        });
    }
}

function wireSlider(key, format) {
    const input = document.getElementById(`inp-${key}`);
    const label = document.getElementById(`val-${key}`);
    input.value = String(state.config[key]);
    label.textContent = format(state.config[key]);
    input.addEventListener('input', () => {
        const value = Number(input.value);
        state.config[key] = value;
        label.textContent = format(value);
        renderAtProgress(state.progress);
    });
}

function wireUpload(inputId, onLoad) {
    document.getElementById(inputId).addEventListener('change', event => {
        const file = event.target.files?.[0];
        if (!file)
            return;
        const url = URL.createObjectURL(file);
        onLoad(url);
    });
}

buildControls();
rebuildMockFrames();
setTimeout(play, 120);
