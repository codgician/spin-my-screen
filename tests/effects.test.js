// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {assert, assertApprox, assertEqual, test} from './harness.js';
import {DEFAULT_CONFIG, EFFECT_CATALOG} from '../src/effects/catalog.js';
import {getEffect, listEffects} from '../src/effects/index.js';
import {createTurnContext} from '../src/lib/geometry.js';
import {computeRenderNeeds} from '../src/lib/renderNeeds.js';

const SCENARIOS = [
    {name: '3:2 L->P CW', oldWidth: 2256, oldHeight: 1504, newWidth: 1504, newHeight: 2256, angle: 90},
    {name: '3:2 L->P CCW', oldWidth: 2256, oldHeight: 1504, newWidth: 1504, newHeight: 2256, angle: -90},
    {name: '3:2 P->L CW', oldWidth: 1504, oldHeight: 2256, newWidth: 2256, newHeight: 1504, angle: 90},
    {name: '3:2 180 flip', oldWidth: 2256, oldHeight: 1504, newWidth: 2256, newHeight: 1504, angle: 180},
    {name: '3:2 HiDPI 1.6x L->P CW', oldWidth: 1500, oldHeight: 1000, newWidth: 1000, newHeight: 1500, angle: 90, scale: 1.6},
    {name: '3:2 HiDPI 2x L->P CW', oldWidth: 1200, oldHeight: 800, newWidth: 800, newHeight: 1200, angle: 90, scale: 2},
    {name: '16:9 L->P CW', oldWidth: 1920, oldHeight: 1080, newWidth: 1080, newHeight: 1920, angle: 90},
    {name: '4K 16:9 L->P CW', oldWidth: 3840, oldHeight: 2160, newWidth: 2160, newHeight: 3840, angle: 90},
    {name: 'Preview same-aspect 90', oldWidth: 2256, oldHeight: 1504, newWidth: 2256, newHeight: 1504, angle: 90},
];

function assertFiniteLayer(layer, label) {
    for (const key of ['width', 'height', 'rotationZ', 'scaleX', 'scaleY', 'opacity']) {
        assert(Number.isFinite(layer[key]), `${label}.${key} must be finite, got ${layer[key]}`);
    }
    assert(layer.width > 0 && layer.height > 0, `${label} dimensions must be positive`);
    assert(layer.scaleX > 0 && layer.scaleY > 0, `${label} scales must be positive`);
    assert(layer.opacity >= 0 && layer.opacity <= 1, `${label}.opacity out of [0,1]: ${layer.opacity}`);
    if (layer.blurRadius !== undefined)
        assert(Number.isFinite(layer.blurRadius) && layer.blurRadius >= 0, `${label}.blurRadius invalid`);
}

test('effects: catalog and registry are in exact sync', () => {
    const effects = listEffects();
    assertEqual(effects.length, EFFECT_CATALOG.length);
    for (const meta of EFFECT_CATALOG) {
        const effect = getEffect(meta.id);
        assertEqual(effect.id, meta.id);
    }
    // Unknown ID falls back gracefully to default.
    assertEqual(getEffect('non-existent-id').id, DEFAULT_CONFIG.effect);
});

for (const effect of listEffects()) {
    test(`effect[${effect.id}]: exact boundary continuity & finite frames across scenarios`, () => {
        for (const scenario of SCENARIOS) {
            const ctx = createTurnContext(scenario);
            const durationMs = effect.getDurationMs(ctx, DEFAULT_CONFIG);
            assert(durationMs >= 100 && durationMs <= 1200, `${effect.id} duration out of sane range: ${durationMs}`);

            // Frame 0: physically aligned with old orientation, zero new bleed, zero blur/radius.
            const f0 = effect.evaluateFrame(0, ctx, DEFAULT_CONFIG);
            const netOldRot0 = f0.clip.rotationZ + f0.oldLayer.rotationZ;
            assertApprox(netOldRot0, ctx.angle, 1e-4, `${effect.id} ${scenario.name} t=0 net rotation`);
            assertApprox(f0.oldLayer.opacity, 1, 1e-4, `${effect.id} ${scenario.name} t=0 old opacity`);
            assertApprox(f0.newLayer.opacity, 0, 1e-4, `${effect.id} ${scenario.name} t=0 new opacity`);
            assertApprox(f0.clip.cornerRadius, 0, 1e-4, `${effect.id} ${scenario.name} t=0 cornerRadius`);
            assertApprox(f0.oldLayer.blurRadius, 0, 1e-4, `${effect.id} ${scenario.name} t=0 blur`);

            // Frame 1: exact new orientation, full opacity, scale 1, zero old residue, zero blur/radius.
            const f1 = effect.evaluateFrame(1, ctx, DEFAULT_CONFIG);
            const netNewRot1 = f1.clip.rotationZ + f1.newLayer.rotationZ;
            assertApprox(netNewRot1, 0, 1e-4, `${effect.id} ${scenario.name} t=1 net rotation`);
            assertApprox(f1.clip.width, ctx.newWidth, 1e-4, `${effect.id} ${scenario.name} t=1 clip width`);
            assertApprox(f1.clip.height, ctx.newHeight, 1e-4, `${effect.id} ${scenario.name} t=1 clip height`);
            assertApprox(f1.clip.scaleX, 1, 1e-4, `${effect.id} ${scenario.name} t=1 clip scaleX`);
            assertApprox(f1.clip.scaleY, 1, 1e-4, `${effect.id} ${scenario.name} t=1 clip scaleY`);
            assertApprox(f1.clip.cornerRadius, 0, 1e-4, `${effect.id} ${scenario.name} t=1 cornerRadius`);
            assertApprox(f1.newLayer.scaleX, 1, 1e-4, `${effect.id} ${scenario.name} t=1 new scaleX`);
            assertApprox(f1.newLayer.scaleY, 1, 1e-4, `${effect.id} ${scenario.name} t=1 new scaleY`);
            assertApprox(f1.newLayer.opacity, 1, 1e-4, `${effect.id} ${scenario.name} t=1 new opacity`);
            assertApprox(f1.oldLayer.opacity, 0, 1e-4, `${effect.id} ${scenario.name} t=1 old opacity`);
            assertApprox(f1.newLayer.blurRadius, 0, 1e-4, `${effect.id} ${scenario.name} t=1 blur`);

            // Dense interior sweep: every frame finite, bounded, and covered cleanly.
            for (let step = 0; step <= 40; step++) {
                const t = step / 40;
                const frame = effect.evaluateFrame(t, ctx, DEFAULT_CONFIG);
                assertFiniteLayer(frame.clip, `${effect.id} clip@${t}`);
                assertFiniteLayer(frame.oldLayer, `${effect.id} old@${t}`);
                assertFiniteLayer(frame.newLayer, `${effect.id} new@${t}`);
                assert(frame.clip.cornerRadius >= 0, `${effect.id} negative cornerRadius@${t}`);
                assert(frame.backdrop.opacity >= 0 && frame.backdrop.opacity <= 1, `${effect.id} backdrop opacity@${t}`);
            }
        }
    });
}

test('effect[floating-card]: cover scaling prevents internal gaps and distortion', () => {
    const effect = getEffect('floating-card');
    const ctx = createTurnContext({
        oldWidth: 2256,
        oldHeight: 1504,
        newWidth: 1504,
        newHeight: 2256,
        angle: 90,
    });
    for (let step = 0; step <= 20; step++) {
        const f = effect.evaluateFrame(step / 20, ctx, DEFAULT_CONFIG);
        assertApprox(f.oldLayer.scaleX, f.oldLayer.scaleY, 1e-6, 'uniform old scale');
        assertApprox(f.newLayer.scaleX, f.newLayer.scaleY, 1e-6, 'uniform new scale');
        assert(f.oldLayer.width * f.oldLayer.scaleX >= f.clip.width - 1e-4);
        assert(f.oldLayer.height * f.oldLayer.scaleY >= f.clip.height - 1e-4);
        assert(f.newLayer.width * f.newLayer.scaleX >= f.clip.width - 1e-4);
        assert(f.newLayer.height * f.newLayer.scaleY >= f.clip.height - 1e-4);
    }
});

test('effect[short-arc]: old and new sweep in identical angular direction', () => {
    const effect = getEffect('short-arc');
    for (const angle of [90, -90, 180]) {
        const ctx = createTurnContext({
            oldWidth: 2256,
            oldHeight: 1504,
            newWidth: Math.abs(angle) === 90 ? 1504 : 2256,
            newHeight: Math.abs(angle) === 90 ? 2256 : 1504,
            angle,
        });
        const f0 = effect.evaluateFrame(0, ctx, DEFAULT_CONFIG);
        const fExit = effect.evaluateFrame(0.3, ctx, DEFAULT_CONFIG);
        const fEnter = effect.evaluateFrame(0.3, ctx, DEFAULT_CONFIG);
        const f1 = effect.evaluateFrame(1, ctx, DEFAULT_CONFIG);

        const oldDelta = fExit.oldLayer.rotationZ - f0.oldLayer.rotationZ;
        const newDelta = f1.newLayer.rotationZ - fEnter.newLayer.rotationZ;
        assert(Math.sign(oldDelta) === Math.sign(newDelta), `direction mismatch for angle=${angle}`);
    }
});

test('effects: cornerRadius and blurRadius scale strictly proportionally across display sizes', () => {
    const sizes = [
        {name: 'cairo-mini', oldW: 360, oldH: 240, newW: 240, newH: 360},
        {name: 'web-preview', oldW: 720, oldH: 480, newW: 480, newH: 720},
        {name: 'odette-logical', oldW: 1410, oldH: 940, newW: 940, newH: 1410},
        {name: 'odette-physical', oldW: 2256, oldH: 1504, newW: 1504, newH: 2256},
    ];

    for (const effectId of ['floating-card', 'android-corotate', 'optical-refocus']) {
        const effect = getEffect(effectId);
        let refCornerRatio = null;
        let refBlurRatio = null;
        let refBackdropBlurRatio = null;

        for (const s of sizes) {
            const ctx = createTurnContext({
                oldWidth: s.oldW,
                oldHeight: s.oldH,
                newWidth: s.newW,
                newHeight: s.newH,
                angle: 90,
            });
            const f = effect.evaluateFrame(0.36, ctx, DEFAULT_CONFIG);
            const shortEdge = Math.min(s.newW, s.newH);
            const cornerRatio = f.clip.cornerRadius / shortEdge;
            const blurRatio = f.oldLayer.blurRadius / shortEdge;
            const backdropBlurRatio = f.backdrop.blurRadius / shortEdge;

            if (refCornerRatio === null) {
                refCornerRatio = cornerRatio;
                refBlurRatio = blurRatio;
                refBackdropBlurRatio = backdropBlurRatio;
            } else {
                assertApprox(cornerRatio, refCornerRatio, 1e-6, `${effectId} cornerRatio @ ${s.name}`);
                assertApprox(blurRatio, refBlurRatio, 1e-6, `${effectId} blurRatio @ ${s.name}`);
                assertApprox(backdropBlurRatio, refBackdropBlurRatio, 1e-6, `${effectId} backdropBlurRatio @ ${s.name}`);
            }
        }
    }
});

test('renderNeeds: default sampling catches every clip/blur use and tracks zeroed tunables', () => {
    const variants = [{}, {cardCornerRadius: 0}, {motionBlurRadius: 0}];
    for (const effect of listEffects()) {
        for (const scenario of SCENARIOS) {
            const ctx = createTurnContext({scale: 1, ...scenario});
            for (const overrides of variants) {
                const config = {...DEFAULT_CONFIG, effect: effect.id, ...overrides};
                const label = `${effect.id} ${scenario.name} ${JSON.stringify(overrides)}`;
                const sampled = computeRenderNeeds(effect, ctx, config);
                const dense = computeRenderNeeds(effect, ctx, config, 4001);
                assertEqual(sampled.roundedClip, dense.roundedClip, `${label} roundedClip`);
                assertEqual(sampled.layerBlur, dense.layerBlur, `${label} layerBlur`);
            }
        }
    }

    // Warm-up must happen exactly when a run enables the effect, never otherwise.
    const ctx = createTurnContext({oldWidth: 2256, oldHeight: 1504, newWidth: 1504, newHeight: 2256, angle: 90});
    const expected = [
        ['floating-card', {}, true, false],
        ['floating-card', {cardCornerRadius: 0}, false, false],
        ['short-arc', {}, false, false],
        ['android-corotate', {}, true, true],
        ['android-corotate', {motionBlurRadius: 0}, true, false],
        ['optical-refocus', {}, false, true],
        ['optical-refocus', {motionBlurRadius: 0}, false, false],
    ];
    for (const [id, overrides, roundedClip, layerBlur] of expected) {
        const needs = computeRenderNeeds(getEffect(id), ctx, {...DEFAULT_CONFIG, effect: id, ...overrides});
        const label = `${id} ${JSON.stringify(overrides)}`;
        assertEqual(needs.roundedClip, roundedClip, `${label} roundedClip`);
        assertEqual(needs.layerBlur, layerBlur, `${label} layerBlur`);
    }
});
