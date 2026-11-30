// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {BACKDROP_STYLES, EFFECT_CATALOG} from './effects/catalog.js';
import {EmbeddedPreviewCard} from './prefs/previewWidget.js';

export default class SpinMyScreenPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(580, 760);

        const page = new Adw.PreferencesPage({
            title: 'Animation',
            icon_name: 'object-rotate-right-symbolic',
        });

        // 0. Embedded GNOME Settings-style animated preview card
        const previewGroup = new Adw.PreferencesGroup();
        const previewCard = new EmbeddedPreviewCard(settings);
        previewGroup.add(previewCard.widget);
        page.add(previewGroup);

        // 1. Style selector group
        const styleGroup = new Adw.PreferencesGroup({
            title: 'Rotation Style',
            description: 'Choose how the screen transitions when orientation changes.',
        });

        const effectModel = new Gtk.StringList();
        for (const item of EFFECT_CATALOG)
            effectModel.append(item.name);

        const effectRow = new Adw.ComboRow({
            title: 'Animation Preset',
            model: effectModel,
        });

        const syncEffectSelection = () => {
            const currentId = settings.get_string('effect');
            const idx = EFFECT_CATALOG.findIndex(item => item.id === currentId);
            const selected = idx >= 0 ? idx : 0;
            if (effectRow.selected !== selected)
                effectRow.selected = selected;
            effectRow.subtitle = EFFECT_CATALOG[selected].summary;
        };
        syncEffectSelection();

        effectRow.connect('notify::selected', () => {
            const chosen = EFFECT_CATALOG[effectRow.selected];
            if (!chosen)
                return;
            effectRow.subtitle = chosen.summary;
            if (settings.get_string('effect') !== chosen.id)
                settings.set_string('effect', chosen.id);
            updateTunableVisibility(chosen);
        });
        settings.connect('changed::effect', () => {
            syncEffectSelection();
            const chosen = EFFECT_CATALOG[effectRow.selected] ?? EFFECT_CATALOG[0];
            updateTunableVisibility(chosen);
        });
        styleGroup.add(effectRow);
        page.add(styleGroup);

        // 2. Effect-specific tunables (dynamically filtered by active effect)
        const effectTuneGroup = new Adw.PreferencesGroup({
            title: 'Effect Tuning',
            description: 'Fine-tune parameters specific to the selected preset.',
        });

        const cardDipRow = new Adw.SpinRow({
            title: 'Card Mid-Turn Scale',
            subtitle: 'Minimum scale as the card lifts off the glass.',
            digits: 2,
            adjustment: new Gtk.Adjustment({
                lower: 0.70,
                upper: 1.0,
                step_increment: 0.02,
                page_increment: 0.05,
            }),
        });
        settings.bind('card-dip-scale', cardDipRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        effectTuneGroup.add(cardDipRow);

        const cardRadiusRow = new Adw.SpinRow({
            title: 'Card Corner Radius',
            subtitle: 'Peak rounded corner radius in logical pixels.',
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 64,
                step_increment: 2,
                page_increment: 8,
            }),
        });
        settings.bind('card-corner-radius', cardRadiusRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        effectTuneGroup.add(cardRadiusRow);

        const shortArcRow = new Adw.SpinRow({
            title: 'Short-Arc Sweep Angle',
            subtitle: 'Angular sweep in degrees for outgoing and incoming relay layers.',
            adjustment: new Gtk.Adjustment({
                lower: 8,
                upper: 45,
                step_increment: 2,
                page_increment: 5,
            }),
        });
        settings.bind('short-arc-degrees', shortArcRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        effectTuneGroup.add(shortArcRow);

        const motionBlurRow = new Adw.SpinRow({
            title: 'Soft Blur Strength',
            subtitle: 'Peak blur radius during high-speed spin or optical refocus.',
            digits: 1,
            adjustment: new Gtk.Adjustment({
                lower: 0.0,
                upper: 16.0,
                step_increment: 0.5,
                page_increment: 2.0,
            }),
        });
        settings.bind('motion-blur-radius', motionBlurRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        effectTuneGroup.add(motionBlurRow);

        const tunableRows = {
            cardDipScale: cardDipRow,
            cardCornerRadius: cardRadiusRow,
            shortArcDegrees: shortArcRow,
            motionBlurRadius: motionBlurRow,
        };

        function updateTunableVisibility(chosen) {
            const active = new Set(chosen.tunables ?? []);
            let anyVisible = false;
            for (const [key, row] of Object.entries(tunableRows)) {
                const show = active.has(key);
                row.visible = show;
                anyVisible = anyVisible || show;
            }
            effectTuneGroup.visible = anyVisible;
        }
        updateTunableVisibility(EFFECT_CATALOG[effectRow.selected] ?? EFFECT_CATALOG[0]);
        page.add(effectTuneGroup);

        // 3. Timing & Wayland behavior group
        const timingGroup = new Adw.PreferencesGroup({
            title: 'Timing &amp; Behavior',
        });

        const speedRow = new Adw.SpinRow({
            title: 'Duration Multiplier',
            subtitle: '1.0 is default speed; lower is snappier, higher is more relaxed.',
            digits: 2,
            adjustment: new Gtk.Adjustment({
                lower: 0.4,
                upper: 2.5,
                step_increment: 0.05,
                page_increment: 0.2,
            }),
        });
        settings.bind('duration-scale', speedRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        timingGroup.add(speedRow);

        const settleRow = new Adw.SpinRow({
            title: 'Window Resize Barrier (ms)',
            subtitle: 'Hold pre-rotation frame while Wayland apps finish resizing (0 disables).',
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 400,
                step_increment: 10,
                page_increment: 50,
            }),
        });
        settings.bind('settle-timeout-ms', settleRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        timingGroup.add(settleRow);

        const halfTurnRow = new Adw.SwitchRow({
            title: 'Animate 180° Flips',
            subtitle: 'Play the transition when flipping the display upside down.',
        });
        settings.bind('animate-half-turn', halfTurnRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        timingGroup.add(halfTurnRow);
        page.add(timingGroup);

        // 4. Backdrop group
        const backdropGroup = new Adw.PreferencesGroup({
            title: 'Backdrop',
            description: 'Surface visible behind the rotating desktop.',
        });

        const backdropModel = new Gtk.StringList();
        for (const item of BACKDROP_STYLES)
            backdropModel.append(item.label);

        const backdropRow = new Adw.ComboRow({
            title: 'Backdrop Style',
            model: backdropModel,
        });
        const syncBackdrop = () => {
            const id = settings.get_string('backdrop-style');
            const idx = BACKDROP_STYLES.findIndex(item => item.id === id);
            backdropRow.selected = idx >= 0 ? idx : 0;
        };
        syncBackdrop();
        backdropRow.connect('notify::selected', () => {
            const chosen = BACKDROP_STYLES[backdropRow.selected];
            if (chosen && settings.get_string('backdrop-style') !== chosen.id)
                settings.set_string('backdrop-style', chosen.id);
        });
        settings.connect('changed::backdrop-style', syncBackdrop);
        backdropGroup.add(backdropRow);

        const blurRadiusRow = new Adw.SpinRow({
            title: 'Backdrop Blur Radius',
            subtitle: 'Static Gaussian blur radius for the blurred screen or wallpaper backdrop.',
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 120,
                step_increment: 4,
                page_increment: 16,
            }),
        });
        settings.bind('backdrop-blur-radius', blurRadiusRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        backdropGroup.add(blurRadiusRow);

        const brightnessRow = new Adw.SpinRow({
            title: 'Backdrop Brightness',
            subtitle: 'Dimming factor applied to the blurred screen or wallpaper backdrop.',
            digits: 2,
            adjustment: new Gtk.Adjustment({
                lower: 0.1,
                upper: 1.0,
                step_increment: 0.05,
                page_increment: 0.1,
            }),
        });
        settings.bind('backdrop-brightness', brightnessRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        backdropGroup.add(brightnessRow);

        page.add(backdropGroup);
        window.add(page);
    }
}
