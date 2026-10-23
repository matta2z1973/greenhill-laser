/**
 * Fabric object that draws one scene object. Its local box is exactly the scene object's
 * natural box, so: fabricMatrix = sceneMatrix · translate(w/2, h/2) (Fabric is centre-origin).
 * Drawing ourselves (instead of fabric.Path/Group) keeps bounds exact and strokes hairline.
 */
import { FabricObject, InteractiveFabricObject, util, type TMat2D } from "fabric";
import { multiply, translate, type Mat } from "@/lib/geometry";
import type { SceneObject } from "@/lib/scene";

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

interface DrawShape {
  path: Path2D;
  fill: string | null;
  stroke: string | null;
}

export class DesignObject extends FabricObject {
  gid: string;
  source: SceneObject;
  offBed = false;
  private shapes: DrawShape[] = [];
  private img: HTMLImageElement | null = null;

  constructor(obj: SceneObject, onImageLoad: () => void) {
    super({ width: obj.width, height: obj.height, strokeWidth: 0, objectCaching: false, fill: "" });
    this.gid = obj.id;
    this.source = obj;
    this.build(obj, onImageLoad);
  }

  private build(obj: SceneObject, onImageLoad: () => void) {
    if (obj.kind === "image") {
      const img = new Image();
      img.onload = onImageLoad;
      img.src = obj.src;
      this.img = img;
      return;
    }
    this.shapes = obj.shapes.map((s) => {
      const path = new Path2D();
      for (const p of s.paths) {
        p.points.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
        if (p.closed) path.closePath();
      }
      return { path, fill: s.fill, stroke: s.stroke };
    });
  }

  /** Scene matrix → Fabric transform. */
  setSceneMatrix(m: Mat) {
    util.applyTransformToObject(this, multiply(m, translate(this.width / 2, this.height / 2)) as TMat2D);
    this.setCoords();
  }

  /** Current world (bed) matrix, including any multi-selection group transform. */
  sceneMatrix(): Mat {
    return multiply(this.calcTransformMatrix() as Mat, translate(-this.width / 2, -this.height / 2));
  }

  _render(ctx: CanvasRenderingContext2D) {
    const w = this.width;
    const h = this.height;
    ctx.save();
    ctx.translate(-w / 2, -h / 2);
    const t = ctx.getTransform();
    const devicePxPerUnit = Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const hairline = (1.25 * dpr) / devicePxPerUnit;

    if (this.img) {
      if (this.img.complete && this.img.naturalWidth) ctx.drawImage(this.img, 0, 0, w, h);
      else {
        ctx.fillStyle = "#e5e7eb";
        ctx.fillRect(0, 0, w, h);
      }
    } else {
      ctx.lineJoin = "round";
      for (const s of this.shapes) {
        if (s.fill) {
          ctx.fillStyle = s.fill;
          ctx.fill(s.path, "evenodd"); // the job format is even-odd, so show exactly that
        }
        if (s.stroke) {
          ctx.lineWidth = hairline;
          ctx.strokeStyle = s.stroke;
          ctx.stroke(s.path);
        }
      }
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
