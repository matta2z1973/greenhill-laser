"use client";

import { useEffect, useState } from "react";
import { useEditor } from "@/lib/editor/store";
import { deleteDesign, listDesigns, loadDesign, renameDesign, type DesignSummary } from "@/lib/storage";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

/** "My designs": open, rename, delete. */
export function OpenDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const [designs, setDesigns] = useState<DesignSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = () =>
    listDesigns().then(
      (d) => {
        setDesigns(d);
        setError(null);
      },
      (e: Error) => setError(e.message),
    );

  useEffect(() => {
    if (!open) return;
    let alive = true;
    listDesigns().then(
      (d) => alive && setDesigns(d),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [open]);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const openOne = (d: DesignSummary) =>
    run(d.id, async () => {
      const { scene, loadScene } = useEditor.getState();
      if (scene.objects.length && scene.id !== d.id && !confirm("Open this design? Anything you haven't saved on the bed will be replaced.")) return;
      loadScene(await loadDesign(d.id));
      onClose();
    });

  return (
    <Dialog open={open} title="My designs" onClose={onClose}>
      {error && <p className="mb-3 rounded-lg bg-red-50 p-2 text-sm text-red-800">{error}</p>}
      {!designs ? (
        <p className="text-sm text-stone-500">{error ? "" : "Loading…"}</p>
      ) : designs.length === 0 ? (
        <p className="text-sm text-stone-500">No saved designs yet. Use the Save button (or Ctrl+S) to keep a design.</p>
      ) : (
        <ul className="divide-y divide-stone-200">
          {designs.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-2">
              <div className="h-12 w-[72px] shrink-0 overflow-hidden rounded-md border border-stone-200 bg-white">
                {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL */}
                {d.thumbnailUrl && <img src={d.thumbnailUrl} alt="" className="h-full w-full object-contain" />}
              </div>
              <div className="min-w-0 flex-1">
                {renaming?.id === d.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(d.id, async () => {
                        await renameDesign(d.id, renaming.name);
                        if (useEditor.getState().scene.id === d.id) useEditor.getState().setName(renaming.name.trim());
                        setRenaming(null);
                        await refresh();
                      });
                    }}
                  >
                    <input
                      autoFocus
                      aria-label="New name"
                      value={renaming.name}
                      onChange={(e) => setRenaming({ id: d.id, name: e.target.value })}
                      onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setRenaming(null))}
                      className="w-full rounded-md border border-stone-300 px-2 py-1 text-sm"
                    />
                  </form>
                ) : (
                  <p className="truncate text-sm font-medium">{d.name}</p>
                )}
                <p className="text-xs text-stone-500">
                  {d.objectCount} item{d.objectCount === 1 ? "" : "s"} · {d.updatedAt ? new Date(d.updatedAt).toLocaleString() : ""}
                </p>
              </div>
              <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => void openOne(d)}>
                {busy === d.id ? "…" : "Open"}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setRenaming({ id: d.id, name: d.name })}>
                Rename
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="trash"
                label={`Delete ${d.name}`}
                disabled={busy !== null}
                onClick={() => {
                  if (!confirm(`Delete "${d.name}"? This can't be undone.`)) return;
                  void run(d.id, async () => {
                    await deleteDesign(d.id);
                    await refresh();
                  });
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
