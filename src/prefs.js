// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    BACKDROP_STYLES,
    EFFECT_CATALOG,
    SETTINGS_SCHEMA_MAP,
    isBlurredBackdrop,
    readSettingsConfig,
    resolveBackdropStyle,
} from './effects/catalog.js';
import {getEffectMeta} from './effects/index.js';
import {EmbeddedPreviewCard} from './prefs/previewWidget.js';

/** Spin row bound to a numeric key and bounded by the key's schema range. */
function spinRow(settings, key, {title, subtitle, step, digits = 0}) {
    const [, [lower, upper]] = settings.settings_schema.get_key(key).get_range().recursiveUnpack();
    const row = new Adw.SpinRow({
        title,
        subtitle,
        digits,
        adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 5}),
    });
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

/** Combo row choosing one `{id, label}` option for a string key. */
function comboRow(settings, key, options, title) {
    const row = new Adw.ComboRow({
        title,
        model: Gtk.StringList.new(options.map(option => option.label)),
    });
    const sync = () => {
        row.selected = Math.max(0, options.findIndex(option => option.id === settings.get_string(key)));
    };
    sync();
    settings.connect(`changed::${key}`, sync);
    row.connect('notify::selected', () => {
        const id = options[row.selected]?.id;
        if (id && settings.get_string(key) !== id)
            settings.set_string(key, id);
    });
    return row;
}

export default class SpinMyScreenPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(580, 820);

        // 1. Animation: the preset, its length, and the tunables it uses.
        const animationGroup = new Adw.PreferencesGroup({title: 'Animation'});
        const effectRow = comboRow(settings, 'effect',
            EFFECT_CATALOG.map(({id, name}) => ({id, label: name})), 'Preset');
        animationGroup.add(effectRow);
        animationGroup.add(spinRow(settings, 'duration-scale', {
            title: 'Duration Multiplier',
            subtitle: 'Scales the preset’s length; below 1.00 is faster.',
            step: 0.05,
            digits: 2,
        }));
        const tunableRows = new Map([
            ['cardDipScale', spinRow(settings, 'card-dip-scale', {
                title: 'Card Size at Mid-Turn',
                subtitle: 'How small the card gets while it turns; 1.00 keeps it full size.',
                step: 0.02,
                digits: 2,
            })],
            ['cardCornerRadius', spinRow(settings, 'card-corner-radius', {
                title: 'Card Corner Radius',
                subtitle: 'Peak corner rounding, in logical pixels.',
                step: 2,
            })],
            ['shortArcDegrees', spinRow(settings, 'short-arc-degrees', {
                title: 'Sweep Angle',
                subtitle: 'Degrees each screen swings; ChromeOS uses 20.',
                step: 1,
            })],
            ['motionBlurRadius', spinRow(settings, 'motion-blur-radius', {
                title: 'Blur Strength',
                subtitle: 'Peak blur of the turning screen; 0 keeps it sharp.',
                step: 0.5,
                digits: 1,
            })],
        ]);
        for (const row of tunableRows.values())
            animationGroup.add(row);

        // 2. Backdrop: blur and brightness only apply to blurred styles.
        const backdropGroup = new Adw.PreferencesGroup({
            title: 'Backdrop',
            description: 'Shown around the screen while it turns.',
        });
        const backdropRow = comboRow(settings, 'backdrop-style', BACKDROP_STYLES, 'Style');
        const blurRows = [
            spinRow(settings, 'backdrop-blur-radius', {
                title: 'Blur Radius',
                subtitle: 'In logical pixels.',
                step: 4,
            }),
            spinRow(settings, 'backdrop-brightness', {
                title: 'Brightness',
                subtitle: '1.00 keeps the backdrop at full brightness.',
                step: 0.05,
                digits: 2,
            }),
        ];
        for (const row of [backdropRow, ...blurRows])
            backdropGroup.add(row);

        // 3. Behavior: when and how soon an animation plays.
        const behaviorGroup = new Adw.PreferencesGroup({title: 'Behavior'});
        const halfTurnRow = new Adw.SwitchRow({
            title: 'Animate 180° Flips',
            subtitle: 'When off, upside-down flips switch instantly.',
        });
        settings.bind('animate-half-turn', halfTurnRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(halfTurnRow);
        behaviorGroup.add(spinRow(settings, 'settle-timeout-ms', {
            title: 'Window Resize Wait (ms)',
            subtitle: 'Longest hold on the old screen while apps redraw at the new size; 0 starts at once.',
            step: 10,
        }));

        // Show only the rows the active preset and resolved backdrop use.
        const updateVisibility = () => {
            const config = readSettingsConfig(settings);
            const meta = getEffectMeta(config.effect);
            animationGroup.description = meta.summary;
            for (const [prop, row] of tunableRows)
                row.visible = meta.tunables.includes(prop);

            const backdropStyle = resolveBackdropStyle(meta, config);
            const label = BACKDROP_STYLES.find(({id}) => id === backdropStyle).label;
            backdropRow.subtitle = config.backdropStyle === 'auto' ? `Currently ${label}` : '';
            for (const row of blurRows)
                row.visible = isBlurredBackdrop(backdropStyle);
        };
        settings.connect('changed::effect', updateVisibility);
        settings.connect('changed::backdrop-style', updateVisibility);
        updateVisibility();

        // 4. One-click reset of every setting, undoable from the toast.
        const resetGroup = new Adw.PreferencesGroup();
        const resetRow = new Adw.ButtonRow({
            title: 'Reset to Defaults',
            start_icon_name: 'edit-undo-symbolic',
        });
        resetRow.add_css_class('destructive-action');
        const keys = SETTINGS_SCHEMA_MAP.map(({key}) => key);
        const syncResetRow = () => {
            resetRow.sensitive = keys.some(key => settings.get_user_value(key) !== null);
        };
        resetRow.connect('activated', () => {
            const previous = keys.map(key => [key, settings.get_user_value(key)]);
            for (const key of keys)
                settings.reset(key);
            const toast = new Adw.Toast({
                title: 'All settings restored to defaults',
                button_label: 'Undo',
            });
            toast.connect('button-clicked', () => {
                for (const [key, value] of previous) {
                    if (value !== null)
                        settings.set_value(key, value);
                }
            });
            window.add_toast(toast);
        });
        settings.connect('changed', syncResetRow);
        syncResetRow();
        resetGroup.add(resetRow);

        // The preview stays pinned above the options, which scroll on their
        // own; the insets leave room for the cards' shadows inside the scroller.
        const options = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 24,
            margin_start: 6,
            margin_end: 6,
            margin_top: 6,
            margin_bottom: 12,
        });
        for (const group of [animationGroup, backdropGroup, behaviorGroup, resetGroup])
            options.append(group);

        const preview = new EmbeddedPreviewCard(settings);
        preview.widget.margin_start = 6;
        preview.widget.margin_end = 6;

        const layout = new Adw.PreferencesGroup();
        layout.add(preview.widget);
        layout.add(new Gtk.ScrolledWindow({
            margin_top: 12,
            child: options,
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            min_content_height: 160,
        }));

        const page = new Adw.PreferencesPage({
            title: 'Animation',
            icon_name: 'object-rotate-right-symbolic',
        });
        page.add(layout);
        window.add(page);
    }
}
