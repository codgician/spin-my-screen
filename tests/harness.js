// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 codgician

/**
 * Tiny runtime-agnostic test harness that runs identically under `gjs -m`
 * (SpiderMonkey, zero Node deps) and `node` (V8, zero GI deps).
 */

const suite = [];

export function test(name, fn) {
    suite.push({name, fn});
}

export function assert(cond, message = 'Assertion failed') {
    if (!cond)
        throw new Error(message);
}

export function assertEqual(actual, expected, message = '') {
    if (actual !== expected) {
        const prefix = message ? `${message}: ` : '';
        throw new Error(`${prefix}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

export function assertApprox(actual, expected, eps = 1e-4, message = '') {
    if (!Number.isFinite(actual) || Math.abs(actual - expected) > eps) {
        const prefix = message ? `${message}: ` : '';
        throw new Error(`${prefix}expected ~${expected} (±${eps}), got ${actual}`);
    }
}

export async function runSuite() {
    let passed = 0;
    const failures = [];

    for (const {name, fn} of suite) {
        try {
            await fn();
            passed++;
            console.log(`  PASS  ${name}`);
        } catch (error) {
            failures.push({name, error});
            console.error(`  FAIL  ${name}\n        ${error.message}`);
        }
    }

    console.log(`\nSummary: ${passed}/${suite.length} passed`);
    if (failures.length > 0)
        throw new Error(`${failures.length} test(s) failed`);
}
