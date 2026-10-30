"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { moveQueuedJob } from "@/lib/queue";
import { dropIndex } from "@/lib/operations";
import {
  ARCHIVE_PRESETS,
  applyWaitingOrder,
  canMove,
  moveItem,
  moveTarget,
  needsApproval,
  sortQueue,
  type ArchiveRange,
  type QueueJob,
} from "@/lib/queueModel";
import { isTeacher, useSession } from "@/lib/sessionStore";
import { AppHeader } from "../app/AppHeader";
import { Icon } from "../ui/Icon";
import { JobRow, type ReorderControls } from "./JobRow";
import { MachineCard } from "./MachineCard";
import { useQueueData } from "./useQueueData";

interface Drag {
  from: number;
  to: number;
  startY: number;
  dy: number;
  /** Midpoints of the waiting tiles and the dragged tile's height, measured at drag start. */
  mids: number[];
  height: number;
}

const GAP = 8; // matches space-y-2

export function QueuePage() {
  const [range, setRange] = useState<ArchiveRange>({ days: 1 });
  const [onlyMine, setOnlyMine] = useState(false);
  const { machine, queue, archive, thumbs, live, error, refresh } = useQueueData(range);
  const profile = useSession((s) => s.profile);
  const load = useSession((s) => s.load);
  useEffect(() => {
    void load();
  }, [load]);
  const viewer = profile ? { id: profile.id, isTeacher: isTeacher(profile), role: profile.role } : null;
  // Teachers reorder waiting jobs; the new order shows at once and the server confirms it.
  const [pendingOrder, setPendingOrder] = useState<string[] | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const listRef = useRef<HTMLOListElement>(null);
  const active = queue ? applyWaitingOrder(sortQueue(queue), pendingOrder) : null;
  const waiting = active?.filter((j) => canMove(j, viewer)) ?? [];

  const move = async (from: number, to: number) => {
    const ids = waiting.map((j) => j.id);
    const target = moveTarget(ids, from, to);
    if (!target) return;
    const next = moveItem(ids, from, to);
    setPendingOrder(next);
    setMoveError(null);
    setAnnounce(`${waiting[from].name} moved to place ${next.indexOf(target.jobId) + 1} of ${ids.length} waiting.`);
    try {
      await moveQueuedJob(target.jobId, target.beforeId);
      await refresh();
    } catch (e) {
      setMoveError(e instanceof Error ? e.message : String(e));
    } finally {
      setPendingOrder(null);
    }
  };

  const moveByKey = (i: number, d: -1 | 1) => {
    const id = waiting[i]?.id;
    void move(i, i + d);
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-movable="${id}"] button`)?.focus());
  };

  const startDrag = (i: number, e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const tiles = Array.from(listRef.current?.querySelectorAll("[data-movable]") ?? []).map((el) => el.getBoundingClientRect());
    if (!tiles[i]) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ from: i, to: i, startY: e.clientY, dy: 0, mids: tiles.map((r) => r.top + r.height / 2), height: tiles[i].height });
  };
  const moveDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (drag) setDrag({ ...drag, dy: e.clientY - drag.startY, to: dropIndex(drag.mids, drag.from, e.clientY) });
  };
  const endDrag = () => {
    if (drag && drag.to !== drag.from) void move(drag.from, drag.to);
    setDrag(null);
  };
  /** How far each waiting tile shifts while another is dragged over it (makes room smoothly). */
  const offset = (i: number) => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    const step = drag.height + GAP;
    if (drag.from < drag.to && i > drag.from && i <= drag.to) return -step;
    if (drag.from > drag.to && i >= drag.to && i < drag.from) return step;
    return 0;
  };
  const reorderFor = (j: QueueJob): ReorderControls | undefined => {
    const i = waiting.indexOf(j);
    if (i < 0 || waiting.length < 2) return undefined;
    return {
      index: i,
      count: waiting.length,
      dragging: drag?.from === i,
      offset: offset(i),
      animate: !!drag && drag.from !== i,
      onGripDown: (e) => startDrag(i, e),
      onGripMove: moveDrag,
      onGripUp: endDrag,
      onGripCancel: () => setDrag(null),
      onMove: (d) => moveByKey(i, d),
    };
  };
  const finished = archive && onlyMine && viewer ? archive.filter((j) => j.ownerId === viewer.id) : archive;
  const thumb = (j: QueueJob) => (j.thumbnailPath ? (thumbs[j.thumbnailPath] ?? null) : null);

  return (
    <div className="flex h-dvh flex-col bg-stone-100 text-stone-900">
      <AppHeader title="Laser queue" />
      <main className="mx-auto w-full max-w-3xl flex-1 space-y-6 overflow-y-auto p-4 sm:p-6">
        <p className="flex gap-2 rounded-xl bg-white p-3 text-sm ring-1 ring-stone-200">
          <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
          Jobs only start at the laser. When it&apos;s your turn, check your material is in place, close the lid, and press <b>Start</b> on the machine.
        </p>

        <MachineCard machine={machine} />

        {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}

        <section>
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="text-base font-semibold">Queue</h2>
            <span className="text-xs text-stone-500">{live ? "● Live" : "Updating every few seconds"}</span>
          </div>
          {!active ? (
            <p className="text-sm text-stone-500">Loading…</p>
          ) : active.length === 0 ? (
            <p className="rounded-xl bg-white p-4 text-sm text-stone-500 ring-1 ring-stone-200">Nothing waiting. Queue a design from the editor.</p>
          ) : (
            <ol ref={listRef} className="space-y-2">
              {active.map((j, i) => (
                <JobRow
                  key={j.id}
                  job={j}
                  position={i + 1}
                  viewer={viewer}
                  thumbUrl={thumb(j)}
                  needsApproval={needsApproval(j, machine)}
                  approved={!!machine?.requireApproval && !!j.approvedAt}
                  reorder={reorderFor(j)}
                  onChanged={() => void refresh()}
                />
              ))}
            </ol>
          )}
          {moveError && <p className="mt-2 rounded-lg bg-red-50 p-2 text-sm text-red-800">{moveError}</p>}
          {viewer?.isTeacher && waiting.length > 1 && (
            <p className="mt-2 text-xs text-stone-500">Teachers: drag a waiting job by its grip, or use the arrows, to change the order.</p>
          )}
          {machine?.requireApproval && (
            <p className="mt-2 text-xs text-stone-500">
              Students&apos; jobs need a teacher&apos;s approval before they can be started at the laser.
            </p>
          )}
          <p className="sr-only" aria-live="polite">
            {announce}
          </p>
        </section>

        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Archive</h2>
            <div className="flex flex-wrap items-center gap-1.5 text-sm" role="group" aria-label="Show finished jobs from">
              {ARCHIVE_PRESETS.map((p) => {
                const on = "days" in range && range.days === p.days;
                return (
                  <button
                    key={p.days}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setRange({ days: p.days })}
                    className={`rounded-full px-3 py-1 font-medium ring-1 ${on ? "bg-teal-700 text-white ring-teal-700" : "bg-white text-stone-700 ring-stone-200 hover:bg-stone-50"}`}
                  >
                    {p.label}
                  </button>
                );
              })}
              <input
                type="date"
                aria-label="Pick a date"
                value={"date" in range ? range.date : ""}
                onChange={(e) => e.target.value && setRange({ date: e.target.value })}
                className={`rounded-full px-3 py-1 ring-1 ${"date" in range ? "bg-teal-700 text-white ring-teal-700" : "bg-white ring-stone-200"}`}
              />
              <label className="ml-1 flex items-center gap-1.5 text-stone-600">
                <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} className="accent-teal-700" />
                Only mine
              </label>
            </div>
          </div>
          {!finished ? (
            <p className="text-sm text-stone-500">Loading…</p>
          ) : finished.length === 0 ? (
            <p className="rounded-xl bg-white p-4 text-sm text-stone-500 ring-1 ring-stone-200">No finished jobs in this period.</p>
          ) : (
            <ul className="space-y-2">
              {finished.map((j) => (
                <JobRow key={j.id} job={j} archived viewer={viewer} thumbUrl={thumb(j)} onChanged={() => void refresh()} />
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-stone-500">Swipe one of your jobs left to delete it.</p>
        </section>
      </main>
    </div>
  );
}
