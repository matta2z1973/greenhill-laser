/**
 * Fabric object that draws one scene object (a shape, an image, or a whole group). Its local
 * box is exactly the scene object's natural box, so: fabricMatrix = worldMatrix · translate(w/2, h/2)
 * (Fabric is centre-origin). Drawing ourselves (instead of fabric.Path/Group) keeps bounds exact,
 * strokes hairline, and lets one Fabric object stand for a whole group.
 */
import { FabricObject, InteractiveFabricObject, util, type TMat2D } from "fabric";
import { IDENTITY, multiply, translate, type Mat, type Pt } from "@/lib/geometry";
import { hitsObject } from "@/lib/hitTest";
import { leaves, type LeafObject, type SceneObject, type VectorShape } from "@/lib/scene";

// One friendly selection style for single objects and multi-selections alike.
Object.assign(InteractiveFabricObject.ownDefaults, {
  borderColor: "#0f766e",
  borderScaleFactor: 1.5,
  cornerColor: "#ffffff",
  cornerStrokeColor: "#0f766e",
  cornerStyle: "circle",
  cornerSize: 11,
  transparentCorners: false,
  padding: 0,
  lockSkewingX: true,
  lockSkewingY: true,
});

// Path2D per shape list and decoded images are shared by every object/copy that uses them.
const pathCache = new WeakMap<VectorShape[], Path2D[]>();
const imageCache = new Map<string, HTMLImageElement>();
const imageWaiters = new Map<string, Set<() => void>>();

function pathsFor(shapes: VectorShape[]): Path2D[] {
  let cached = pathCache.get(shapes);
  if (!cached) {
    cached = shapes.map((s) => {
      const path = new Path2D();
      for (const p of s.paths) {
        p.points.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
        if (p.closed) path.closePath();
      }
      return path;
    });
    pathCache.set(shapes, cached);
  }
  return cached;
}

function imageFor(src: string, onLoad: () => void): HTMLImageElement {
  let img = imageCache.get(src);
  if (!img) {
    img = new Image();
    const waiters = new Set<() => void>();
    imageWaiters.set(src, waiters);
    img.onload = () => waiters.forEach((w) => w());
    img.src = src;
    imageCache.set(src, img);
  }
  if (!img.complete) imageWaiters.get(src)?.add(onLoad);
  return img;
}

interface DrawItem {
  leaf: LeafObject;
  /** Leaf-local → this object's local box. */
  m: Mat;
}

export class DesignObject extends FabricObject {
  gid: string;
  source!: SceneObject;
  offBed = false;
  private items: DrawItem[] = [];

  constructor(obj: SceneObject, private onImageLoad: () => void) {
    super({ width: obj.width, height: obj.height, strokeWidth: 0, objectCaching: false, fill: "" });
    this.gid = obj.id;
    this.setSource(obj);
  }

  /** (Re)point at a scene object; geometry caches make this cheap when only matrices changed. */
  setSource(obj: SceneObject) {
    if (obj === this.source) return;
    this.source = obj;
    this.set({ width: obj.width, height: obj.height });
    this.items = obj.kind === "group" ? leaves(obj.children).map((l) => ({ leaf: l.obj, m: l.world })) : [{ leaf: obj, m: IDENTITY }];
    for (const it of this.items) if (it.leaf.kind === "image") imageFor(it.leaf.src, this.onImageLoad);
  }

  /** World matrix → Fabric transform. */
  setSceneMatrix(m: Mat) {
    util.applyTransformToObject(this, multiply(m, translate(this.width / 2, this.height / 2)) as TMat2D);
    this.setCoords();
  }

  /** Current world (bed) matrix, including any multi-selection group transform. */
  sceneMatrix(): Mat {
    return multiply(this.calcTransformMatrix() as Mat, translate(-this.width / 2, -this.height / 2));
  }

  /** Is bed point `p` on this object's lines/fill/image (within `tol` mm)? */
  hits(p: Pt, tol: number): boolean {
    return hitsObject(this.source, this.sceneMatrix(), p, tol);
  }

  _render(ctx: CanvasRenderingContext2D) {
    const w = this.width;
    const h = this.height;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    ctx.save();
    ctx.translate(-w / 2, -h / 2);
    for (const { leaf, m } of this.items) {
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      const t = ctx.getTransform();
      const hairline = (1.25 * dpr) / (Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1);
      if (leaf.kind === "image") {
        const img = imageFor(leaf.src, this.onImageLoad);
        if (img.complete && img.naturalWidth) ctx.drawImage(img, 0, 0, leaf.width, leaf.height);
        else {
          ctx.fillStyle = "#e5e7eb";
          ctx.fillRect(0, 0, leaf.width, leaf.height);
        }
      } else {
        ctx.lineJoin = "round";
        const paths = pathsFor(leaf.shapes);
        leaf.shapes.forEach((s, i) => {
          if (s.fill) {
            ctx.fillStyle = s.fill;
            ctx.fill(paths[i], "evenodd"); // the job format is even-odd, so show exactly that
          }
          if (s.stroke) {
            ctx.lineWidth = hairline;
            ctx.strokeStyle = s.stroke;
            ctx.stroke(paths[i]);
          }
        });
      }
      ctx.restore();
    }

    const t = ctx.getTransform();
    const hairline = (1.25 * dpr) / (Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1);
    if (this.source.kind === "group" && this.selectable) {
      // A faint box says "this is a group" even when it isn't selected.
      ctx.setLineDash([3 * hairline, 3 * hairline]);
      ctx.lineWidth = hairline;
      ctx.strokeStyle = "rgba(15,118,110,0.35)";
      ctx.strokeRect(0, 0, w, h);
      ctx.setLineDash([]);
    }
    if (this.offBed) {
      ctx.setLineDash([6 * hairline, 4 * hairline]);
      ctx.lineWidth = hairline * 1.6;
      ctx.strokeStyle = "#dc2626";
      ctx.strokeRect(0, 0, w, h);
    }
    ctx.restore();
  }
}
