"use client";

import { useEffect } from "react";
import { usePreview } from "@/lib/editor/previewStore";
import { currentLevel, selectedObjects, useEditor } from "@/lib/editor/store";
import { deleteNode, refit } from "@/lib/editor/nodeEdit";
import { useView } from "@/lib/editor/viewStore";
import { nudge } from "@/lib/editor/transformOps";
import { estimateJob } from "@/lib/job";
import { loadImage } from "@/lib/job/bakeImage";
import { currentProfile, useBed } from "@/lib/editor/bedStore";
import { getBedSize } from "@/lib/queue";
import { getMaterials } from "@/lib/materials";
import { loadDraft, saveDraft } from "@/lib/storage";
import { prepareJob, saveCurrentDesign } from "./actions";

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

/** Keyboard shortcuts: nudge, delete, duplicate, group, stacking order, undo/redo, select all, save. */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || document.querySelector("dialog[open]")) return;
      const s = useEditor.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        s.redo();
      } else if (mod && key === "s") {
        e.preventDefault();
        void saveCurrentDesign();
      } else if (s.preview) {
        return; // the rest edit the design, which is locked during preview
      } else if (mod && key === "d") {
        e.preventDefault();
        s.duplicateSelected();
      } else if (mod && key === "g") {
        e.preventDefault();
        if (e.shiftKey) s.ungroupSelected();
        else s.groupSelected();
      } else if (mod && (e.code === "BracketRight" || e.code === "BracketLeft")) {
        // Ctrl+] forward, Ctrl+[ backward; with Shift: to the front / back
        e.preventDefault();
        const up = e.code === "BracketRight";
        s.restackSelected(e.shiftKey ? (up ? "front" : "back") : up ? "forward" : "backward");
      } else if (mod && key === "a") {
        e.preventDefault();
        s.selectAll();
      } else if ((e.key === "Delete" || e.key === "Backspace") && useView.getState().nodeEdit) {
        // Point editing: remove the selected point, never the whole shape by accident.
        e.preventDefault();
        const ne = useView.getState().nodeEdit!;
        const obj = currentLevel(s).children.find((c) => c.id === ne.id);
        if (ne.sel && obj?.kind === "vector") {
          const next = deleteNode(obj, ne.sel);
          s.replaceObject(obj.id, next.shapes.length ? refit(next) : next);
          useView.getState().setNodeEdit(next.shapes.length ? { ...ne, sel: null, draft: null } : null);
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (s.selection.length) {
          e.preventDefault();
          s.deleteSelected();
        }
      } else if (e.key === "Escape") {
        // Drop a half-chosen tool first, then leave a group being edited, then clear the selection.
        if (useView.getState().nodeEdit) useView.getState().setNodeEdit(null);
        else if (useView.getState().tool !== "select") useView.getState().setTool("select");
        else if (s.focus.length) s.exitGroup();
        else s.setSelection([]);
      } else if (e.key.startsWith("Arrow") && s.selection.length) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        // Holding an arrow key = one undo step.
        s.updateMatrices(nudge(selectedObjects(s), dx, dy), "nudge");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** While Preview is on, (re)build the job whenever the design or steps change. */
export function usePreviewBuilder() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let version = 0;
    const rebuild = () => {
      clearTimeout(timer);
      const { preview } = useEditor.getState();
      if (!preview) return usePreview.getState().set(null);
      usePreview.getState().setBuilding(true);
      const mine = ++version;
      timer = setTimeout(async () => {
        const { job, errors } = await prepareJob();
        if (mine !== version) return; // a newer build started
        if (!job) return usePreview.getState().set(null);
        const est = estimateJob(job, currentProfile());
        const images = new Map<string, HTMLImageElement>();
        for (const p of job.passes)
          if (p.type === "engrave-image") for (const img of p.images) images.set(img.data, await loadImage(img.data).catch(() => new Image()));
        if (mine !== version) return;
        usePreview.getState().set({ job, errors, passes: est.passes, totalSeconds: est.totalSeconds, images });
      }, 150);
    };
    const unsub = useEditor.subscribe((s, p) => {
      if (s.preview !== p.preview || (s.preview && s.scene !== p.scene)) rebuild();
    });
    return () => {
      unsub();
      clearTimeout(timer);
    };
  }, []);
}

/**
 * Load material presets and the measured bed size. In normal mode also restore the autosaved
 * draft and keep autosaving it; when editing someone's queued job ("job" mode) the local draft is
 * neither loaded nor overwritten.
 */
export function useDraftAndMaterials(mode: "design" | "job" = "design") {
  useEffect(() => {
    let alive = true;
    // Bed size measured at the kiosk; the built-in size stays if it can't be read.
    void getBedSize().then((bed) => alive && useBed.getState().setBed(bed), () => undefined);
    void getMaterials().then(({ materials, fallback }) => {
      if (!alive) return;
      useEditor.getState().setMaterials(materials);
      if (fallback) useEditor.getState().toast("info", "Couldn't load the latest material settings, so built-in ones are being used.");
    });
    if (mode === "job") return () => {
      alive = false;
    };
    const draft = loadDraft();
    if (draft) useEditor.getState().loadScene(draft);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = useEditor.subscribe((s, p) => {
      if (s.scene === p.scene) return;
      clearTimeout(timer);
      timer = setTimeout(() => saveDraft(useEditor.getState().scene), 800);
    });
    return () => {
      alive = false;
      unsub();
      clearTimeout(timer);
    };
  }, [mode]);
}
