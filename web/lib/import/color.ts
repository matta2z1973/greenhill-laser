/** CSS colour → "#RRGGBB" (upper-case) so equal colours from different notations group together. */

const NAMED: Record<string, string> = {
  black: "#000000", white: "#FFFFFF", red: "#FF0000", lime: "#00FF00", green: "#008000",
  blue: "#0000FF", yellow: "#FFFF00", cyan: "#00FFFF", aqua: "#00FFFF", magenta: "#FF00FF",
  fuchsia: "#FF00FF", gray: "#808080", grey: "#808080", silver: "#C0C0C0", maroon: "#800000",
  olive: "#808000", purple: "#800080", teal: "#008080", navy: "#000080", orange: "#FFA500",
  pink: "#FFC0CB", brown: "#A52A2A", gold: "#FFD700", violet: "#EE82EE", indigo: "#4B0082",
  darkgray: "#A9A9A9", darkgrey: "#A9A9A9", lightgray: "#D3D3D3", lightgrey: "#D3D3D3",
  darkred: "#8B0000", darkgreen: "#006400", darkblue: "#00008B", lightblue: "#ADD8E6",
  skyblue: "#87CEEB", hotpink: "#FF69B4", crimson: "#DC143C", tomato: "#FF6347",
  coral: "#FF7F50", salmon: "#FA8072", tan: "#D2B48C", chocolate: "#D2691E", khaki: "#F0E68C",
  turquoise: "#40E0D0", limegreen: "#32CD32", forestgreen: "#228B22", steelblue: "#4682B4",
  royalblue: "#4169E1", slategray: "#708090", dimgray: "#696969", orchid: "#DA70D6",
};

const hex2 = (n: number) =>
  Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0").toUpperCase();

function channel(s: string): number {
  s = s.trim();
  return s.endsWith("%") ? (parseFloat(s) * 255) / 100 : parseFloat(s);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/**
 * Returns "#RRGGBB", `null` for none/transparent (and fully transparent colours),
 * or `undefined` if the value is not a colour we understand.
 */
export function parseColor(input: string | null | undefined): string | null | undefined {
  if (input == null) return undefined;
  const v = input.trim().toLowerCase();
  if (!v) return undefined;
  if (v === "none" || v === "transparent") return null;
  if (NAMED[v]) return NAMED[v];
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    if (h.length === 8) {
      if (h.slice(6) === "00") return null;
      h = h.slice(0, 6);
    }
    return h.length === 6 ? `#${h.toUpperCase()}` : undefined;
  }
  m = /^rgba?\(([^)]*)\)$/.exec(v);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return undefined;
    if (parts.length >= 4 && channel(parts[3]) === 0) return null;
    return `#${hex2(channel(parts[0]))}${hex2(channel(parts[1]))}${hex2(channel(parts[2]))}`;
  }
  m = /^hsla?\(([^)]*)\)$/.exec(v);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return undefined;
    const [r, g, b] = hslToRgb(parseFloat(parts[0]), parseFloat(parts[1]) / 100, parseFloat(parts[2]) / 100);
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  }
  return undefined;
}

/** Friendly name for the Operations panel ("Red", "Blue", or the hex code). */
export function colorName(hex: string): string {
  const exact = Object.entries(NAMED).find(([, h]) => h === hex.toUpperCase());
  if (exact) return exact[0][0].toUpperCase() + exact[0].slice(1);
  return hex.toUpperCase();
}
