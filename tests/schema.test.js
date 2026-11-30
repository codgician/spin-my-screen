// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

import {assert, assertApprox, assertEqual, test} from './harness.js';
import {
    BACKDROP_STYLES,
    DEFAULT_CONFIG,
    EFFECT_CATALOG,
    SETTINGS_SCHEMA,
    SETTINGS_SCHEMA_MAP,
    readSettingsConfig,
} from '../src/effects/catalog.js';

async function readTextFile(relativePath) {
    if (typeof process !== 'undefined' && process.versions?.node) {
        const fs = await import('node:fs');
        return fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8');
    }
    const {default: Gio} = await import('gi://Gio');
    const dir = Gio.File.new_for_uri(import.meta.url).get_parent();
    const file = dir.resolve_relative_path(relativePath);
    const [, bytes] = file.load_contents(null);
    return new TextDecoder().decode(bytes);
}

function parseGSchemaKeys(xml) {
    const keys = new Map();
    const keyRe = /<key\s+name="([^"]+)"\s+type="([^"]+)"[^>]*>([\s\S]*?)<\/key>/g;
    let match;
    while ((match = keyRe.exec(xml)) !== null) {
        const [, name, type, body] = match;
        const defaultMatch = body.match(/<default>([\s\S]*?)<\/default>/);
        const rangeMatch = body.match(/<range\s+min="([^"]+)"\s+max="([^"]+)"\s*\/>/);
        assert(defaultMatch, `Missing <default> for key ${name}`);

        const rawDefault = defaultMatch[1].trim();
        let parsedDefault;
        if (type === 's')
            parsedDefault = rawDefault.replace(/^'|'$/g, '');
        else if (type === 'b')
            parsedDefault = rawDefault === 'true';
        else
            parsedDefault = Number(rawDefault);

        keys.set(name, {
            name,
            type,
            defaultValue: parsedDefault,
            description: (body.match(/<description>([\s\S]*?)<\/description>/)?.[1] ?? '').trim(),
            min: rangeMatch ? Number(rangeMatch[1]) : null,
            max: rangeMatch ? Number(rangeMatch[2]) : null,
        });
    }
    return keys;
}

test('schema: gschema.xml matches SETTINGS_SCHEMA_MAP and DEFAULT_CONFIG 1:1', async () => {
    const xml = await readTextFile(`../schemas/${SETTINGS_SCHEMA}.gschema.xml`);
    assert(xml.includes(`id="${SETTINGS_SCHEMA}"`), 'schema id mismatch');

    const xmlKeys = parseGSchemaKeys(xml);
    assertEqual(xmlKeys.size, SETTINGS_SCHEMA_MAP.length, 'key count mismatch between XML and SETTINGS_SCHEMA_MAP');

    const mappedProps = new Set();
    for (const {prop, key, type} of SETTINGS_SCHEMA_MAP) {
        mappedProps.add(prop);
        const spec = xmlKeys.get(key);
        assert(spec, `Missing key "${key}" in gschema.xml`);
        assertEqual(spec.type, type, `Type mismatch for key "${key}"`);
        assert(prop in DEFAULT_CONFIG, `Missing prop "${prop}" in DEFAULT_CONFIG`);

        if (type === 'd')
            assertApprox(DEFAULT_CONFIG[prop], spec.defaultValue, 1e-6, `Default mismatch for ${key}`);
        else
            assertEqual(DEFAULT_CONFIG[prop], spec.defaultValue, `Default mismatch for ${key}`);

        if (spec.min !== null && spec.max !== null) {
            assert(
                spec.defaultValue >= spec.min && spec.defaultValue <= spec.max,
                `Default ${spec.defaultValue} out of range [${spec.min}, ${spec.max}] for ${key}`
            );
        }
    }

    // Every DEFAULT_CONFIG property must be backed by a GSettings key.
    for (const prop of Object.keys(DEFAULT_CONFIG))
        assert(mappedProps.has(prop), `DEFAULT_CONFIG.${prop} has no entry in SETTINGS_SCHEMA_MAP`);

    // Every tunable listed in EFFECT_CATALOG must exist in DEFAULT_CONFIG.
    for (const meta of EFFECT_CATALOG) {
        for (const tunable of meta.tunables ?? [])
            assert(mappedProps.has(tunable), `EFFECT_CATALOG[${meta.id}].tunables references unknown prop "${tunable}"`);
    }

    // BACKDROP_STYLES must stay in sync with DEFAULT_CONFIG, EFFECT_CATALOG, and gschema.xml.
    const backdropIds = new Set(BACKDROP_STYLES.map(item => item.id));
    assertEqual(backdropIds.size, BACKDROP_STYLES.length, 'duplicate id in BACKDROP_STYLES');
    assert(backdropIds.has('auto'), 'BACKDROP_STYLES must include auto');
    assert(backdropIds.has(DEFAULT_CONFIG.backdropStyle), `DEFAULT_CONFIG.backdropStyle "${DEFAULT_CONFIG.backdropStyle}" missing from BACKDROP_STYLES`);
    const backdropKeyDesc = xmlKeys.get('backdrop-style')?.description ?? '';
    for (const id of backdropIds)
        assert(backdropKeyDesc.includes(id), `gschema.xml backdrop-style description missing "${id}"`);
    for (const meta of EFFECT_CATALOG) {
        assert(
            meta.defaultBackdrop !== 'auto' && backdropIds.has(meta.defaultBackdrop),
            `EFFECT_CATALOG[${meta.id}].defaultBackdrop "${meta.defaultBackdrop}" must be a concrete BACKDROP_STYLES id`
        );
    }
});

test('schema: readSettingsConfig reads all keys uniformly across runtimes', () => {
    const mockStore = {
        'effect': 'short-arc',
        'duration-scale': 1.25,
        'backdrop-style': 'dark',
        'backdrop-blur-radius': 64,
        'backdrop-brightness': 0.5,
        'settle-timeout-ms': 180,
        'animate-half-turn': false,
        'card-dip-scale': 0.82,
        'card-corner-radius': 32,
        'short-arc-degrees': 26,
        'motion-blur-radius': 7.5,
    };
    const fakeGio = {
        get_string: k => mockStore[k],
        get_double: k => mockStore[k],
        get_int: k => mockStore[k],
        get_boolean: k => mockStore[k],
    };
    const cfg = readSettingsConfig(fakeGio);
    assertEqual(cfg.effect, 'short-arc');
    assertApprox(cfg.durationScale, 1.25);
    assertEqual(cfg.backdropStyle, 'dark');
    assertEqual(cfg.backdropBlurRadius, 64);
    assertApprox(cfg.backdropBrightness, 0.5);
    assertEqual(cfg.settleTimeoutMs, 180);
    assertEqual(cfg.animateHalfTurn, false);
    assertApprox(cfg.cardDipScale, 0.82);
    assertEqual(cfg.cardCornerRadius, 32);
    assertEqual(cfg.shortArcDegrees, 26);
    assertApprox(cfg.motionBlurRadius, 7.5);
});

test('metadata: declares both user and unlock-dialog session-modes', async () => {
    const raw = await readTextFile('../metadata.json');
    const meta = JSON.parse(raw);
    assert(Array.isArray(meta['session-modes']), 'metadata.json missing session-modes array');
    assert(meta['session-modes'].includes('user'), 'session-modes must include user');
    assert(meta['session-modes'].includes('unlock-dialog'), 'session-modes must include unlock-dialog');
});
