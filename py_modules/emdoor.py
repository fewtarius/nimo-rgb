# SPDX-License-Identifier: GPL-3.0-or-later
# emdoor.py - sysfs and WMI control for Nimo Axis N161 laptops.
#
# The emdoor-wmi kernel module exposes two interfaces:
#   - per-zone multicolor LED class devices under
#     /sys/class/leds/emdoor:multicolor:zoneN/ (and bar-left/bar-right)
#   - a WMI mode attribute under
#     /sys/bus/wmi/devices/8600ACCE-FB9B-443E-86F4-3C867398AAE5-12/mode
#
# We do not talk to ACPI directly here. The driver has already validated
# the AML and surfaces clean sysfs/WMI handles.

import json
import os
from dataclasses import dataclass, field
from typing import Optional


SYSFS_LED_ROOT = "/sys/class/leds"
DEFAULT_STATE_DIR = "/home/deck/.local/share/decky/plugins/nimo-rgb"
STATE_FILENAME = "state.json"

# Display order matches the physical layout of the chassis.
# Zone names are user-facing labels (English). i18n happens in the frontend.
ZONE_IDS = ["zone1", "zone2", "zone3", "zone4", "bar-left", "bar-right"]

# Firmware mode identifiers match what the emdoor-wmi driver accepts in
# the WMI mode attribute. See emdoor-wmi.c EMD_KBD_MODE_*.
FW_MODES = (
    "always",
    "twinkle",
    "wave",
    "breath",
    "colorcycle",
    "reactive",
    "ripple",
    "spiralrainbow",
    "rainbowripple",
    "off",
    "reset",
)

# Modes that animate the chassis globally (no per-zone control).
# 'always' is the static mode and supports per-zone writes via sysfs.
GLOBAL_MODES = frozenset(FW_MODES) - {"always", "off"}


@dataclass
class ZoneState:
    """Current state of a single RGB zone."""

    zone_id: str
    path: str                       # /sys/class/leds/.../multi_intensity
    brightness_path: str
    r: int = 0
    g: int = 0
    b: int = 0
    enabled: bool = True
    exists: bool = False            # False if sysfs node not present


def _default_state_path() -> str:
    return os.path.join(DEFAULT_STATE_DIR, STATE_FILENAME)


# Mode attribute file lives inside the WMI device directory. The exact
# parent path varies by kernel build - sometimes /sys/bus/wmi/devices/
# (canonical), sometimes /sys/devices/platform/PNP0C14:00/wmi_bus/wmi_bus-
# PNP0C14:00/ (device tree path used by SteamOS kernels). Both should
# resolve to the same inode via symlinks, but on some builds one side
# isn't populated. Probe both, plus a GUID search as a last resort.
WMI_DEVICE_GUID = "8600ACCE-FB9B-443E-86F4-3C867398AAE5"


def _find_wmi_mode_path() -> Optional[str]:
    """Locate the writable 'mode' attribute for the keyboard.

    On emdoor-wmi v0.3+ the mode attribute lives on a dedicated LED
    class device `emdoor:rgb:mode` at
    /sys/class/leds/emdoor:rgb:mode/mode. SteamOS's
    70-steam-jupiter-leds.rules auto-chowns that file to deck:deck,
    so Decky Loader (running as deck) can write it without root.

    Older kernel modules (v0.2 and earlier) exposed mode as a WMI
    attribute on the device itself, owned by root:root 0644. That
    path is unwritable by deck, so it would surface as 'Permission
    denied' from the plugin. We log a hint about upgrading when we
    see it.

    Returns the path of the first existing 'mode' file, preferring
    LED class.
    """
    led_class_path = "/sys/class/leds/emdoor:rgb:mode/mode"
    if os.path.isfile(led_class_path):
        return led_class_path

    # Legacy: mode on the WMI device. Try both common locations.
    wmi_candidates = [
        "/sys/bus/wmi/devices/8600ACCE-FB9B-443E-86F4-3C867398AAE5-12/mode",
    ]
    for candidate in wmi_candidates:
        if os.path.isfile(candidate):
            return candidate

    # Fallback: walk /sys for any directory whose name starts with the
    # GUID and that has a 'mode' file. Slow but guaranteed to find
    # the file if the kernel exported it.
    for root, dirs, files in os.walk("/sys"):
        if "mode" not in files:
            continue
        base = os.path.basename(root)
        if base.startswith("8600ACCE-FB9B-443E-86F4-3C867398AAE5"):
            return os.path.join(root, "mode")
        # Don't recurse into irrelevant trees.
        dirs[:] = [
            d for d in dirs
            if d.startswith("wmi_bus") or "PNP0C14" in d or d == "devices"
        ]
    return None


@dataclass
class EmdoorDevice:
    """In-memory view of the Emdoor LED device.

    Built by scanning sysfs at construction. All writes go through
    sysfs (multi_intensity, brightness) or the WMI mode attribute.
    """

    zones: dict[str, ZoneState] = field(default_factory=dict)
    wmi_mode_path: Optional[str] = None
    current_mode: str = "always"
    state_path: Optional[str] = None

    @classmethod
    def probe(
        cls, state_path: Optional[str] = None
    ) -> Optional["EmdoorDevice"]:
        """Return a populated EmdoorDevice or None if no zones are present."""
        zones: dict[str, ZoneState] = {}
        for zid in ZONE_IDS:
            base = os.path.join(SYSFS_LED_ROOT, f"emdoor:multicolor:{zid}")
            mi = os.path.join(base, "multi_intensity")
            br = os.path.join(base, "brightness")
            zs = ZoneState(
                zone_id=zid,
                path=mi,
                brightness_path=br,
                exists=os.path.exists(mi),
            )
            zones[zid] = zs

        if not any(z.exists for z in zones.values()):
            return None

        dev = cls(zones=zones, state_path=state_path)
        wmi_mode = _find_wmi_mode_path()
        if wmi_mode is not None:
            dev.wmi_mode_path = wmi_mode
        return dev

    def _read(self, path: str) -> Optional[str]:
        try:
            with open(path, "r") as f:
                return f.read().strip()
        except OSError:
            return None

    def _write(self, path: str, value: str) -> bool:
        try:
            with open(path, "w") as f:
                f.write(value)
            return True
        except OSError:
            return False

    def _persist(self) -> None:
        """Best-effort write of the current state to disk for restore on load.

        Called after every successful state change so the plugin remembers
        the user's colors across reloads (rmmod/insmod, Steam restarts).
        """
        if self.state_path is None:
            return
        try:
            os.makedirs(os.path.dirname(self.state_path), exist_ok=True)
            payload = {
                "version": 1,
                "mode": self.current_mode,
                "zones": [
                    {
                        "id": zid,
                        "r": zs.r,
                        "g": zs.g,
                        "b": zs.b,
                        "enabled": zs.enabled,
                    }
                    for zid, zs in self.zones.items()
                    if zs.exists
                ],
            }
            tmp = self.state_path + ".tmp"
            with open(tmp, "w") as f:
                json.dump(payload, f)
            os.replace(tmp, self.state_path)
        except OSError:
            # Persistence is best-effort. Don't crash the plugin if disk is full.
            pass

    def load_state(self) -> bool:
        """Read the saved state file and apply it to the device.

        Returns True if a state file was found and applied. Per-zone writes
        that fail (zone disappeared since last save) are skipped silently.
        """
        if self.state_path is None or not os.path.exists(self.state_path):
            return False
        try:
            with open(self.state_path, "r") as f:
                payload = json.load(f)
        except (OSError, json.JSONDecodeError):
            return False
        if payload.get("version") != 1:
            return False

        saved_zones = {
            z["id"]: z for z in payload.get("zones", [])
            if isinstance(z, dict) and "id" in z
        }
        for zid, zs in self.zones.items():
            if not zs.exists:
                continue
            saved = saved_zones.get(zid)
            if saved is None:
                continue
            try:
                r = int(saved.get("r", 0))
                g = int(saved.get("g", 0))
                b = int(saved.get("b", 0))
                enabled = bool(saved.get("enabled", True))
            except (TypeError, ValueError):
                continue
            # Write the color and brightness directly. We don't go through
            # set_zone_color() so the in-memory state matches exactly what's
            # on the device after restore.
            r, g, b = self._clamp(r), self._clamp(g), self._clamp(b)
            self._write(zs.path, f"{r} {g} {b}")
            self._write(zs.brightness_path, "1" if enabled else "0")
            zs.r, zs.g, zs.b = r, g, b
            zs.enabled = enabled

        saved_mode = payload.get("mode")
        if saved_mode in FW_MODES and self.wmi_mode_path is not None:
            self._write(self.wmi_mode_path, saved_mode)
            self.current_mode = saved_mode
        return True

    def refresh(self) -> None:
        """Read current per-zone RGB from sysfs into in-memory state."""
        for zid, zs in self.zones.items():
            if not zs.exists:
                continue
            raw = self._read(zs.path)
            if raw is None:
                zs.enabled = False
                continue
            parts = raw.split()
            if len(parts) >= 3:
                try:
                    zs.r, zs.g, zs.b = (
                        int(parts[0]),
                        int(parts[1]),
                        int(parts[2]),
                    )
                except ValueError:
                    pass
            # If brightness is 0, treat the zone as off (the user explicitly
            # turned it off; do not auto-light it on next refresh).
            br_raw = self._read(zs.brightness_path)
            if br_raw is not None:
                try:
                    zs.enabled = int(br_raw) > 0
                except ValueError:
                    pass

        if self.wmi_mode_path is not None:
            mode = self._read(self.wmi_mode_path)
            if mode in FW_MODES:
                self.current_mode = mode

    def set_zone_color(self, zone_id: str, r: int, g: int, b: int) -> bool:
        """Write RGB to a single zone and turn its brightness on."""
        zs = self.zones.get(zone_id)
        if zs is None or not zs.exists:
            return False
        r, g, b = self._clamp(r), self._clamp(g), self._clamp(b)
        ok = self._write(zs.path, f"{r} {g} {b}")
        if ok:
            zs.r, zs.g, zs.b = r, g, b
            # Force the zone out of 'off' state so the new color is visible.
            self._write(zs.brightness_path, "1")
            zs.enabled = True
            self._persist()
        return ok

    def set_zone_off(self, zone_id: str) -> bool:
        """Black out a single zone by zeroing its brightness."""
        zs = self.zones.get(zone_id)
        if zs is None or not zs.exists:
            return False
        ok = self._write(zs.brightness_path, "0")
        if ok:
            zs.enabled = False
            self._persist()
        return ok

    def set_zone_on(self, zone_id: str) -> bool:
        """Restore a single zone's brightness without changing its color."""
        zs = self.zones.get(zone_id)
        if zs is None or not zs.exists:
            return False
        ok = self._write(zs.brightness_path, "1")
        if ok:
            zs.enabled = True
            self._persist()
        return ok

    def apply_all_colors(
        self, colors: dict[str, tuple[int, int, int]], enabled: dict[str, bool]
    ) -> bool:
        """Apply colors and on/off state to every zone in one pass.

        Used when the user picks 'All Zones' and adjusts the global slider.
        """
        all_ok = True
        any_changed = False
        for zid, zs in self.zones.items():
            if not zs.exists:
                continue
            color = colors.get(zid, (zs.r, zs.g, zs.b))
            on = enabled.get(zid, zs.enabled)
            r, g, b = (self._clamp(c) for c in color)
            if not self._write(zs.path, f"{r} {g} {b}"):
                all_ok = False
                continue
            zs.r, zs.g, zs.b = r, g, b
            br_val = "1" if on else "0"
            if not self._write(zs.brightness_path, br_val):
                all_ok = False
                continue
            zs.enabled = on
            any_changed = True
        if any_changed:
            self._persist()
        return all_ok

    def set_mode(self, mode: str) -> bool:
        """Write the firmware mode via WMI. Validates against FW_MODES."""
        if mode not in FW_MODES:
            return False
        if self.wmi_mode_path is None:
            return False
        if self._write(self.wmi_mode_path, mode):
            self.current_mode = mode
            self._persist()
            return True
        return False

    def is_global_mode(self) -> bool:
        """True if the current firmware mode animates the chassis globally."""
        return self.current_mode in GLOBAL_MODES

    @staticmethod
    def _clamp(v: int) -> int:
        return max(0, min(255, int(v)))


def hsv_to_rgb(h: float, s: float, v: float) -> tuple[int, int, int]:
    """Standard HSV->RGB conversion. h in [0,360), s/v in [0,100]."""
    s_n = max(0.0, min(100.0, s)) / 100.0
    v_n = max(0.0, min(100.0, v)) / 100.0
    c = v_n * s_n
    x = c * (1.0 - abs(((h / 60.0) % 2.0) - 1.0))
    m = v_n - c
    if h < 60:
        rp, gp, bp = c, x, 0.0
    elif h < 120:
        rp, gp, bp = x, c, 0.0
    elif h < 180:
        rp, gp, bp = 0.0, c, x
    elif h < 240:
        rp, gp, bp = 0.0, x, c
    elif h < 300:
        rp, gp, bp = x, 0.0, c
    else:
        rp, gp, bp = c, 0.0, x
    return (
        int(round((rp + m) * 255)),
        int(round((gp + m) * 255)),
        int(round((bp + m) * 255)),
    )


def rgb_to_hsv(r: int, g: int, b: int) -> tuple[float, float, float]:
    """Standard RGB->HSV conversion. Returns (h in [0,360), s/v in [0,100])."""
    rf, gf, bf = r / 255.0, g / 255.0, b / 255.0
    mx = max(rf, gf, bf)
    mn = min(rf, gf, bf)
    d = mx - mn
    if d == 0:
        h = 0.0
    elif mx == rf:
        h = ((gf - bf) / d) % 6.0
    elif mx == gf:
        h = (bf - rf) / d + 2.0
    else:
        h = (rf - gf) / d + 4.0
    h *= 60.0
    if h < 0:
        h += 360.0
    s = 0.0 if mx == 0 else d / mx
    v = mx
    return (h, s * 100.0, v * 100.0)
