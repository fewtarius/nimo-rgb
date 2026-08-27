# SPDX-License-Identifier: GPL-3.0-or-later
# main.py - Decky plugin entry point for Nimo RGB.
#
# Wires the Python EmdoorDevice class into Decky's serverAPI callable
# surface so the TypeScript frontend can drive per-zone colors and the
# firmware mode attribute.

import asyncio
import os
import sys

# Make py_modules importable when Decky loads this file from the plugin root.
_PLUGIN_ROOT = os.path.dirname(os.path.abspath(__file__))
if _PLUGIN_ROOT not in sys.path:
    sys.path.insert(0, os.path.join(_PLUGIN_ROOT, "py_modules"))

import decky  # type: ignore  # noqa: E402

from emdoor import (  # noqa: E402
    EmdoorDevice,
    ZONE_IDS,
    _default_state_path,
    hsv_to_rgb,
    rgb_to_hsv,
)


class Plugin:
    """Exposes per-zone RGB control to the Decky frontend."""

    def __init__(self):
        self.device: EmdoorDevice | None = None
        self._lock = asyncio.Lock()

    # ---- Plugin lifecycle ------------------------------------------------

    async def _main(self):
        decky.logger.info("nimo-rgb starting up")
        self.device = EmdoorDevice.probe(state_path=_default_state_path())
        if self.device is None:
            decky.logger.warning(
                "nimo-rgb: no emdoor-wmi zones found under "
                "/sys/class/leds/emdoor:multicolor:*. The plugin will load "
                "but expose no zones until the kernel module is loaded."
            )
            return
        # Apply the saved RGB state if one exists from a previous run.
        # This restores colors + on/off + mode so the plugin doesn't start
        # blank after a Steam restart or rmmod/insmod.
        restored = self.device.load_state()
        if not restored:
            # No saved state to restore. On a fresh boot the EC firmware
            # defaults to an ambient/automatic animation mode that ignores
            # per-zone sysfs writes (the kernel module's in-memory mode
            # defaults to "always" but the EC hardware is not actually in
            # static mode until we push it via the mode attribute). Force
            # "always" (static per-zone) so the picker takes effect right
            # away instead of silently doing nothing.
            if not self.device.set_mode("always"):
                decky.logger.warning(
                    "nimo-rgb: failed to switch firmware to 'always' mode "
                    "on startup; per-zone writes may be ignored by the EC"
                )
        self.device.refresh()
        decky.logger.info(
            f"nimo-rgb bound to {sum(1 for z in self.device.zones.values() if z.exists)} "
            f"zones (mode={self.device.current_mode}"
            f"{', restored saved state' if restored else ', forced always mode on fresh boot'})"
        )

    async def _unload(self):
        decky.logger.info("nimo-rgb unloading")

    async def _uninstall(self):
        decky.logger.info("nimo-rgb uninstalled")

    # ---- Callable surface ------------------------------------------------

    async def is_available(self) -> bool:
        """Frontend uses this to decide whether to show the RGB tab."""
        if self.device is None:
            return False
        return any(z.exists for z in self.device.zones.values())

    async def get_zones(self) -> list[dict]:
        """Return the list of zone descriptors in chassis display order."""
        if self.device is None:
            return []
        out: list[dict] = []
        for zid in ZONE_IDS:
            zs = self.device.zones.get(zid)
            if zs is None or not zs.exists:
                continue
            out.append({
                "id": zid,
                "r": zs.r,
                "g": zs.g,
                "b": zs.b,
                "enabled": zs.enabled,
            })
        return out

    async def get_state(self) -> dict:
        """Refresh from sysfs and return the full state snapshot."""
        if self.device is None:
            return {
                "available": False,
                "mode": "always",
                "is_global_mode": False,
                "zones": [],
            }
        async with self._lock:
            self.device.refresh()
            return {
                "available": True,
                "mode": self.device.current_mode,
                "is_global_mode": self.device.is_global_mode(),
                "zones": [
                    {
                        "id": zid,
                        "r": self.device.zones[zid].r,
                        "g": self.device.zones[zid].g,
                        "b": self.device.zones[zid].b,
                        "enabled": self.device.zones[zid].enabled,
                    }
                    for zid in ZONE_IDS
                    if self.device.zones[zid].exists
                ],
            }

    async def set_zone_color(
        self, zone_id: str, r: int, g: int, b: int
    ) -> bool:
        if self.device is None:
            return False
        async with self._lock:
            return self.device.set_zone_color(zone_id, r, g, b)

    async def set_zone_hsv(
        self, zone_id: str, h: float, s: float, v: float
    ) -> bool:
        r, g, b = hsv_to_rgb(h, s, v)
        return await self.set_zone_color(zone_id, r, g, b)

    async def set_zone_off(self, zone_id: str) -> bool:
        if self.device is None:
            return False
        async with self._lock:
            return self.device.set_zone_off(zone_id)

    async def set_zone_on(self, zone_id: str) -> bool:
        if self.device is None:
            return False
        async with self._lock:
            return self.device.set_zone_on(zone_id)

    async def set_all_zones_color(self, r: int, g: int, b: int) -> bool:
        """Apply the same RGB to every present zone and turn them all on."""
        if self.device is None:
            return False
        colors = {zid: (r, g, b) for zid in ZONE_IDS
                  if self.device.zones.get(zid) and self.device.zones[zid].exists}
        enabled = {zid: True for zid in colors}
        async with self._lock:
            return self.device.apply_all_colors(colors, enabled)

    async def set_all_zones_hsv(
        self, h: float, s: float, v: float
    ) -> bool:
        r, g, b = hsv_to_rgb(h, s, v)
        return await self.set_all_zones_color(r, g, b)

    async def set_mode(self, mode: str) -> bool:
        if self.device is None:
            return False
        async with self._lock:
            return self.device.set_mode(mode)

    async def rgb_to_hsv(self, r: int, g: int, b: int) -> list:
        h, s, v = rgb_to_hsv(r, g, b)
        return [round(h, 2), round(s, 2), round(v, 2)]