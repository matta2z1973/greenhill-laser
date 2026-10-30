"use client";

import { useRef, useState, type DragEvent } from "react";
import { useEditor } from "@/lib/editor/store";
import { useView } from "@/lib/editor/viewStore";
import { ACCEPTED_EXTENSIONS } from "@/lib/import";
import { Icon } from "../ui/Icon";
import type { DuplicateJob } from "@/lib/queue";
import { importFiles, type DuplicateChoice } from "./actions";
import { ArrangePanel } from "./ArrangePanel";
import { CanvasMenu } from "./CanvasMenu";
import { CanvasStage } from "./canvas/CanvasStage";
import { DesignDialogs } from "./DesignDialogs";
import { DuplicateJobDialog } from "./DuplicateJobDialog";
import { DxfUnitsBox } from "./DxfUnitsBox";
import { EmptyState } from "./EmptyState";
import { GroupBanner } from "./GroupBanner";
import { NodeEditBanner } from "./NodeEditBanner";
import { JobEditBanner } from "./JobEditBanner";
import { ErrorsDialog } from "./ErrorsDialog";
import { useDraftAndMaterials, usePreviewBuilder, useShortcuts } from "./hooks";
import { MaterialPicker } from "./MaterialPicker";
import { OpenDialog } from "./OpenDialog";
import { PreviewPanel } from "./PreviewPanel";
import { SheetPanel } from "./SheetPanel";
import { SidePanel } from "./SidePanel";
import { StatusBar } from "./StatusBar";
import { StepsPanel } from "./steps/StepsPanel";
import { Toasts } from "./Toasts";
import { TopBar } from "./TopBar";

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

/** "design": normal editing. "job": editing someone's waiting job (/edit) — no local draft, Update job instead of Queue job. */
export default function Editor({ mode = "design" }: { mode?: "design" | "job" }) {
  useShortcuts();
  usePreviewBuilder();
  useDraftAndMaterials(mode);

  const empty = useEditor((s) => s.scene.objects.length === 0);
  const preview = useEditor((s) => s.preview);
  const [errors, setErrors] = useState<string[]>([]);
  const [openDialog, setOpenDialog] = useState(false);
  const [duplicate, setDuplicate] = useState<{ dup: DuplicateJob; answer(c: DuplicateChoice): void } | null>(null);
  const askDuplicate = (dup: DuplicateJob) =>
    new Promise<DuplicateChoice>((resolve) =>
      setDuplicate({
        dup,
        answer: (c) => {
          setDuplicate(null);
          resolve(c);
        },
      }),
    );
  const [dragging, setDragging] = useState(false);
  const pickerRef = useRef<HTMLInputElement>(null);

  return (
    <div
      className="flex h-dvh flex-col bg-stone-100 text-stone-900"
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(false);
        const at = useView.getState().controls?.clientToBed(e.clientX, e.clientY) ?? null;
        void importFiles(Array.from(e.dataTransfer.files), at);
      }}
    >
      <TopBar mode={mode} onErrors={setErrors} onOpen={() => setOpenDialog(true)} onDuplicate={askDuplicate} />
      {mode === "job" && <JobEditBanner />}

      <div className="flex min-h-0 flex-1">
        <SidePanel side="left" title="Steps" widthClass="w-80" className="flex flex-col">
          <MaterialPicker />
          <StepsPanel />
        </SidePanel>

        <main className="relative min-w-0 flex-1">
          <CanvasStage />
          {empty && <EmptyState onUpload={() => pickerRef.current?.click()} />}
          <StatusBar />
          {!preview && <GroupBanner />}
          {!preview && <NodeEditBanner />}
          {!preview && <DxfUnitsBox />}
          {preview && (
            <div className="pointer-events-none absolute left-1/2 top-8 -translate-x-1/2 rounded-full bg-stone-900/80 px-4 py-1.5 text-xs font-medium text-white">
              Preview — numbers show the order the laser works in
            </div>
          )}
          {dragging && (
            <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-2xl border-4 border-dashed border-teal-600 bg-teal-50/70">
              <p className="flex items-center gap-2 text-lg font-semibold text-teal-900">
                <Icon name="upload" className="h-6 w-6" /> Drop to add to the bed
              </p>
            </div>
          )}
        </main>

        <SidePanel side="right" title={preview ? "Preview" : "Arrange"} widthClass="w-72">
          {/* scroll inside, so the edge tab stays put */}
          <div className="h-full overflow-y-auto">
            {preview ? (
              <PreviewPanel />
            ) : (
              <>
                <SheetPanel />
                <ArrangePanel />
              </>
            )}
          </div>
        </SidePanel>
      </div>

      <input
        ref={pickerRef}
        type="file"
        multiple
        hidden
        accept={ACCEPTED_EXTENSIONS.join(",")}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void importFiles(files);
        }}
      />
      <CanvasMenu />
      <DesignDialogs />
      <Toasts />
      <ErrorsDialog errors={errors} onClose={() => setErrors([])} />
      <OpenDialog open={openDialog} onClose={() => setOpenDialog(false)} />
      <DuplicateJobDialog dup={duplicate?.dup ?? null} onAnswer={(c) => duplicate?.answer(c)} />
    </div>
  );
}
