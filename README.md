# Spin My Screen

Smooth, customizable screen rotation animations for GNOME Shell (Wayland).

## Features

- **4 Built-in Animation Presets**
  - **Floating Card**: Lifts the desktop into a rounded, aspect-morphing card over a static blurred backdrop.
  - **Short-Arc Relay**: ChromeOS rotator timing: a 20° directional handoff in 250 ms with zero stretching.
  - **Co-Rotate & Soften**: Android-style full-angle synchronized rotation with velocity soft blur.
  - **Optical Refocus**: Calm blur-pulse depth refocus with a subtle directional tilt.
- **Backdrop Styles**: Blurred screen, blurred wallpaper, dimmed charcoal, or pure black behind the rotating card; blurred backdrops are computed once per rotation and stay static during the spin.
- **High-Performance Dual-Texture Pipeline**: Captures GPU-resident `Clutter.Content` frames (`paint_to_content`) with zero CPU readback, then draws each layer in a single shader pass (rounded corners, opacity, and motion blur) with no per-frame offscreen buffer or blur: motion blur crossfades to a copy blurred once per rotation, keeping 4K at 60 fps on integrated GPUs.
- **Wayland Resize Settle Barrier**: Holds the pre-rotation snapshot briefly while visible maximized/clamped windows finish resizing, avoiding post-animation layout jumps.
- **Interruptible, Lock-Screen & Multi-Monitor Safe**: Seamless continuity if orientation flips mid-animation; supports `unlock-dialog` (lock screen) with automatic boundary cleanup, sensor auto-rotation, and manual DisplayConfig rotations isolated to the rotating output.
- **Native Embedded Preview, Web Sandbox & Headless Tests**: Pure JS animation math shared directly between GNOME Shell, an interactive GTK4/Cairo preview card in Preferences, a browser sandbox, and unit tests.

## Commands

```bash
# Run headless unit tests (gjs or node, no display server needed)
make test

# Launch interactive browser animation previewer (http://localhost:4173/preview/)
make preview

# Launch isolated nested GNOME Shell 51 devkit session and trigger real rotations
make nested
make rotate-cw   # or rotate-ccw / rotate-180
make lock        # lock isolated devkit screen (unlock-dialog); make unlock to resume

# Run headless GNOME 51 GPU smoke test
make smoke

# Build and install locally for GNOME Shell
make install

# Build EGO extension zip bundle
make pack

# Nix build and checks
nix build
nix flake check
```

## License

GNU General Public License v3.0 or later ([LICENSE](LICENSE)).
