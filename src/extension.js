// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {RotationController} from './core/controller.js';
import {MutterPlatformAdapter} from './gnome/mutterAdapter.js';
import {ClutterRenderer} from './gnome/renderer.js';
import {SettingsStore} from './gnome/settings.js';

export default class SpinMyScreenExtension extends Extension {
    enable() {
        this._renderer = new ClutterRenderer();
        this._platform = new MutterPlatformAdapter(this._renderer);
        this._settings = new SettingsStore(this.getSettings());
        this._controller = new RotationController({
            platform: this._platform,
            getConfig: () => this._settings.read(),
        });
        this._platform.attach(this._controller);
    }

    disable() {
        this._controller?.destroy();
        this._controller = null;
        this._platform?.detach();
        this._platform = null;
        this._settings?.destroy();
        this._settings = null;
        this._renderer?.destroy();
        this._renderer = null;
    }
}
