// SPDX-License-Identifier: GPL-3.0-or-later
// index.tsx - Decky frontend for Nimo RGB.
//
// Layout:
//   Mode dropdown (firmware mode)
//   Scope: All zones | Per zone (radio)
//   - All zones: one color picker, applies to every zone in one shot
//   - Per zone: zone dropdown + one color picker + on/off toggle
//
// Custom HTML controls are wrapped in <Focusable> so Steam Input can
// navigate them with the controller.

import {
  Focusable,
  PanelSection,
  PanelSectionRow,
  ToggleField,
} from "@decky/ui";
import { callable, definePlugin, toaster } from "@decky/api";
import {
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FaLightbulb } from "react-icons/fa";

// ---- Backend callables ----------------------------------------------------

const isAvailable = callable<[], boolean>("is_available");
const getState = callable<
  [],
  {
    available: boolean;
    mode: string;
    is_global_mode: boolean;
    zones: Array<{
      id: string;
      r: number;
      g: number;
      b: number;
      enabled: boolean;
    }>;
  }
>("get_state");

const setMode = callable<[mode: string], boolean>("set_mode");
const setZoneHSV = callable<
  [zoneId: string, h: number, s: number, v: number],
  boolean
>("set_zone_hsv");
const setAllZonesHSV = callable<
  [h: number, s: number, v: number],
  boolean
>("set_all_zones_hsv");
const setZoneOff = callable<[zoneId: string], boolean>("set_zone_off");
const setZoneOn = callable<[zoneId: string], boolean>("set_zone_on");

// ---- Domain types ---------------------------------------------------------

interface ZoneState {
  id: string;
  r: number;
  g: number;
  b: number;
  enabled: boolean;
}

const ZONE_LABELS: Record<string, string> = {
  zone1: "Keyboard left quadrant",
  zone2: "Keyboard left center quadrant",
  zone3: "Keyboard right center quadrant",
  zone4: "Keyboard right quadrant",
  "bar-left": "Left side bar",
  "bar-right": "Right side bar",
};

const MODES = [
  { id: "always", label: "Static" },
  { id: "twinkle", label: "Twinkle" },
  { id: "wave", label: "Wave" },
  { id: "breath", label: "Breath" },
  { id: "colorcycle", label: "Color cycle" },
  { id: "reactive", label: "Reactive" },
  { id: "ripple", label: "Ripple" },
  { id: "spiralrainbow", label: "Spiral rainbow" },
  { id: "rainbowripple", label: "Rainbow ripple" },
  { id: "off", label: "Off" },
  { id: "reset", label: "Reset" },
] as const;

type ModeId = (typeof MODES)[number]["id"];

// ---- Color math -----------------------------------------------------------

function rgbToHsvLocal(r: number, g: number, b: number) {
  const rf = r / 255, gf = g / 255, bf = b / 255;
  const mx = Math.max(rf, gf, bf);
  const mn = Math.min(rf, gf, bf);
  const d = mx - mn;
  let h = 0;
  if (d !== 0) {
    if (mx === rf) h = ((gf - bf) / d) % 6;
    else if (mx === gf) h = (bf - rf) / d + 2;
    else h = (rf - gf) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = mx === 0 ? 0 : (d / mx) * 100;
  const v = mx * 100;
  return { h: Math.round(h), s: Math.round(s), v: Math.round(v) };
}

function hsvToRgbLocal(h: number, s: number, v: number) {
  const c = (v / 100) * (s / 100);
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v / 100 - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; b = 0; }
  else if (h < 120) { r = x; g = c; b = 0; }
  else if (h < 180) { r = 0; g = c; b = x; }
  else if (h < 240) { r = 0; g = x; b = c; }
  else if (h < 300) { r = x; g = 0; b = c; }
  else { r = c; g = 0; b = x; }
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}

function rgbHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
    .toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

// ---- Custom HTML controls (wrapped in Focusable for controller support) ---

interface HueBarProps {
  value: number;
  onChange: (v: number) => void;
}

function HueBar({ value, onChange }: HueBarProps) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const update = useCallback((clientX: number) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    onChange(Math.round((x / rect.width) * 359));
  }, [onChange]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    update(e.clientX);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    update(e.clientX);
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragging.current = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const handleLeft = `${(value / 359) * 100}%`;

  return (
    <div
      ref={ref}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      style={{
        position: "relative",
        height: "28px",
        borderRadius: "4px",
        background:
          "linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)",
        cursor: "pointer",
        touchAction: "none",
        userSelect: "none",
      }}
    >
      <div
        style={{
          position: "absolute",
          left: handleLeft,
          top: "-4px",
          bottom: "-4px",
          width: "3px",
          marginLeft: "-1.5px",
          background: "#ffffff",
          border: "1px solid #000000",
          borderRadius: "2px",
          pointerEvents: "none",
        }}
      />
    </div>
  );
}

// Slider controlled via <input type="range">. Wrap the visible track in
// a <Focusable> so the controller can land on it (left/right adjusts).
interface SliderProps {
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  label: string;
  suffix?: string;
  gradient?: string;
  showSwatch?: { r: number; g: number; b: number };
}

function Slider({
  value, min, max, onChange, label, suffix, gradient, showSwatch,
}: SliderProps) {
  const pct = ((value - min) / (max - min)) * 100;
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div style={{ margin: "8px 0" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: "12px",
          marginBottom: "4px",
          opacity: 0.9,
        }}
      >
        <span style={{ display: "flex", alignItems: "center" }}>
          {label}
          {showSwatch && (
            <span
              style={{
                display: "inline-block",
                width: "14px",
                height: "14px",
                borderRadius: "3px",
                background: rgbHex(
                  showSwatch.r,
                  showSwatch.g,
                  showSwatch.b,
                ),
                border: "1px solid rgba(255,255,255,0.18)",
                marginLeft: "8px",
                verticalAlign: "middle",
              }}
            />
          )}
        </span>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {value}{suffix ?? ""}
        </span>
      </div>
      <Focusable
        style={{
          position: "relative",
          height: "20px",
          borderRadius: "4px",
          background: gradient ?? "#1f1f1f",
          border: "1px solid rgba(255,255,255,0.10)",
        }}
        onActivate={() => {
          // Controller 'A' button: nudge by 1 toward max
          inputRef.current?.focus();
        }}
        onClick={() => {
          inputRef.current?.focus();
        }}
      >
        <input
          ref={inputRef}
          type="range"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(parseInt(e.target.value, 10))}
          style={{
            position: "absolute",
            inset: "0",
            width: "100%",
            height: "100%",
            opacity: 0,
            cursor: "pointer",
            margin: 0,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: `${pct}%`,
            top: "-3px",
            bottom: "-3px",
            width: "3px",
            marginLeft: "-1.5px",
            background: "#ffffff",
            border: "1px solid #000000",
            borderRadius: "2px",
            pointerEvents: "none",
          }}
        />
      </Focusable>
    </div>
  );
}

// ---- Color picker ---------------------------------------------------------
//
// IMPORTANT: we never write to the device on initial mount. The user must
// actively move a slider before anything is pushed to sysfs. Otherwise
// the picker would clobber existing colors with the picker defaults.

interface ColorPickerProps {
  initial: { r: number; g: number; b: number };
  zoneLabel?: string;
  onCommit: (h: number, s: number, v: number) => Promise<boolean>;
  onHSVChange?: (h: number, s: number, v: number) => void;
}

function ColorPicker({
  initial, zoneLabel, onCommit, onHSVChange,
}: ColorPickerProps) {
  const init = useMemo(
    () => rgbToHsvLocal(initial.r, initial.g, initial.b),
    [initial.r, initial.g, initial.b],
  );

  const [hue, setHue] = useState<number>(init.h);
  const [sat, setSat] = useState<number>(init.s);
  const [val, setVal] = useState<number>(init.v);
  const [hexInput, setHexInput] = useState<string>(
    rgbHex(initial.r, initial.g, initial.b).toUpperCase().slice(1),
  );
  const hexInputRef = useRef<HTMLInputElement>(null);

  // Keep the hex input in sync when the user drags the sliders.
  // Only overwrite if the input isn't currently focused (so we don't
  // stomp on whatever the user is typing).
  const hexInputFocused = useRef(false);
  useEffect(() => {
    if (!hexInputFocused.current) {
      const hex = rgbHex(
        ...(() => {
          const c = hsvToRgbLocal(hue, sat, val);
          return [c.r, c.g, c.b] as [number, number, number];
        })(),
      ).toUpperCase().slice(1);
      setHexInput(hex);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hue, sat, val]);

  const commitHex = useCallback(() => {
    const clean = hexInput.replace(/^#/, "").trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
      // Invalid: revert to current picker color
      const c = hsvToRgbLocal(hue, sat, val);
      setHexInput(rgbHex(c.r, c.g, c.b).toUpperCase().slice(1));
      return;
    }
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const hsv = rgbToHsvLocal(r, g, b);
    setHue(hsv.h);
    setSat(hsv.s);
    setVal(hsv.v);
  }, [hexInput, hue, sat, val]);

  const mounted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCommitRef = useRef(onCommit);
  const onHSVChangeRef = useRef(onHSVChange);
  const zoneLabelRef = useRef(zoneLabel);
  onCommitRef.current = onCommit;
  onHSVChangeRef.current = onHSVChange;
  zoneLabelRef.current = zoneLabel;

  useEffect(() => {
    // Notify the parent so it can read the current HSV at any time
    // (used by the "Apply to all" button). Skip on first render so we
    // don't notify with the initial values before the user interacts.
    if (mounted.current) onHSVChangeRef.current?.(hue, sat, val);
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const ok = await onCommitRef.current(hue, sat, val);
      if (!ok) {
        toaster.toast({
          title: "Nimo RGB",
          body: `Failed to write color to ${zoneLabelRef.current ?? "device"}`,
        });
      }
    }, 150);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [hue, sat, val]);

  const rgb = useMemo(() => hsvToRgbLocal(hue, sat, val), [hue, sat, val]);
  const satGradient =
    `linear-gradient(to right, ${rgbHex(hsvToRgbLocal(hue, 0, val).r,
       hsvToRgbLocal(hue, 0, val).g,
       hsvToRgbLocal(hue, 0, val).b)}, ` +
    `${rgbHex(hsvToRgbLocal(hue, 100, val).r,
       hsvToRgbLocal(hue, 100, val).g,
       hsvToRgbLocal(hue, 100, val).b)})`;

  return (
    <div style={{ padding: "4px 0" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "10px",
          padding: "8px 10px",
          background: "rgba(255,255,255,0.04)",
          borderRadius: "6px",
        }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <span
            style={{
              display: "inline-block",
              width: "24px",
              height: "24px",
              borderRadius: "4px",
              background: rgbHex(rgb.r, rgb.g, rgb.b),
              border: "1px solid rgba(255,255,255,0.18)",
            }}
          />
          <span style={{ fontSize: "13px", opacity: 0.7 }}>
            Current
          </span>
        </span>
        <span
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
          }}
        >
          <span
            style={{
              fontFamily: "monospace",
              fontSize: "12px",
              opacity: 0.6,
            }}
          >
            #
          </span>
          <Focusable
            style={{ borderRadius: "4px" }}
            onActivate={() => hexInputRef.current?.focus()}
            onClick={() => hexInputRef.current?.focus()}
          >
            <input
              type="text"
              ref={hexInputRef}
              value={hexInput}
              onChange={(e) => setHexInput(e.target.value)}
              onFocus={() => { hexInputFocused.current = true; }}
              onBlur={() => {
                hexInputFocused.current = false;
                commitHex();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                else if (e.key === "Escape") {
                  const c = hsvToRgbLocal(hue, sat, val);
                  setHexInput(rgbHex(c.r, c.g, c.b).toUpperCase().slice(1));
                  (e.target as HTMLInputElement).blur();
                }
              }}
              maxLength={6}
              spellCheck={false}
              style={{
                width: "80px",
                padding: "4px 6px",
                background: "rgba(255,255,255,0.06)",
                color: "#ffffff",
                border: "1px solid rgba(255,255,255,0.20)",
                borderRadius: "4px",
                fontFamily: "monospace",
                fontSize: "13px",
                fontVariantNumeric: "tabular-nums",
                textTransform: "uppercase",
              }}
            />
          </Focusable>
        </span>
      </div>

      <div style={{ fontSize: "12px", opacity: 0.9, marginBottom: "4px" }}>
        Hue
      </div>
      <Focusable
        onClick={() => {}}
        style={{ borderRadius: "4px" }}
      >
        <HueBar value={hue} onChange={setHue} />
      </Focusable>

      <Slider
        value={sat}
        min={0}
        max={100}
        onChange={setSat}
        label="Saturation"
        suffix="%"
        gradient={satGradient}
      />

      <Slider
        value={val}
        min={0}
        max={100}
        onChange={setVal}
        label="Brightness"
        suffix="%"
        gradient={`linear-gradient(to right, #000000, ${rgbHex(
          hsvToRgbLocal(hue, sat, 100).r,
          hsvToRgbLocal(hue, sat, 100).g,
          hsvToRgbLocal(hue, sat, 100).b,
        )})`}
      />
    </div>
  );
}


function Content() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [mode, setModeState] = useState<ModeId>("always");
  const [zones, setZones] = useState<ZoneState[]>([]);
  const [selectedZone, setSelectedZone] = useState<string>("");
  const pickerHSV = useRef<{ h: number; s: number; v: number }>({
    h: 0, s: 0, v: 0,
  });
  const zoneSelectRef = useRef<HTMLSelectElement>(null);
  const modeSelectRef = useRef<HTMLSelectElement>(null);

  const refresh = useCallback(async () => {
    const ok = await isAvailable();
    setAvailable(ok);
    if (!ok) return;
    const state = await getState();
    setModeState(state.mode as ModeId);
    setZones(state.zones);
    setSelectedZone((prev) => prev || state.zones[0]?.id || "");
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const isStatic = mode === "always";
  const currentZone = zones.find((z) => z.id === selectedZone);

  if (available === null) {
    return (
      <PanelSection title="Nimo RGB">
        <PanelSectionRow>Loading...</PanelSectionRow>
      </PanelSection>
    );
  }

  if (!available) {
    return (
      <PanelSection title="Nimo RGB">
        <PanelSectionRow>
          No emdoor-wmi zones found. Load the emdoor-wmi kernel module first
          (see the plugin README).
        </PanelSectionRow>
      </PanelSection>
    );
  }

  const writeWarning = !isStatic
    ? "Firmware is animating the chassis. Switch back to 'Static' to see color changes."
    : null;

  const zoneLabel = currentZone
    ? (ZONE_LABELS[currentZone.id] ?? currentZone.id)
    : "Per-zone";

  return (
    <>
      <PanelSection title="Mode">
        <PanelSectionRow>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
            }}
          >
            <label
              htmlFor="nimo-rgb-mode-select"
              style={{ fontSize: "13px" }}
            >
              Mode
            </label>
            <Focusable
              style={{ flex: 1 }}
              onActivate={() => modeSelectRef.current?.focus()}
              onClick={() => modeSelectRef.current?.focus()}
            >
              <select
                id="nimo-rgb-mode-select"
                ref={modeSelectRef}
                value={mode}
                onChange={async (e) => {
                  const newMode = e.target.value as ModeId;
                  const ok = await setMode(newMode);
                  if (ok) {
                    setModeState(newMode);
                    await refresh();
                  } else {
                    toaster.toast({
                      title: "Nimo RGB",
                      body: `Failed to set mode '${newMode}'`,
                    });
                  }
                }}
                style={{
                  width: "100%",
                  background: "rgba(255,255,255,0.06)",
                  color: "#ffffff",
                  border: "1px solid rgba(255,255,255,0.20)",
                  borderRadius: "4px",
                  padding: "6px 8px",
                  fontSize: "13px",
                }}
              >
                {MODES.map((m) => (
                  <option
                    key={m.id}
                    value={m.id}
                    style={{
                      background: "#1b1b1b",
                      color: "#ffffff",
                    }}
                  >
                    {m.label}
                  </option>
                ))}
              </select>
            </Focusable>
          </div>
        </PanelSectionRow>
        {writeWarning && (
          <PanelSectionRow>
            <span style={{ fontSize: "12px", opacity: 0.7 }}>
              {writeWarning}
            </span>
          </PanelSectionRow>
        )}
      </PanelSection>

      <PanelSection title="Edit">
        {currentZone ? (
          <>
            <PanelSectionRow>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                }}
              >
                <label
                  htmlFor="nimo-rgb-zone-select"
                  style={{ fontSize: "13px" }}
                >
                  Zone
                </label>
                <Focusable
                  style={{ flex: 1 }}
                  onActivate={() =>
                    zoneSelectRef.current?.focus()
                  }
                  onClick={() => zoneSelectRef.current?.focus()}
                >
                  <select
                    id="nimo-rgb-zone-select"
                    ref={zoneSelectRef}
                    value={selectedZone}
                    onChange={(e) => {
                      setSelectedZone(e.target.value);
                    }}
                    style={{
                      width: "100%",
                      background: "rgba(255,255,255,0.06)",
                      color: "#ffffff",
                      border: "1px solid rgba(255,255,255,0.20)",
                      borderRadius: "4px",
                      padding: "6px 8px",
                      fontSize: "13px",
                    }}
                  >
                    {zones.map((z) => (
                      <option
                        key={z.id}
                        value={z.id}
                        style={{
                          background: "#1b1b1b",
                          color: "#ffffff",
                        }}
                      >
                        {ZONE_LABELS[z.id] ?? z.id}
                      </option>
                    ))}
                  </select>
                </Focusable>
              </div>
            </PanelSectionRow>
            <PanelSectionRow>
              <ToggleField
                label="Zone on"
                checked={currentZone.enabled}
                onChange={async (next: boolean) => {
                  const ok = next
                    ? await setZoneOn(currentZone.id)
                    : await setZoneOff(currentZone.id);
                  if (ok) await refresh();
                  else {
                    toaster.toast({
                      title: "Nimo RGB",
                      body: `Failed to toggle ${zoneLabel}`,
                    });
                  }
                }}
              />
            </PanelSectionRow>
            {currentZone.enabled && (
              <>
                <ColorPicker
                  key={currentZone.id}
                  initial={{
                    r: currentZone.r,
                    g: currentZone.g,
                    b: currentZone.b,
                  }}
                  zoneLabel={zoneLabel}
                  onCommit={async (h, s, v) => {
                    const ok = await setZoneHSV(
                      currentZone.id, h, s, v,
                    );
                    if (ok) await refresh();
                    return ok;
                  }}
                  onHSVChange={(h, s, v) => {
                    pickerHSV.current = { h, s, v };
                  }}
                />
                <PanelSectionRow>
                  <Focusable
                    style={{ borderRadius: "4px" }}
                  >
                    <button
                      type="button"
                      onClick={async () => {
                        const { h, s, v } = pickerHSV.current;
                        // setAllZonesHSV in the python backend intentionally
                        // turns every zone on - that's the documented behavior.
                        const ok = await setAllZonesHSV(h, s, v);
                        if (ok) {
                          toaster.toast({
                            title: "Nimo RGB",
                            body: "Applied color to all zones (turns every zone on)",
                          });
                          await refresh();
                        } else {
                          toaster.toast({
                            title: "Nimo RGB",
                            body: "Failed to apply color to all zones",
                          });
                        }
                      }}
                      style={{
                        width: "100%",
                        padding: "10px 12px",
                        margin: "4px 0",
                        background: "rgba(255,255,255,0.06)",
                        color: "#ffffff",
                        border: "1px solid rgba(255,255,255,0.20)",
                        borderRadius: "4px",
                        fontSize: "13px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      Apply current color to all zones
                    </button>
                  </Focusable>
                </PanelSectionRow>
              </>
            )}
          </>
        ) : (
          <PanelSectionRow>
            <span style={{ fontSize: "13px", opacity: 0.7 }}>
              No zones available. Load the emdoor-wmi kernel module.
            </span>
          </PanelSectionRow>
        )}
      </PanelSection>
    </>
  );
}

// ---- Plugin registration --------------------------------------------------

export default definePlugin(() => {
  console.log("nimo-rgb plugin initializing");

  return {
    name: "Nimo RGB",
    titleView: <div>Nimo RGB</div>,
    content: <Content />,
    icon: <FaLightbulb />,
    onDismount() {
      console.log("nimo-rgb plugin unloading");
    },
  };
});
