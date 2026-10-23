/**
 * Owns the Fabric canvas: viewport (zoom/pan/fit), mirroring the scene into Fabric objects,
 * and turning Fabric interactions back into store commits.
 */
import { ActiveSelection, Canvas, Point, type FabricObject } from "fabric";
import { useEffect, type RefObject } from "react";
import { matricesEqual, type Mat, type Pt } from "@/lib/geometry";
import { useEditor } from "@/lib/editor/store";
import { screenToBed, useView } from "@/lib/editor/viewStore";
import { DEFAULT_MACHINE } from "@/lib/machine";
import { isOffBed } from "@/lib/scene";
import { DesignObject } from "./DesignObject";

const MIN_ZOOM = 0.15; // px per mm
const MAX_ZOOM = 80;

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

export function useFabricStage(hostRef: RefObject<HTMLDivElement | null>, elRef: RefObject<HTMLCanvasElement | null>) {
  useEffect(() => {
    const host = hostRef.current;
    const el = elRef.current;
    if (!host || !el) return;
    const bed = DEFAULT_MACHINE;

    const canvas = new Canvas(el, {
      preserveObjectStacking: true,
      uniformScaling: true, // corner handles keep proportions; Shift frees them
      uniScaleKey: "shiftKey",
      selectionColor: "rgba(15,118,110,0.08)",
      selectionBorderColor: "#0f766e",
      selectionLineWidth: 1,
    });
    Object.assign(canvas.wrapperEl.style, { position: "absolute", left: "0", top: "0", zIndex: "1" });

    // While mirroring the store into Fabric, ignore Fabric's own selection events.
    let syncing = false;
    let fitted = false;

    const publishView = () =>
      useView.getState().setView([...canvas.viewportTransform] as Mat, { width: canvas.getWidth(), height: canvas.getHeight() });

    const fit = () => {
      const w = canvas.getWidth();
      const h = canvas.getHeight();
      const margin = 36;
      const z = Math.max(MIN_ZOOM, Math.min((w - 2 * margin) / bed.bedWidth, (h - 2 * margin) / bed.bedHeight));
      canvas.setViewportTransform([z, 0, 0, z, (w - bed.bedWidth * z) / 2, (h - bed.bedHeight * z) / 2]);
      publishView();
    };
    const zoomAt = (factor: number, x: number, y: number) => {
      const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, canvas.getZoom() * factor));
      canvas.zoomToPoint(new Point(x, y), z);
      publishView();
    };
    useView.getState().setControls({
      fit,
      zoomBy: (f) => zoomAt(f, canvas.getWidth() / 2, canvas.getHeight() / 2),
      clientToBed: (cx, cy) => {
        const r = host.getBoundingClientRect();
        if (cx < r.left || cy < r.top || cx > r.right || cy > r.bottom) return null;
        return screenToBed(canvas.viewportTransform as Mat, cx - r.left, cy - r.top);
      },
    });

    const ro = new ResizeObserver(() => {
      const r = host.getBoundingClientRect();
      if (!r.width || !r.height) return;
      canvas.setDimensions({ width: r.width, height: r.height });
      if (!fitted) {
        fitted = true;
        fit();
      } else publishView();
    });
    ro.observe(host);

    // ---- store → Fabric ------------------------------------------------------------------
    const byId = () => new Map(canvas.getObjects().map((o) => [(o as DesignObject).gid, o as DesignObject]));

    const applySelection = (ids: string[]) => {
      const current = canvas.getActiveObjects().map((o) => (o as DesignObject).gid);
      if (current.length === ids.length && current.every((id, i) => id === ids[i])) return;
      const map = byId();
      const objs = ids.map((id) => map.get(id)).filter((o): o is DesignObject => !!o);
      canvas.discardActiveObject();
      if (objs.length === 1) canvas.setActiveObject(objs[0]);
      else if (objs.length > 1) canvas.setActiveObject(new ActiveSelection(objs, { canvas }));
    };

    const reconcile = () => {
      const { scene, selection } = useEditor.getState();
      syncing = true;
      try {
        const existing = byId();
        const changed = scene.objects.some((o) => {
          const f = existing.get(o.id);
          return !f || !matricesEqual(f.sceneMatrix(), o.matrix);
        });
        const removed = [...existing.keys()].some((id) => !scene.objects.find((o) => o.id === id));
        // Children of a multi-selection have group-relative transforms: dissolve it first.
        if ((changed || removed) && canvas.getActiveObject() instanceof ActiveSelection) canvas.discardActiveObject();

        const alive = new Set(scene.objects.map((o) => o.id));
        for (const [id, f] of existing) if (!alive.has(id)) canvas.remove(f);
        scene.objects.forEach((o, index) => {
          let f = existing.get(o.id);
          if (!f) {
            f = new DesignObject(o, () => canvas.requestRenderAll());
            canvas.add(f);
          }
          f.source = o;
          if (!matricesEqual(f.sceneMatrix(), o.matrix)) f.setSceneMatrix(o.matrix);
          f.offBed = isOffBed(o, bed.bedWidth, bed.bedHeight);
          if (canvas.getObjects().indexOf(f) !== index) canvas.moveObjectTo(f, index);
        });
        applySelection(selection);
      } finally {
        syncing = false;
      }
      canvas.requestRenderAll();
    };
    reconcile();
    const unsubscribe = useEditor.subscribe((s, prev) => {
      if (s.scene.objects !== prev.scene.objects || s.selection !== prev.selection) reconcile();
    });

    // ---- Fabric → store ------------------------------------------------------------------
    const syncSelection = () => {
      if (syncing) return;
      useEditor.getState().setSelection(canvas.getActiveObjects().map((o) => (o as DesignObject).gid));
    };
    canvas.on("selection:created", syncSelection);
    canvas.on("selection:updated", syncSelection);
    canvas.on("selection:cleared", syncSelection);

    canvas.on("object:modified", ({ target }) => {
      const objs: FabricObject[] = target instanceof ActiveSelection ? target.getObjects() : [target];
      const update: Record<string, Mat> = {};
      for (const o of objs) if (o instanceof DesignObject) update[o.gid] = o.sceneMatrix();
      useEditor.getState().updateMatrices(update);
    });

    // Shift while rotating snaps to 15° steps.
    canvas.on("object:rotating", ({ target, e }) => {
      if (e.shiftKey) target.rotate(Math.round(target.angle / 15) * 15);
    });

    canvas.on("mouse:wheel", ({ e }) => {
      e.preventDefault();
      e.stopPropagation();
      zoomAt(0.999 ** e.deltaY, e.offsetX, e.offsetY);
    });
    canvas.on("mouse:move", ({ e }) => {
      const p = canvas.getScenePoint(e);
      useView.getState().setCursor([p.x, p.y] as Pt);
    });
    canvas.on("mouse:out", () => useView.getState().setCursor(null));

    // ---- panning: Space+drag or middle-button drag ---------------------------------------
    let spaceHeld = false;
    let panFrom: { x: number; y: number } | null = null;
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 1 && !(spaceHeld && e.button === 0)) return;
      // Capture phase on the host: stop Fabric from starting a selection/move.
      e.preventDefault();
      e.stopPropagation();
      panFrom = { x: e.clientX, y: e.clientY };
      host.style.cursor = "grabbing";
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!panFrom) return;
      canvas.relativePan(new Point(e.clientX - panFrom.x, e.clientY - panFrom.y));
      panFrom = { x: e.clientX, y: e.clientY };
      publishView();
    };
    const onPointerUp = () => {
      if (!panFrom) return;
      panFrom = null;
      host.style.cursor = spaceHeld ? "grab" : "";
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || isTyping(e.target)) return;
      e.preventDefault();
      spaceHeld = e.type === "keydown";
      canvas.selection = !spaceHeld;
      host.style.cursor = spaceHeld ? "grab" : "";
    };
    host.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);

    // Preview mode: show the design faded and non-interactive under the toolpaths.
    const unsubPreview = useEditor.subscribe((s, prev) => {
      if (s.preview === prev.preview) return;
      // Hide/restore the selection handles without changing the stored selection.
      syncing = true;
      try {
        if (s.preview) canvas.discardActiveObject();
        else applySelection(s.selection);
      } finally {
        syncing = false;
      }
      canvas.wrapperEl.style.opacity = s.preview ? "0.25" : "1";
      canvas.wrapperEl.style.pointerEvents = s.preview ? "none" : "";
      canvas.requestRenderAll();
    });

    return () => {
      unsubscribe();
      unsubPreview();
      ro.disconnect();
      host.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      useView.getState().setControls(null);
      canvas.dispose();
    };
  }, [hostRef, elRef]);
}
