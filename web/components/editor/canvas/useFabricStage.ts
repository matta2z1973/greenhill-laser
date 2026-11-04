/**
 * Owns the Fabric canvas: viewport (zoom/pan/fit), mirroring the scene into Fabric objects,
 * and turning Fabric interactions back into store commits.
 */
import { ActiveSelection, Point, type FabricObject } from "fabric";
import { useEffect, type RefObject } from "react";
import { apply, invert, matricesEqual, multiply, type Mat, type Pt } from "@/lib/geometry";
import { insertNode, moveNode, nodeList, refit, type NodeRef } from "@/lib/editor/nodeEdit";
import { currentLevel, useEditor } from "@/lib/editor/store";
import { contextObjects } from "@/lib/sceneTree";
import { screenToBed, useView } from "@/lib/editor/viewStore";
import { useBed } from "@/lib/editor/bedStore";
import { useUi } from "@/lib/editor/uiStore";
import { isOffBed } from "@/lib/scene";
import { DesignObject } from "./DesignObject";
import { StageCanvas } from "./StageCanvas";

const MIN_ZOOM = 0.15; // px per mm
const MAX_ZOOM = 80;

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

export function useFabricStage(hostRef: RefObject<HTMLDivElement | null>, elRef: RefObject<HTMLCanvasElement | null>) {
  useEffect(() => {
    const host = hostRef.current;
    const el = elRef.current;
    if (!host || !el) return;
    // Measured bed when the kiosk has one; read live so a late-arriving measurement applies.
    const bed = () => ({ bedWidth: useBed.getState().bed.width, bedHeight: useBed.getState().bed.height });

    const canvas = new StageCanvas(el, {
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
      const { bedWidth, bedHeight } = bed();
      const z = Math.max(MIN_ZOOM, Math.min((w - 2 * margin) / bedWidth, (h - 2 * margin) / bedHeight));
      canvas.setViewportTransform([z, 0, 0, z, (w - bedWidth * z) / 2, (h - bedHeight * z) / 2]);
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
      const state = useEditor.getState();
      const { children, parentWorld } = currentLevel(state);
      // Inside a group, everything else is drawn faded and can't be clicked.
      const items = [
        ...(state.focus.length ? contextObjects(state.scene.objects, state.focus) : []).map((o) => ({ key: `ctx:${o.id}`, src: o, world: o.matrix, live: false })),
        ...children.map((o) => ({ key: o.id, src: o, world: multiply(parentWorld, o.matrix), live: true })),
      ];
      syncing = true;
      try {
        const existing = byId();
        const keys = new Set(items.map((it) => it.key));
        const changed = items.some((it) => {
          const f = existing.get(it.key);
          return !f || !matricesEqual(f.sceneMatrix(), it.world);
        });
        const removed = [...existing.keys()].some((k) => !keys.has(k));
        // Children of a multi-selection have group-relative transforms: dissolve it first.
        if ((changed || removed) && canvas.getActiveObject() instanceof ActiveSelection) canvas.discardActiveObject();

        for (const [k, f] of existing) if (!keys.has(k)) canvas.remove(f);
        items.forEach((it, index) => {
          let f = existing.get(it.key);
          if (!f) {
            f = new DesignObject(it.src, () => canvas.requestRenderAll());
            f.gid = it.key;
            canvas.add(f);
          }
          f.setSource(it.src);
          if (!matricesEqual(f.sceneMatrix(), it.world)) f.setSceneMatrix(it.world);
          f.set({ selectable: it.live, evented: it.live, opacity: it.live ? 1 : 0.3, hoverCursor: it.live ? null : "default" });
          f.offBed = it.live && isOffBed(it.src, bed().bedWidth, bed().bedHeight, it.live ? parentWorld : undefined);
          if (canvas.getObjects().indexOf(f) !== index) canvas.moveObjectTo(f, index);
        });
        if (!useView.getState().nodeEdit) applySelection(state.selection);
      } finally {
        syncing = false;
      }
      canvas.requestRenderAll();
    };
    reconcile();
    const unsubscribe = useEditor.subscribe((s, prev) => {
      if (s.scene.objects !== prev.scene.objects || s.selection !== prev.selection || s.focus !== prev.focus) reconcile();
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

    // Double-click a group to edit inside it (like Illustrator), a shape to edit its points;
    // double-click outside to leave.
    canvas.on("mouse:dblclick", ({ target }) => {
      const s = useEditor.getState();
      if (s.preview || useView.getState().nodeEdit) return;
      if (target instanceof DesignObject && target.selectable && target.source.kind === "group") s.enterGroup(target.gid);
      else if (target instanceof DesignObject && target.selectable && target.source.kind === "vector") {
        // Text opens its words for editing; any other shape, its points.
        const src = target.source;
        if (src.text) useView.getState().setTextEdit({ id: target.gid, initial: { ...src.text, color: src.shapes[0]?.fill ?? src.shapes[0]?.stroke ?? src.text.color } });
        else useView.getState().setNodeEdit({ id: target.gid, sel: null, draft: null });
      }
      else if (!target || !target.selectable) s.exitGroup();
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

    // ---- panning: Ctrl/⌘+drag, Space+drag, middle-button drag, or the hand tool ----------
    // (The wheel stays zoom: laptop pinch-to-zoom arrives as Ctrl+wheel, so Ctrl goes on drag.)
    // A Ctrl/⌘+click that doesn't move adds the design under the pointer to the selection, or
    // takes it out (like Shift+click).
    let spaceHeld = false;
    let panFrom: { x: number; y: number } | null = null;
    let ctrlClick: { x: number; y: number } | null = null;
    const toggleAt = (e: MouseEvent) => {
      const s = useEditor.getState();
      if (s.preview) return;
      const p = canvas.getScenePoint(e);
      const hit = canvas.designAt([p.x, p.y]);
      if (!hit) return;
      s.setSelection(s.selection.includes(hit.gid) ? s.selection.filter((id) => id !== hit.gid) : [...s.selection, hit.gid]);
    };
    const panIdle = () => spaceHeld || useView.getState().panMode;
    // Material outline tool: a left-drag on the bed draws the sheet (corner to corner, snapped to 1 mm).
    let sheetFrom: Pt | null = null;
    const bedPoint = (e: PointerEvent): Pt => {
      const r = host.getBoundingClientRect();
      const [x, y] = screenToBed(canvas.viewportTransform as Mat, e.clientX - r.left, e.clientY - r.top);
      return [Math.round(x), Math.round(y)];
    };
    const sheetBetween = (a: Pt, b: Pt) => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(b[0] - a[0]), height: Math.abs(b[1] - a[1]) });
    // Point editing: the object being edited, with its bed matrix.
    let dragNode: NodeRef | null = null;
    const nodeTarget = () => {
      const ne = useView.getState().nodeEdit;
      if (!ne) return null;
      const { children, parentWorld } = currentLevel(useEditor.getState());
      const obj = children.find((c) => c.id === ne.id);
      return obj?.kind === "vector" ? { ne, obj, world: multiply(parentWorld, obj.matrix) } : null;
    };
    const localPoint = (e: PointerEvent, world: Mat): Pt => {
      const r = host.getBoundingClientRect();
      return apply(invert(world), screenToBed(canvas.viewportTransform as Mat, e.clientX - r.left, e.clientY - r.top));
    };
    /** 7 screen px in the object's own units. */
    const nodeTol = (world: Mat) => 7 / canvas.getZoom() / Math.sqrt(Math.abs(world[0] * world[3] - world[1] * world[2]) || 1);
    const onNodeDown = (e: PointerEvent) => {
      const t = nodeTarget();
      if (!t) return useView.getState().setNodeEdit(null);
      const p = localPoint(e, t.world);
      const tol = nodeTol(t.world);
      let best: NodeRef | null = null;
      let bestD = tol;
      for (const n of nodeList(t.obj)) {
        const d = Math.hypot(n.pt[0] - p[0], n.pt[1] - p[1]);
        if (d <= bestD) {
          bestD = d;
          best = n;
        }
      }
      if (best) {
        dragNode = best;
        useView.getState().setNodeEdit({ ...t.ne, sel: best, draft: t.obj });
      } else if (e.detail >= 2) {
        const added = insertNode(t.obj, p, tol);
        if (added) {
          useEditor.getState().replaceObject(t.obj.id, refit(added.obj));
          useView.getState().setNodeEdit({ ...t.ne, sel: added.ref, draft: null });
        }
      } else useView.getState().setNodeEdit({ ...t.ne, sel: null, draft: null });
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 0 && useView.getState().nodeEdit && !panIdle()) {
        e.preventDefault();
        e.stopPropagation();
        onNodeDown(e);
        return;
      }
      if (e.button === 0 && useView.getState().tool === "sheet" && !panIdle()) {
        e.preventDefault();
        e.stopPropagation();
        sheetFrom = bedPoint(e);
        return;
      }
      const leftPan = e.button === 0 && (panIdle() || e.ctrlKey || e.metaKey);
      if (e.button !== 1 && !leftPan) return;
      // Capture phase on the host: stop Fabric from starting a selection/move.
      e.preventDefault();
      e.stopPropagation();
      panFrom = { x: e.clientX, y: e.clientY };
      ctrlClick = leftPan && !panIdle() ? { x: e.clientX, y: e.clientY } : null;
      host.style.cursor = "grabbing";
    };
    const onPointerMove = (e: PointerEvent) => {
      if (dragNode) {
        const t = nodeTarget();
        if (t?.ne.draft) useView.getState().setNodeEdit({ ...t.ne, draft: moveNode(t.ne.draft, dragNode, localPoint(e, t.world)) });
        return;
      }
      if (sheetFrom) {
        useView.getState().setSheetDraft(sheetBetween(sheetFrom, bedPoint(e)));
        return;
      }
      if (!panFrom) return;
      if (ctrlClick && Math.hypot(e.clientX - ctrlClick.x, e.clientY - ctrlClick.y) > 4) ctrlClick = null;
      canvas.relativePan(new Point(e.clientX - panFrom.x, e.clientY - panFrom.y));
      panFrom = { x: e.clientX, y: e.clientY };
      publishView();
    };
    const idleCursor = () => (panIdle() ? "grab" : "");
    const onPointerUp = (e: PointerEvent) => {
      if (dragNode) {
        dragNode = null;
        const t = nodeTarget();
        if (t?.ne.draft && t.ne.draft !== t.obj) useEditor.getState().replaceObject(t.obj.id, refit(t.ne.draft));
        if (t) useView.getState().setNodeEdit({ ...t.ne, draft: null });
        return;
      }
      if (sheetFrom) {
        const sheet = sheetBetween(sheetFrom, bedPoint(e));
        sheetFrom = null;
        const view = useView.getState();
        view.setTool("select");
        host.style.cursor = idleCursor();
        if (sheet.width >= 5 && sheet.height >= 5) {
          useEditor.getState().setSheet(sheet);
          useUi.getState().revealSheet(); // show its size fields so it can be adjusted or removed
        }
        else useEditor.getState().toast("info", "Drag on the bed from one corner of the material to the other to draw its outline.");
        return;
      }
      if (!panFrom) return;
      panFrom = null;
      if (ctrlClick) toggleAt(e);
      ctrlClick = null;
      host.style.cursor = idleCursor();
    };
    // Fabric never saw the press: keep the release from it too, or it would treat it as a click
    // and select whatever is under the pointer.
    const onHostPointerUp = (e: PointerEvent) => {
      if (!panFrom && !sheetFrom && !useView.getState().nodeEdit) return;
      e.stopPropagation();
      onPointerUp(e);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space" && !isTyping(e.target)) {
        e.preventDefault();
        spaceHeld = e.type === "keydown";
      } else if (e.key === "Control" || e.key === "Meta") {
        // hint that a drag will pan; selection itself is blocked in onPointerDown
        if (!panFrom) host.style.cursor = e.type === "keydown" ? "grab" : idleCursor();
        return;
      } else {
        return;
      }
      canvas.selection = !panIdle();
      if (!panFrom) host.style.cursor = idleCursor();
    };
    // Right-click: our menu (group, stacking order, …) for the design under the pointer. Fabric
    // stops the browser's own menu (and the event) itself. Ctrl+click is a right-click on
    // macOS: that one stays a pan / add-to-selection.
    const onContextMenu = (e: MouseEvent) => {
      const s = useEditor.getState();
      if (e.ctrlKey || s.preview) return;
      const p = canvas.getScenePoint(e);
      const hit = canvas.designAt([p.x, p.y]);
      const active = canvas.getActiveObject();
      if (hit && !s.selection.includes(hit.gid)) s.setSelection([hit.gid]);
      else if (!hit && !(active && active.containsPoint(p))) s.setSelection([]);
      useView.getState().setMenu({ x: e.clientX, y: e.clientY });
    };
    // Point editing hides the selection box (its handles would compete with the points).
    const unsubNodes = useView.subscribe((s, prev) => {
      if (!!s.nodeEdit === !!prev.nodeEdit) return;
      syncing = true;
      try {
        if (s.nodeEdit) canvas.discardActiveObject();
        else applySelection(useEditor.getState().selection);
      } finally {
        syncing = false;
      }
      canvas.selection = !s.nodeEdit && !panIdle();
      canvas.skipTargetFind = !!s.nodeEdit;
      host.style.cursor = s.nodeEdit ? "crosshair" : idleCursor();
      canvas.requestRenderAll();
    });
    // Leave point editing when its object goes away (undo, delete) or the level changes.
    const unsubNodeTarget = useEditor.subscribe((s, prev) => {
      if (!useView.getState().nodeEdit) return;
      if (s.preview || s.focus !== prev.focus || (s.scene.objects !== prev.scene.objects && !nodeTarget())) useView.getState().setNodeEdit(null);
    });
    const unsubPan = useView.subscribe((s, prev) => {
      if (s.tool !== prev.tool) {
        canvas.selection = s.tool === "select" && !panIdle();
        if (s.tool === "sheet") canvas.discardActiveObject();
        host.style.cursor = s.tool === "sheet" ? "crosshair" : idleCursor();
        canvas.requestRenderAll();
      }
      if (s.panMode === prev.panMode) return;
      canvas.selection = !panIdle();
      if (s.panMode) canvas.discardActiveObject();
      canvas.requestRenderAll();
      if (!panFrom) host.style.cursor = idleCursor();
    });
    host.addEventListener("pointerdown", onPointerDown, true);
    host.addEventListener("pointerup", onHostPointerUp, true);
    canvas.on("contextmenu", ({ e }) => onContextMenu(e as MouseEvent));
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);

    // Preview mode: show the design faded and non-interactive under the toolpaths.
    // A measured bed arriving after load: re-fit the view and re-check what is off the bed.
    const unsubBed = useBed.subscribe(() => {
      fit();
      reconcile();
    });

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
      unsubBed();
      ro.disconnect();
      unsubPan();
      unsubNodes();
      unsubNodeTarget();
      host.removeEventListener("pointerdown", onPointerDown, true);
      host.removeEventListener("pointerup", onHostPointerUp, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      useView.getState().setControls(null);
      canvas.dispose();
    };
  }, [hostRef, elRef]);
}
