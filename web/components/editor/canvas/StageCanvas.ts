/**
 * The editor's Fabric canvas: designs are picked by their drawing, not their bounding box.
 * A big outline no longer covers the small shape inside it, and a thin line is easy to hit.
 * The selected object (or multi-selection) still takes a click anywhere in its box, so it can
 * be dragged from its middle, unless that click lands on another object's line.
 */
import { Canvas, type FabricObject, type Point } from "fabric";
import type { Pt } from "@/lib/geometry";
import { DesignObject } from "./DesignObject";

/** Screen pixels around a line that still count as clicking it. */
const HIT_PX = 6;

export class StageCanvas extends Canvas {
  /** Bed-mm tolerance for the current zoom. */
  hitTolerance() {
    return HIT_PX / this.getZoom();
  }

  /** Topmost clickable design whose drawing is at bed point `p`, if any. */
  designAt(p: Pt, except?: FabricObject): DesignObject | undefined {
    const tol = this.hitTolerance();
    const objs = this.getObjects();
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i];
      if (!(o instanceof DesignObject) || !o.visible || !o.evented) continue;
      if (except && (o === except || o.group === except)) continue;
      if (o.hits(p, tol)) return o;
    }
    return undefined;
  }

  _checkTarget(obj: FabricObject, pointer: Point): boolean {
    if (!obj || !obj.visible || !obj.evented) return false;
    const p: Pt = [pointer.x, pointer.y];
    const own = obj instanceof DesignObject && obj.hits(p, this.hitTolerance());
    if (obj === this.getActiveObject()) return own || (super._checkTarget(obj, pointer) && !this.designAt(p, obj));
    if (obj instanceof DesignObject) return own;
    return super._checkTarget(obj, pointer);
  }
}
