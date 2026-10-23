/** SVG path data → absolute subpaths made only of lines and cubics. */
import { quadToCubic, svgArcToCubics, type Seg, type SubPath } from "../geometry";
import type { Pt } from "../geometry";
import { PathScanner } from "./numbers";

export function parsePathData(d: string): SubPath[] {
  const sc = new PathScanner(d);
  const out: SubPath[] = [];
  let sp: SubPath | null = null;
  let cur: Pt = [0, 0];
  let start: Pt = [0, 0];
  // Reflection points for the smooth S/T commands.
  let lastCubicCtrl: Pt | null = null;
  let lastQuadCtrl: Pt | null = null;
  let cmd = "";

  const ensure = (): SubPath => {
    if (!sp) {
      sp = { start: cur, segs: [], closed: false };
      out.push(sp);
    }
    return sp;
  };
  const push = (seg: Seg) => {
    ensure().segs.push(seg);
    cur = seg.p;
  };

  try {
    while (!sc.atEnd()) {
      const next = sc.peekCommand();
      if (next) cmd = sc.takeCommand();
      else if (!cmd) throw new Error("Path data must start with a command");
      // After a moveto, implicit repeats are linetos.
      else if (cmd === "M") cmd = "L";
      else if (cmd === "m") cmd = "l";

      const rel = cmd === cmd.toLowerCase();
      const ox = rel ? cur[0] : 0;
      const oy = rel ? cur[1] : 0;
      const C = cmd.toUpperCase();
      let cubicCtrl: Pt | null = null;
      let quadCtrl: Pt | null = null;

      switch (C) {
        case "M": {
          const p: Pt = [ox + sc.number(), oy + sc.number()];
          sp = { start: p, segs: [], closed: false };
          out.push(sp);
          cur = start = p;
          break;
        }
        case "L":
          push({ t: "L", p: [ox + sc.number(), oy + sc.number()] });
          break;
        case "H":
          push({ t: "L", p: [ox + sc.number(), cur[1]] });
          break;
        case "V":
          push({ t: "L", p: [cur[0], oy + sc.number()] });
          break;
        case "C": {
          const c1: Pt = [ox + sc.number(), oy + sc.number()];
          const c2: Pt = [ox + sc.number(), oy + sc.number()];
          const p: Pt = [ox + sc.number(), oy + sc.number()];
          push({ t: "C", c1, c2, p });
          cubicCtrl = c2;
          break;
        }
        case "S": {
          const c1: Pt = lastCubicCtrl
            ? [2 * cur[0] - lastCubicCtrl[0], 2 * cur[1] - lastCubicCtrl[1]]
            : cur;
          const c2: Pt = [ox + sc.number(), oy + sc.number()];
          const p: Pt = [ox + sc.number(), oy + sc.number()];
          push({ t: "C", c1, c2, p });
          cubicCtrl = c2;
          break;
        }
        case "Q": {
          const q: Pt = [ox + sc.number(), oy + sc.number()];
          const p: Pt = [ox + sc.number(), oy + sc.number()];
          push(quadToCubic(cur, q, p));
          quadCtrl = q;
          break;
        }
        case "T": {
          const q: Pt = lastQuadCtrl
            ? [2 * cur[0] - lastQuadCtrl[0], 2 * cur[1] - lastQuadCtrl[1]]
            : cur;
          const p: Pt = [ox + sc.number(), oy + sc.number()];
          push(quadToCubic(cur, q, p));
          quadCtrl = q;
          break;
        }
        case "A": {
          const rx = sc.number();
          const ry = sc.number();
          const rot = sc.number();
          const large = sc.flag();
          const sweep = sc.flag();
          const p: Pt = [ox + sc.number(), oy + sc.number()];
          const from = cur;
          ensure();
          for (const s of svgArcToCubics(from, rx, ry, rot, large, sweep, p)) push(s);
          cur = p;
          break;
        }
        case "Z": {
          if (sp) {
            sp.closed = true;
            sp = null; // a following command without M starts a new subpath at `start`
          }
          cur = start;
          cmd = ""; // Z takes no arguments; numbers after it are an error per spec
          break;
        }
      }
      lastCubicCtrl = cubicCtrl;
      lastQuadCtrl = quadCtrl;
    }
  } catch {
    // Per the SVG spec, render everything up to the first error.
  }
  return out.filter((s) => s.segs.length > 0 || s.closed);
}

/** Parse `points="..."` of <polyline>/<polygon>. */
export function pointsToSubPath(nums: number[], closed: boolean): SubPath | null {
  if (nums.length < 4) return null;
  const pts: Pt[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
  return { start: pts[0], segs: pts.slice(1).map((p) => ({ t: "L" as const, p })), closed };
}
