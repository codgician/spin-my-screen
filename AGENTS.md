# AGENTS.md

GNOME Shell 51 (Wayland) extension providing GPU-accelerated, customizable screen rotation animations (`spin-my-screen@codgician.me`, GPL-3.0-or-later).

## Commands

```bash
nix develop -c $SHELL            # Dev shell (gjs, glib, gnumake, python3, zip)
make test                        # Headless unit tests (gjs -m tests/run.js or node tests/run.js)
make smoke                       # Headless GNOME Shell 51 GPU e2e test (rotations + lock + prefs)
make nested                      # Visible nested mutter-devkit session + Preferences window
make rotate-cw                   # Also: rotate-ccw, rotate-180, lock, unlock (against devkit)
make preview                     # Static HTTP server for browser sandbox (/preview/)
make build && make pack          # Build extension layout & EGO zip under build/
nix flake check                  # Validate Nix package + sandboxed gjs unit tests & strict schema
```

Without `nix develop` (when `make` is not on `PATH`), run `gjs -m tests/run.js`, `node tests/run.js`, and `./scripts/nested-session.sh {devkit,rotate,lock,unlock,smoke}` directly.

## Layout

- `src/lib/` — Pure JS math & choreography with **zero GI/GNOME imports**: `motion.js` (easings, clamps, bells), `geometry.js` (transform deltas, cover scale, `REFERENCE_SHORT_EDGE = 1000` / `unitScale`), `previewChoreography.js` (virtual-tablet preview timeline), `renderNeeds.js` (`computeRenderNeeds` per-rotation detection of `RoundedClipEffect` / `SoftBlurEffect` use, shared `ROUNDED_CLIP_MIN_RADIUS` / `SOFT_BLUR_MIN_RADIUS` thresholds).
- `src/effects/` — Pure JS effect descriptors & single config catalog: `catalog.js` (`EXTENSION_UUID`, `SETTINGS_SCHEMA`, `BACKDROP_STYLES`, `DEFAULT_CONFIG`, `SETTINGS_SCHEMA_MAP`, `readSettingsConfig`, `EFFECT_CATALOG`, `resolveBackdropStyle`), `index.js` (registry), and one file per effect (`floatingCard.js`, `shortArc.js`, `androidCoRotate.js`, `opticalRefocus.js`).
- `src/core/controller.js` — Pure JS platform-agnostic FSM (`IDLE -> PENDING -> SETTLING -> PLAYING -> IDLE`) with monotonic `runId` gating and seamless mid-flight interruption.
- `src/gnome/` — GNOME Shell 51 / Mutter 51 runtime layer (only files allowed to import `Clutter`, `Cogl`, `Meta`, `Mtk`, `Shell`, `St`, `Main`, `Background`): `mutterAdapter.js` (orientation hooks, `monitors-changing`, Wayland settle barrier, warm-up timeline, session-mode guards), `renderer.js` (Clutter actor scene graph, warm-up proxies), `shaders.js` (`RoundedClipEffect`, `SoftBlurEffect`), `settings.js` (GSettings adapter).
- `src/extension.js` — Thin entry point wiring `ClutterRenderer`, `MutterPlatformAdapter`, `SettingsStore`, and `RotationController`.
- `src/prefs.js`, `src/prefs/previewWidget.js` — GTK4/Adwaita preferences window (runs in a separate process from GNOME Shell) with embedded Cairo virtual-tablet preview synced to GTK4 VSync.
- `preview/` — Zero-bundler browser sandbox importing `../src/effects/*` and `../src/lib/*` directly.
- `schemas/` — GSettings XML (`org.gnome.shell.extensions.spin-my-screen.gschema.xml`), compiled strictly at build time.
- `tests/` — Headless test suite running identically in `gjs -m` and `node`.
- `scripts/nested-session.sh` — Isolated `dbus-run-session` + custom `DCONF_PROFILE` harness for `smoke` and `devkit`.
- `metadata.json`, `Makefile`, `flake.nix` — Extension manifest (`session-modes: ["user", "unlock-dialog"]`), local build/test targets, and Nix flake.

## Principles

1. **One pure core, dumb renderers.** All motion curves, timing, crossfade schedules, geometry, and FSM transitions live in `src/lib/`, `src/effects/`, and `src/core/` with zero `gi://` or `resource://` imports. `ClutterRenderer`, `EmbeddedPreviewCard`, and `preview/app.js` only project the evaluated frame descriptor (`{backdrop, clip, oldLayer, newLayer}`) onto pixels. Never duplicate animation math in a renderer or preview.
2. **Visual honesty and exact boundary continuity.**
   - At `t = 0`, the rendered pose matches the physical pre-rotation screen 1:1 (counter-rotated by `ctx.angle`, opaque, unclipped, unblurred); at `t = 1`, it matches the post-rotation screen 1:1 (`rotationZ = 0`, full viewport, opaque).
   - Never non-uniformly stretch desktop content across aspect flips; use uniform `computeCoverScale`.
   - Keep the lower layer opaque until the upper layer covers it so crossfades never dip in luminance.
   - Scale all pixel-valued visual parameters (corner radius, blur radii) by `ctx.unitScale = shortEdge / REFERENCE_SHORT_EDGE` so a 4K display, devkit window, and mini preview card share identical proportions.
   - Never fake a 90° full-screen preview by cropping an unrotated live desktop; previews belong in virtual-tablet mockups (`EmbeddedPreviewCard`, `preview/`) that genuinely reflow landscape and portrait layouts.
3. **GPU-first, zero per-frame blur or setup stall.**
   - Capture GPU-resident `Clutter.Content` with `global.stage.paint_to_content(..., Clutter.PaintFlag.NO_CURSORS)`; never read pixels back to CPU (`Shell.Screenshot`, Cairo).
   - Blurred backdrops (`blurred-frame`, `blurred-wallpaper`) blur once into an actor FBO (`Shell.BlurEffect(ACTOR)` inside a wrapper actor) and stay static during playback; reveal `_backdrop` only in `preparePlayback()` so hiding the overlay for `newFrame` capture never re-dirties the blur.
   - Start `Clutter.Timeline` only after one warm-up paint of the `t = 0` pose when the run carries one-time GPU setup: a blurred backdrop FBO (rebuilt every rotation), or a `RoundedClipEffect` / `SoftBlurEffect` that `computeRenderNeeds()` detects the run will enable and whose shader this shell process has not primed yet (programs are cached per process). Prime those on tiny proxy actors beneath the opaque `t = 0` clip (never by enabling the real instances at `t = 0`), so the visible pose stays pixel-identical; mark a shader primed only after a real warm-up paint, not the timeout fallback. Priming covers GLSL compilation only; the real instances still allocate their full-size FBOs on first enable. Runs needing none (e.g. `short-arc`, or any already-primed effect on `dark`/`black`) start immediately.
   - Auto-disable `RoundedClipEffect` / `SoftBlurEffect` at or below `ROUNDED_CLIP_MIN_RADIUS` / `SOFT_BLUR_MIN_RADIUS` so effects that do not need them pay zero FBO cost, warm-up included.
4. **Defensive lifecycle, interruptibility, and security boundaries.**
   - Every async callback (`after-paint`, window signals, `GLib.idle_add`, timeouts, timeline) is gated by monotonic `runId` and torn down idempotently on `abort()` / `disable()`. Leave zero dangling signals, GLib sources, actors, or `BackgroundManager` instances.
   - On mid-flight interruption, capture the currently visible stage (including the active overlay) *before* tearing down the previous run.
   - Isolate animations to the rotating logical monitor; skip mirrored outputs (`logical.get_monitors().length !== 1`) and flipped/mirrored transforms (`>= 4`).
   - On `Main.sessionMode::updated` mode changes (`user <-> unlock-dialog`), immediately `abort()` so desktop frames never leak onto the lock screen (or vice versa). When locked, keep the overlay `reactive: false` and skip desktop window resize waits.
5. **Single-owner schema and zero-bloat packaging.**
   - `DEFAULT_CONFIG`, `SETTINGS_SCHEMA_MAP`, `EFFECT_CATALOG` (`src/effects/catalog.js`), and `schemas/*.gschema.xml` stay in 1:1 lockstep (enforced by `tests/schema.test.js`).
   - Packaged outputs (`Makefile`, `flake.nix`, downstream NUR) install only `metadata.json`, `src/`, and compiled `schemas/` — never `preview/`, `tests/`, `scripts/`, or `AGENTS.md`.
   - No bundler, transpiler, or npm dependency chain; everything runs natively in GJS 1.90, Node, and browsers as plain ESM.

## GNOME Shell 51 & GJS Invariants

- **Shaders**: `Shell.GLSLEffect` is removed. Subclass `Clutter.ShaderEffect`, return a `Cogl.Snippet` from `vfunc_get_static_snippet()`, and upload uniforms in `vfunc_paint_target()` via `set_uniform_float()`.
- **Rounded clipping**: `St.Widget` CSS `border-radius` + `clip_to_allocation` clips only to a rectangle; use `RoundedClipEffect`.
- **Backdrop blur**: `Shell.BlurEffect` uses `mode: Shell.BlurMode.ACTOR`, `radius` in physical framebuffer pixels (not `sigma`; multiply logical radius by `ctx.scale`, matching `unlockDialog.js`), and `brightness`.
- **Window state**: `Meta.Window.get_maximized()` is removed in GNOME 50/51; use `is_maximized()` and `get_maximize_flags()`.
- **Paint re-entrancy**: Never call `global.stage.paint_to_content()` or start a timeline directly inside Clutter's `after-paint` handler; defer via `GLib.idle_add(GLib.PRIORITY_HIGH, ...)`.
- **GJS 1.90 ESM**: Import Cairo as `import Cairo from 'cairo';`. The `URL` global is not defined in GJS; resolve local files with `Gio.File.new_for_uri(import.meta.url)` when running under GJS (see `tests/schema.test.js`).
- **GTK4 / Adwaita**: `Adw.PreferencesGroup` titles and descriptions parse Pango markup — escape `&` as `&amp;`. Keep `src/prefs.js` and `src/prefs/*` strictly free of GNOME Shell (`Clutter`/`Meta`/`St`) imports.
- **Isolated testing**: Use `gnome-shell --devkit` / `--headless --virtual-monitor WxH` (not `--nested`), and always isolate `DCONF_PROFILE` (`user-db:user`) inside `dbus-run-session` so host NixOS dconf locks do not block test extensions.

## Walkthroughs

**Add an animation effect**:
1. Add the pure effect module in `src/effects/<name>.js` implementing `{id, requirements, getDurationMs, evaluateFrame}`.
2. Register metadata (`id`, `name`, `summary`, `defaultBackdrop`, `tunables`) in `EFFECT_CATALOG` in `src/effects/catalog.js` and add the class to `EFFECTS` in `src/effects/index.js`.
3. If it introduces new tunables, follow "Add a setting" below and wire visibility via `updateTunableVisibility` in `src/prefs.js` and `preview/app.js`.
4. Run `make test` (`tests/effects.test.js` automatically checks boundary continuity, finiteness, proportional scaling, and that `computeRenderNeeds` sampling catches every clip/blur use for every registered effect) and `make smoke`.

**Add a setting or tunable**:
1. Add the key (with `<default>` and `<range>` if numeric) to `schemas/org.gnome.shell.extensions.spin-my-screen.gschema.xml`.
2. Add the matching entry to `DEFAULT_CONFIG` and `SETTINGS_SCHEMA_MAP` in `src/effects/catalog.js`.
3. Add the control in `src/prefs.js` (and `preview/index.html` + `preview/app.js` if visual) and update `tests/schema.test.js`.
4. Verify with `glib-compile-schemas --strict --dry-run schemas`, `make test`, and `make smoke`.

**Add a backdrop style**:
1. Add the id/label to `BACKDROP_STYLES` in `src/effects/catalog.js` and update the `<choices>`/`<description>` in `schemas/org.gnome.shell.extensions.spin-my-screen.gschema.xml`.
2. Implement rendering in all three renderers: `src/gnome/renderer.js` (static/cached FBO), `src/prefs/previewWidget.js`, and `preview/app.js`.
3. Cover it in `scripts/nested-session.sh` (`smoke`) so headless GPU rendering verifies zero warnings/errors.

## Rules

### NEVER

- Commit or push without explicit user request.
- Import `gi://Clutter`, `gi://Meta`, `gi://Shell`, `gi://St`, or `resource:///org/gnome/shell/...` in `src/lib/`, `src/effects/`, `src/core/`, `src/prefs.js`, `src/prefs/`, or `preview/`.
- Use CPU screenshot readback (`Shell.Screenshot`) in the rotation pipeline.
- Call `paint_to_content()` synchronously inside Clutter's `after-paint` callback.
- Leave unguarded async callbacks, GLib timeout/idle sources, signal handlers, or `BackgroundManager` instances across `abort()` / `disable()`.
- Ship `preview/`, `tests/`, `scripts/`, or `AGENTS.md` inside the installed extension directory or EGO zip.

### ALWAYS

- Run `gjs -m tests/run.js` and `node tests/run.js` (or `make test`) after changing core, effects, schema, or metadata.
- Run `./scripts/nested-session.sh smoke` after changing anything under `src/gnome/`, `src/extension.js`, `src/prefs.js`, `src/prefs/`, `schemas/`, or `metadata.json`.
- Run `nix flake check` before finishing changes that touch `flake.nix`, `schemas/`, `tests/`, or `src/` (stage new files first if tracked by Nix flake evaluation).
- Keep SPDX license headers (`GPL-3.0-or-later`) on new source files.
- Show the verification command output in your reply.

## Commit Format

```
<type>: <imperative verb> <description>
```

Examples: `feat: add blurred-wallpaper backdrop`, `fix: avoid re-blurring backdrop during settle capture`, `chore: add AGENTS.md`.
