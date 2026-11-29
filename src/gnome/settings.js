// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {readSettingsConfig} from '../effects/catalog.js';

/**
 * Thin GSettings wrapper delegating to the single shared schema reader.
 */
export class SettingsStore {
    constructor(gioSettings) {
        this._settings = gioSettings;
    }

    read() {
        return readSettingsConfig(this._settings);
    }

    destroy() {
        this._settings = null;
    }
}
