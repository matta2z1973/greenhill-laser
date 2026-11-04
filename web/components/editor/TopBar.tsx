"use client";

import { useRef, useState } from "react";
import { useJobEdit } from "@/lib/editor/jobEditStore";
import { useEditor } from "@/lib/editor/store";
import { ACCEPTED_EXTENSIONS } from "@/lib/import";
import { Button } from "../ui/Button";
import { Logo } from "../app/AppHeader";
import { UserNav } from "../app/UserNav";
import type { DuplicateJob } from "@/lib/queue";
import { InsertTools } from "./InsertTools";
import { downloadJob, importFiles, queueJob, saveCurrentDesign, updateEditedJob, type DuplicateChoice } from "./actions";

interface Props {
  /** "job" = editing someone's waiting job: Update job instead of Queue job, no design saving. */
  mode?: "design" | "job";
  onErrors(errors: string[]): void;
  onOpen(): void;
  /** Asked when this design is already in the student's queue. */
  onDuplicate(dup: DuplicateJob): Promise<DuplicateChoice>;
}

export function TopBar({ mode = "design", onErrors, onOpen, onDuplicate }: Props) {
  const editingJob = mode === "job";
  // the kiosk's Edit tab: no links away from the editor, no sign-out (it's the laser PC's session)
  const embedded = useJobEdit((s) => !!s.ctx?.embedded);
  const name = useEditor((s) => s.scene.name);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const selCount = useEditor((s) => s.selection.length);
  const preview = useEditor((s) => s.preview);
  const hasObjects = useEditor((s) => s.scene.objects.length > 0);
  const { undo, redo, setName, setPreview, newDesign, groupSelected, ungroupSelected } = useEditor.getState();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"download" | "queue" | null>(null);

  const run = async (kind: "download" | "queue") => {
    setBusy(kind);
    const errors = kind === "download" ? await downloadJob() : editingJob ? await updateEditedJob() : await queueJob(onDuplicate);
    setBusy(null);
    if (errors.length) onErrors(errors);
  };

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b xl:gap-3 border-stone-200 bg-white px-3">
      {!embedded && <Logo textFrom="2xl" />}

      <input
        aria-label="Design name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="w-28 shrink-0 rounded-md xl:w-40 border border-transparent px-2 py-1 text-sm font-medium hover:border-stone-300 focus:border-teal-600 focus:outline-none"
      />

      <div className="flex items-center gap-1 border-l border-stone-200 pl-2 xl:pl-3">
        <Button variant="ghost" icon="undo" label="Undo (Ctrl+Z)" onClick={undo} disabled={!canUndo} />
        <Button variant="ghost" icon="redo" label="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={!canRedo} />
        <Button variant="ghost" icon="group" label="Group (Ctrl+G)" onClick={groupSelected} disabled={selCount < 2 || preview} />
        <Button variant="ghost" icon="ungroup" label="Ungroup (Ctrl+Shift+G)" onClick={ungroupSelected} disabled={selCount < 1 || preview} />
      </div>

      <div className="flex items-center gap-1 border-l border-stone-200 pl-2 xl:pl-3">
        <Button variant="secondary" icon="upload" textFrom="2xl" title="Upload SVG, DXF, AI, PDF, PNG or JPG files" onClick={() => fileRef.current?.click()}>
          Upload
        </Button>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          accept={ACCEPTED_EXTENSIONS.join(",")}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = ""; // allow picking the same file again
            void importFiles(files);
          }}
        />
        {/* Editing a queued job never touches anyone's saved designs. */}
        {!editingJob && (
          <>
            <Button variant="ghost" icon="newDoc" label="New design" onClick={() => (!hasObjects || confirm("Start a new design? Unsaved changes will be lost.")) && newDesign()} />
            <Button variant="ghost" icon="folder" label="My designs" onClick={onOpen} />
            <Button variant="ghost" icon="save" label="Save design (Ctrl+S)" onClick={() => void saveCurrentDesign()} />
          </>
        )}
      </div>

      <div className="flex items-center gap-1 border-l border-stone-200 pl-2 xl:pl-3">
        <InsertTools disabled={preview} />
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1.5 xl:gap-2">
        <Button
          variant={preview ? "primary" : "secondary"}
          icon="eye"
          aria-pressed={preview}
          textFrom="xl"
          onClick={() => setPreview(!preview)}
          title="Show the laser's path in order, with an estimated time"
        >
          {preview ? "Back to editing" : "Preview"}
        </Button>
        <Button variant="secondary" icon="download" textFrom="2xl" onClick={() => void run("download")} disabled={busy !== null} title="Download the machine job as a JSON file">
          {busy === "download" ? "Preparing…" : "Download"}
        </Button>
        <Button variant="primary" icon="send" onClick={() => void run("queue")} disabled={busy !== null}>
          {embedded
            ? busy === "queue" ? "Saving…" : "Save changes"
            : editingJob ? (busy === "queue" ? "Updating…" : "Update job") : busy === "queue" ? "Queueing…" : "Queue job"}
        </Button>
        {!embedded && (
          <div className="border-l border-stone-200 pl-1.5 xl:pl-2">
            <UserNav compact />
          </div>
        )}
      </div>
    </header>
  );
}
