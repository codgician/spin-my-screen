// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

/**
 * Pure effect metadata & default configuration catalog.
 *
 * Kept strictly free of GNOME Shell (Clutter/Meta/St) imports so it can be
 * shared safely across extension.js, prefs.js (GTK4 process), browser preview,
 * and headless tests.
 */

export const EXTENSION_UUID = 'spin-my-screen@codgician.me';
export const SETTINGS_SCHEMA = 'org.gnome.shell.extensions.spin-my-screen';

export const DEFAULT_EFFECT_ID = 'floating-card';

export const BACKDROP_STYLES = [
    {id: 'auto', label: 'Automatic (Effect Default)'},
    {id: 'blurred-frame', label: 'Blurred Screen'},
    {id: 'blurred-wallpaper', label: 'Blurred Wallpaper'},
    {id: 'dark', label: 'Dimmed Charcoal'},
    {id: 'black', label: 'Pure Black'},
];

export const DEFAULT_CONFIG = Object.freeze({
    effect: DEFAULT_EFFECT_ID,
    durationScale: 1.0,
    backdropStyle: 'auto',
    backdropBlurRadius: 48,
    backdropBrightness: 0.42,
    settleTimeoutMs: 140,
    animateHalfTurn: true,
    cardDipScale: 0.86,
    cardCornerRadius: 28,
    shortArcDegrees: 22,
    motionBlurRadius: 5.0,
});

/**
 * Single authoritative mapping between GSettings keys and JS config properties.
 * Shared by extension.js (SettingsStore), prefs.js (EmbeddedPreviewCard), and
 * tests/schema.test.js (which enforces 1:1 parity with gschema.xml).
 */
export const SETTINGS_SCHEMA_MAP = Object.freeze([
    {prop: 'effect', key: 'effect', type: 's'},
    {prop: 'durationScale', key: 'duration-scale', type: 'd'},
    {prop: 'backdropStyle', key: 'backdrop-style', type: 's'},
    {prop: 'backdropBlurRadius', key: 'backdrop-blur-radius', type: 'i'},
    {prop: 'backdropBrightness', key: 'backdrop-brightness', type: 'd'},
    {prop: 'settleTimeoutMs', key: 'settle-timeout-ms', type: 'i'},
    {prop: 'animateHalfTurn', key: 'animate-half-turn', type: 'b'},
    {prop: 'cardDipScale', key: 'card-dip-scale', type: 'd'},
    {prop: 'cardCornerRadius', key: 'card-corner-radius', type: 'i'},
    {prop: 'shortArcDegrees', key: 'short-arc-degrees', type: 'i'},
    {prop: 'motionBlurRadius', key: 'motion-blur-radius', type: 'd'},
]);

/**
 * Read a Gio.Settings instance into a plain normalized config object.
 * Works identically in both GNOME Shell (extension.js) and GTK4 (prefs.js).
 */
export function readSettingsConfig(gioSettings) {
    const config = {...DEFAULT_CONFIG};
    for (const {prop, key, type} of SETTINGS_SCHEMA_MAP) {
        if (type === 's')
            config[prop] = gioSettings.get_string(key) || DEFAULT_CONFIG[prop];
        else if (type === 'd')
            config[prop] = gioSettings.get_double(key);
        else if (type === 'i')
            config[prop] = gioSettings.get_int(key);
        else if (type === 'b')
            config[prop] = gioSettings.get_boolean(key);
    }
    return config;
}

export const EFFECT_CATALOG = Object.freeze([
    {
        id: 'floating-card',
        name: 'Floating Card',
        summary: 'Lifts the desktop into a rounded morphing card over a blurred backdrop, matching GNOME Overview aesthetics.',
        defaultBackdrop: 'blurred-frame',
        tunables: ['cardDipScale', 'cardCornerRadius'],
    },
    {
        id: 'short-arc',
        name: 'Short-Arc Relay',
        summary: 'ChromeOS-inspired crisp ~22° directional handoff with zero stretching and minimal edge exposure.',
        defaultBackdrop: 'blurred-frame',
        tunables: ['shortArcDegrees'],
    },
    {
        id: 'android-corotate',
        name: 'Co-Rotate & Soften',
        summary: 'Android-style full-angle synchronized rotation with subtle zoom-through and velocity blur at peak spin.',
        defaultBackdrop: 'blurred-frame',
        tunables: ['motionBlurRadius'],
    },
    {
        id: 'optical-refocus',
        name: 'Optical Refocus',
        summary: 'Calm blur-pulse depth refocus with a whisper-subtle directional tilt and zero corner clipping.',
        defaultBackdrop: 'dark',
        tunables: ['motionBlurRadius'],
    },
]);

export function resolveBackdropStyle(effectMeta, config) {
    if (config.backdropStyle && config.backdropStyle !== 'auto')
        return config.backdropStyle;
    return effectMeta?.defaultBackdrop ?? 'blurred-frame';
}
