// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {DEFAULT_EFFECT_ID, EFFECT_CATALOG} from './catalog.js';
import {FloatingCardEffect} from './floatingCard.js';
import {ShortArcEffect} from './shortArc.js';
import {AndroidCoRotateEffect} from './androidCoRotate.js';
import {OpticalRefocusEffect} from './opticalRefocus.js';

const EFFECTS = new Map([
    [FloatingCardEffect.id, FloatingCardEffect],
    [ShortArcEffect.id, ShortArcEffect],
    [AndroidCoRotateEffect.id, AndroidCoRotateEffect],
    [OpticalRefocusEffect.id, OpticalRefocusEffect],
]);

export function getEffect(id) {
    return EFFECTS.get(id) ?? EFFECTS.get(DEFAULT_EFFECT_ID);
}

export function getEffectMeta(id) {
    return EFFECT_CATALOG.find(item => item.id === id) ??
        EFFECT_CATALOG.find(item => item.id === DEFAULT_EFFECT_ID);
}

export function listEffects() {
    return Array.from(EFFECTS.values());
}

export {DEFAULT_EFFECT_ID, EFFECT_CATALOG};
