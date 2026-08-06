# AGENTS.md

**Version:** 1.0
**Date:** 2026-08-06
**Purpose:** Technical reference for nimo-rgb development (methodology in .clio/instructions.md)

---

## Project Overview

**nimo-rgb** is a [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader) plugin that drives per-zone RGB keyboard and chassis lighting on Nimo Axis N161 laptops via the out-of-tree [`emdoor-wmi`](https://github.com/fewtarius/emdoor-wmi) kernel module.

- **Stack:** TypeScript/React frontend + Python backend, bundled by Rollup
- **Target:** SteamOS 3.0+ with Decky Loader, Linux kernel 5.14+ (multicolor LED class)
- **Authority model:** runs as root inside Decky Loader
- **Architecture:** sysfs/WMI writes only - no ACPI calls, no EC IO from userspace

---

## Quick Setup

```bash
# Install JS deps
pnpm install

# Build the plugin bundle
pnpm run build          # production build -> dist/index.js
pnpm run watch          # rebuild on save

# Install the local build onto a Steam Deck
sudo rm -rf ~/homebrew/plugins/nimo-rgb
sudo mkdir -p ~/homebrew/plugins/nimo-rgb
cp -r dist main.py plugin.json package.json README.md LICENSE py_modules \
  ~/homebrew/plugins/nimo-rgb/
sudo chown -R deck:deck ~/homebrew/plugins/nimo-rgb
sudo systemctl restart plugin_loader

# Kernel module (one-time, on the device)
git clone https://github.com/fewtarius/emdoor-wmi
cd emdoor-wmi && make && sudo make install
sudo modprobe emdoor-wmi
echo emdoor-wmi | sudo tee /etc/modules-load.d/emdoor-wmi.conf

# Verify sysfs nodes landed
ls /sys/class/leds/ | grep emdoor
# Expected: emdoor:multicolor:zone1..4, emdoor:multicolor:bar-left/right,
#           emdoor:rgb:mode
```

There is currently **no test suite** - `pnpm test` exits 1 with a placeholder. Verify changes manually by installing on a Steam Deck with the kernel module loaded.

---

## Architecture

```
Steam Deck frontend (Steam UI overlay)
       |
       v
Decky Loader injects dist/index.js into React tree
       |
       v
src/index.tsx  (React: <Content />, callables -> @decky/api)
       |
       v serverAPI (JSON-RPC)
main.py Plugin class  (async methods, decky.logger)
       |
       v
py_modules/emdoor.py  (EmdoorDevice, ZoneState, hsv_to_rgb)
       |
       +-- /sys/class/leds/emdoor:multicolor:*/multi_intensity  (RGB writes)
       +-- /sys/class/leds/emdoor:multicolor:*/brightness        (on/off)
       +-- /sys/class/leds/emdoor:rgb:mode/mode                   (firmware mode)
       |
       v
emdoor-wmi kernel module  ->  EC firmware
       |
       v
LED hardware
```

**State persistence path:**
`~/.local/share/decky/plugins/nimo-rgb/state.json` is rewritten by `EmdoorDevice._persist()` after every successful write and replayed by `load_state()` on plugin startup. Survives `rmmod`/`insmod`, Steam restarts, reboots.

---

## Directory Structure

| Path | Purpose |
|------|---------|
| `main.py` | Decky plugin entry point - `Plugin` class with `serverAPI` callables |
| `plugin.json` | Decky metadata (name, author, api_version, publish tags, logo URL) |
| `package.json` | npm/pnpm manifest, Rollup scripts |
| `rollup.config.js` | `@decky/rollup` bundler preset |
| `tsconfig.json` | Strict TS config (`strict: true`, `noUnusedLocals`, ES2020, react-jsx) |
| `src/index.tsx` | React UI: Mode dropdown, per-zone picker, on/off toggle, "Apply to all" |
| `py_modules/emdoor.py` | sysfs/WMI bridge - `EmdoorDevice`, `ZoneState`, `hsv_to_rgb`, `rgb_to_hsv` |
| `dist/` | Built bundle - `index.js` (Rollup output) and `index.js.map` |
| `README.md` | User-facing docs (install, use, troubleshoot, build) |
| `LICENSE` | GPL-3.0-or-later |
| `.github/workflows/release.yml` | CI: build on main, publish tarball on `v*.*.*` tag |
| `.gitignore` | Excludes `dist/`, `node_modules`, `__pycache__`, `ai-assisted/`, `.clio/*` |

**Key Files:**

- `main.py` - Decky `Plugin` class (callables: `is_available`, `get_zones`, `get_state`, `set_zone_color`, `set_zone_hsv`, `set_zone_off`, `set_zone_on`, `set_all_zones_color`, `set_all_zones_hsv`, `set_mode`, `rgb_to_hsv`)
- `py_modules/emdoor.py` - `EmdoorDevice.probe()` scans sysfs; `_find_wmi_mode_path()` resolves the firmware mode attribute
- `src/index.tsx` - `Content` component renders the Decky panel; `ColorPicker` debounces HSV writes (150ms)
- `plugin.json` - `api_version: 1`, `flags: ["debug"]`

---

## Code Style

**TypeScript Conventions:**

- `use strict` semantics via `tsconfig.json` (`strict: true`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`)
- React functional components, hooks only (`useState`, `useEffect`, `useCallback`, `useMemo`, `useRef`)
- 2-space indentation, semicolons, double quotes
- Wrap every interactive custom control in `<Focusable>` so Steam Input lands on it
- Use `@decky/ui` (`PanelSection`, `PanelSectionRow`, `DropdownItem`, `ToggleField`, `Focusable`) and `@decky/api` (`callable`, `definePlugin`, `toaster`)
- All callable types declared explicitly: `callable<[args], return>("name")`

**Python Conventions:**

- Python 3.8+ (Decky runs on SteamOS 3.x images)
- SPDX license header on every source file: `# SPDX-License-Identifier: GPL-3.0-or-later`
- `from dataclasses import dataclass, field` for state objects
- Path constants in UPPER_SNAKE_CASE at module top (`SYSFS_LED_ROOT`, `DEFAULT_STATE_DIR`, `STATE_FILENAME`)
- `Optional[X]` and `dict[str, X]` typing
- `try/except OSError` for sysfs writes - never crash the plugin on a missing node
- Atomic writes via `tmp = path + ".tmp"; os.replace(tmp, path)` for state persistence

**File Headers:**

```python
# SPDX-License-Identifier: GPL-3.0-or-later
# <filename> - one-line purpose.
#
# 1-3 line block comment explaining how this file fits the bigger picture
# (which kernel interfaces it talks to, why those choices were made).
```

```typescript
// SPDX-License-Identifier: GPL-3.0-or-later
// <filename> - one-line purpose.
//
// Layout / behavior notes that the next reader needs to know up front.
```

---

## Module Naming Conventions

| File | Role |
|------|------|
| `main.py` | Decky entry point - must export `class Plugin` with `_main`, `_unload`, `_uninstall` async methods |
| `py_modules/emdoor.py` | All sysfs/WMI logic and HSV math; isolated so it can be unit-tested without Decky |
| `src/index.tsx` | Single-file React app (small enough; split only if it exceeds ~1500 lines) |
| `plugin.json` | Decky metadata - never edit `api_version` after release |

**Import surface:**

- Frontend imports Python callables by string name (no type sharing between TS and Python - keep `callable<[...], ...>("name")` signatures in sync manually)
- Python `main.py` adds `_PLUGIN_ROOT/py_modules` to `sys.path` at import time so `from emdoor import ...` resolves

---

## Testing

**Before Committing:**

There is no automated test runner. Verify manually with the matrix below.

```bash
# 1. Type-check the frontend (Rollup does this, but you can run it directly)
pnpm exec tsc --noEmit

# 2. Build cleanly
pnpm run build

# 3. Bundle sanity - the output should be a single IIFE-ish module
head -c 200 dist/index.js
ls -lh dist/index.js

# 4. Python syntax check (run on any box with python3)
python3 -m py_compile main.py
python3 -m py_compile py_modules/emdoor.py

# 5. Module import smoke test (no Decky needed)
python3 -c "from emdoor import hsv_to_rgb, rgb_to_hsv, FW_MODES, ZONE_IDS; print(len(FW_MODES), len(ZONE_IDS))"

# 6. On-device verification (see Quick Setup) - install, restart plugin_loader,
#    open the Decky overlay, exercise the picker + mode dropdown, reboot to
#    confirm state.json replay.
```

**Test Locations:**

- None yet. When tests are added:
  - `tests/unit/` for Python module tests (probe, set_zone_color, HSV roundtrip, state persistence)
  - `tests/frontend/` for TSX snapshot tests if/when a runner is picked

**New Feature Checklist:**

1. Update `py_modules/emdoor.py` if the change touches sysfs/WMI
2. Mirror the new callable in `main.py` (`Plugin` class async method)
3. Wire the callable in `src/index.tsx` with explicit `callable<[args], return>("name")` typing
4. Update `README.md` if user-visible behavior changes
5. Build with `pnpm run build`, install on device, exercise the change
6. Confirm state.json reflects the new behavior across a restart

---

## Commit Format

This project uses **scoped plain-English commits**, not Conventional Commits:

```
nimo-rgb: short description of what changed
```

**Examples from history:**

- `nimo-rgb: detect emdoor:rgb:mode (LED class) before WMI fallback`
- `nimo-rgb: 0.2.0 release`
- `nimo-rgb: initial implementation`

**Rules:**

- Lead with the literal string `nimo-rgb:` (no `feat(scope):` or `type:` prefix)
- Imperative mood, no period
- Subject line under ~70 chars
- Body paragraph optional; when present, explain WHY, not what (git diff shows what)

**Version bumps** live in `package.json` (`version` field) and match the git tag (`v0.2.0`). Use date-based tags are NOT used here; the project tags with the semver it ships.

**Version bumps** live in `VERSION` at the repo root and are mirrored
into `package.json` and `plugin.json` by `./update-version.sh <new-ver>`.
The git tag (`v0.X.Y`) matches the value in `VERSION` (without the
`v` prefix). Use date-based tags are NOT used here; the project tags
with the semver it ships.

**Release process:**

```bash
# Tag push triggers .github/workflows/release.yml -> builds + uploads zip
# Update VERSION (and manifests) BEFORE tagging
./update-version.sh 0.X.Y
git tag v0.X.Y
git push origin v0.X.Y
```

**Pre-Commit Checklist:**

- `python3 -m py_compile` passes on changed .py files
- `pnpm run build` succeeds with no TS errors
- `dist/*.map` is removed from the build artifact path (CI does this; mirror locally if you'll commit `dist/`)
- README updated if user-facing behavior changes
- No `TODO`/`FIXME` comments left behind (finish the work)
- No `ai-assisted/` handoff files staged

---

## Development Tools

**Local TypeScript dev:**

```bash
# Type-check only
pnpm exec tsc --noEmit

# Watch-mode build (rebuilds on file change)
pnpm run watch

# Production build
pnpm run build
```

**Python dev:**

```bash
# Syntax check
python3 -m py_compile py_modules/emdoor.py main.py

# Roundtrip the HSV math (sanity check)
python3 -c "
from emdoor import hsv_to_rgb, rgb_to_hsv
r,g,b = hsv_to_rgb(120, 100, 100)
print(f'(120,100,100) -> ({r},{g},{b})')
print(f'back: {rgb_to_hsv(r,g,b)}')
"

# Confirm FW_MODES is exhaustive vs the kernel module's EMD_KBD_MODE_*
python3 -c "from emdoor import FW_MODES, GLOBAL_MODES; print(FW_MODES); print(GLOBAL_MODES)"
```

**On-device debugging:**

```bash
# Plugin logs (Decky Loader runs plugins as root)
journalctl -u plugin_loader -e | grep -i 'nimo\|emdoor'

# Kernel probe logs
dmesg | grep -E 'emdoor|EmdAcpi'

# Confirm sysfs is writable
cat /sys/class/leds/emdoor:multicolor:zone1/multi_intensity
echo "255 0 0" | sudo tee /sys/class/leds/emdoor:multicolor:zone1/multi_intensity

# State file inspection
cat ~/.local/share/decky/plugins/nimo-rgb/state.json
```

---

## Common Patterns

**HSV/RGB conversion (mirror between TS and Python):**

Both languages ship their own copy of the algorithm because there is no shared type layer. Keep the two implementations in sync - any divergence causes the picker to drift from what the device shows.

```python
# py_modules/emdoor.py
def hsv_to_rgb(h: float, s: float, v: float) -> tuple[int, int, int]:
    s_n = max(0.0, min(100.0, s)) / 100.0
    v_n = max(0.0, min(100.0, v)) / 100.0
    c = v_n * s_n
    x = c * (1.0 - abs(((h / 60.0) % 2.0) - 1.0))
    m = v_n - c
    # ... six-sector branch
    return (r, g, b)
```

```typescript
// src/index.tsx
function hsvToRgbLocal(h: number, s: number, v: number) {
  const c = (v / 100) * (s / 100);
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v / 100 - c;
  // ... six-sector branch (identical structure)
}
```

**Wrapping a custom control for controller focus:**

Every interactive HTML element needs `<Focusable>` so Steam Input's D-pad lands on it:

```tsx
<Focusable
  style={{ borderRadius: "4px" }}
  onActivate={() => inputRef.current?.focus()}
  onClick={() => inputRef.current?.focus()}
>
  <input ref={inputRef} type="text" ... />
</Focusable>
```

**Debounced HSV commit (avoid hammering sysfs on every slider tick):**

```typescript
const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
useEffect(() => {
  if (timer.current) clearTimeout(timer.current);
  timer.current = setTimeout(async () => {
    const ok = await onCommitRef.current(hue, sat, val);
    if (!ok) toaster.toast({ title: "Nimo RGB", body: "..." });
  }, 150);
  return () => { if (timer.current) clearTimeout(timer.current); };
}, [hue, sat, val]);
```

**Initial-mount safety (don't clobber the device's current state):**

The picker initializes from `currentZone.{r,g,b}` but does NOT write on first render. Only subsequent HSV changes commit. See the `mounted` ref pattern in `ColorPicker`.

**Atomic state persistence:**

```python
tmp = self.state_path + ".tmp"
with open(tmp, "w") as f:
    json.dump(payload, f)
os.replace(tmp, self.state_path)  # atomic on POSIX
```

**Mode attribute resolution (LED class first, WMI fallback):**

`emdoor-wmi` v0.3+ exposes `mode` as an LED class device owned by `deck:deck` (writable by the plugin). Older v0.2 kernels only exposed it on the WMI device as `root:root 0644` (not writable from the plugin). `_find_wmi_mode_path()` checks the LED class path first, then the WMI bus path, then walks `/sys` for a GUID-prefixed directory.

**WMI mode attribute path:**

```
/sys/class/leds/emdoor:rgb:mode/mode                          (preferred)
/sys/bus/wmi/devices/8600ACCE-FB9B-443E-86F4-3C867398AAE5-12/mode  (legacy)
```

The GUID `8600ACCE-FB9B-443E-86F4-3C867398AAE5` is the EmdAcpi WMI block; keep it in sync with `emdoor-wmi.c` if upstream renames it.

---

## Documentation

### What Needs Documentation

| Change Type | Required Documentation |
|-------------|------------------------|
| New firmware mode | `README.md` firmware mode table + `FW_MODES` tuple + `MODES` array in TS |
| New sysfs attribute | `py_modules/emdoor.py` docstring + `README.md` Verification section |
| New callable | README + comment in `main.py` |
| New Decky panel section | README "Use" section + comment in `src/index.tsx` |
| Kernel module quirk | `emdoor.py` docstring + README "Troubleshooting" / "About the EC Fallback" |

### Writing User-Facing Docs (README.md)

**Tone:** Direct, troubleshooting-oriented. No marketing fluff.

- WRONG: "Effortlessly transform your laptop's lighting with our revolutionary new mode."
- RIGHT: "Switch back to **Static (per-zone)** when you want manual control."

**Code blocks always specify a language:**

```markdown
```bash
sudo modprobe emdoor-wmi
```

```python
from emdoor import EmdoorDevice
```
```

**Show command AND expected output** for diagnostics. Example:

```markdown
\`\`\`bash
ls /sys/class/leds/ | grep emdoor
# Expected:
#   emdoor:multicolor:zone1
#   emdoor:multicolor:zone2
\`\`\`
```

### Keeping Documentation Current

When changing code, update docs in the same commit:

1. **New firmware mode** - Add to README mode table, `FW_MODES` tuple, `MODES` array in TS, `set_mode` validation
2. **New sysfs attribute** - Update `EmdoorDevice` dataclass, README Verification section
3. **New callable** - Update main.py docstring + README if user-facing
4. **Behavior change** - Rewrite the affected README section in full (no changelog patches)

---

## Anti-Patterns (What NOT To Do)

| Anti-Pattern | Why It's Wrong | What To Do |
|--------------|----------------|------------|
| Write to sysfs on picker mount | Clobbers the device's existing color with the picker default | Use the `mounted` ref pattern; commit only on user-driven HSV change |
| Hardcode colors in component style | Breaks theme integration, fights Decky styling | Use CSS custom properties / inline `rgba(255,255,255,...)` tokens only when truly intentional |
| Call ACPI methods directly from Python | Re-implements kernel module logic, breaks DMI whitelisting, breaks EC fallback | Always go through `/sys/class/leds/...` or the WMI mode attribute |
| Wrap a custom control without `<Focusable>` | Controller users can't reach it; D-pad skips past it | Wrap every interactive custom HTML in `<Focusable>` with `onClick`/`onActivate` focus handoff |
| Stale TSX callable type signature | TypeScript lies about what Python returns; runtime mismatch is silent | When adding a Python callable, edit both `main.py` and the `callable<...>` declaration in `index.tsx` in the same commit |
| Skip state persistence on a write path | Colors don't survive a restart, user confusion | Call `self._persist()` after every successful state change in `EmdoorDevice` |
| Catch `Exception` broadly | Hides bugs, masks Decky lifecycle errors | Catch only what you expect (`OSError`, `json.JSONDecodeError`, `ValueError`); let everything else propagate to `decky.logger` |
| Hardcode the WMI GUID in two places | Drift between `main.py` and `emdoor.py` breaks mode writes | Import `WMI_DEVICE_GUID` from `emdoor.py`; never duplicate the string |
| Commit `dist/` with `.map` files | Bloats the repo, leaks source map paths | CI strips maps (`rm -f dist/*.map`); mirror locally |
| Add a TODO/FIXME comment | Incomplete work, debt that survives merges | Finish the implementation; if blocked, write an issue instead |
| Skip `force_load=1` diagnostics when adding hardware | New vendor ships, kernel module refuses to bind, user has no escape hatch | Document `modprobe emdoor-wmi force_load=1` in README Troubleshooting |

**Controller-focus example:**

- WRONG: `<input type="range" onChange={...} />` with no `<Focusable>` wrapper - D-pad skips it entirely.
- RIGHT: Wrap the input in `<Focusable onClick={() => inputRef.current?.focus()} onActivate={...}>` so both A-button and mouse/touch converge on the same focus path.

**Punctuation example (user-facing toasts):**

- WRONG: `"This is not a global mode"` (assumes a mental model)
- RIGHT: `"Firmware is animating the chassis. Switch back to 'Static (per-zone)' to see color changes."`

---

## Quick Reference

**Type-check:**

```bash
pnpm exec tsc --noEmit
```

**Build:**

```bash
pnpm run build          # one-shot
pnpm run watch          # rebuild on save
```

**Python syntax:**

```bash
python3 -m py_compile main.py py_modules/emdoor.py
```

**Install on Steam Deck:**

```bash
sudo rm -rf ~/homebrew/plugins/nimo-rgb
sudo mkdir -p ~/homebrew/plugins/nimo-rgb
cp -r dist main.py plugin.json package.json README.md LICENSE py_modules \
  ~/homebrew/plugins/nimo-rgb/
sudo chown -R deck:deck ~/homebrew/plugins/nimo-rgb
sudo systemctl restart plugin_loader
```

**On-device diagnostics:**

```bash
journalctl -u plugin_loader -e | grep -i 'nimo\|emdoor'
dmesg | grep -E 'emdoor|EmdAcpi'
ls /sys/class/leds/ | grep emdoor
cat ~/.local/share/decky/plugins/nimo-rgb/state.json
```

**Release:**

```bash
./update-version.sh 0.X.Y
git tag v0.X.Y
git push origin v0.X.Y      # triggers .github/workflows/release.yml
```

**Search:**

```bash
git grep "FW_MODES\|GLOBAL_MODES" py_modules/ src/
git grep "Focusable" src/index.tsx
```

---

*For project methodology and workflow, see .clio/instructions.md*
