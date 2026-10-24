"use client";

import { useCallback, useEffect, useState } from "react";
import { getMachine, listArchive, listQueue, subscribeQueue, thumbnailUrls } from "@/lib/queue";
import type { ArchiveRange, MachineView, QueueJob } from "@/lib/queueModel";

/** Machine status + queue + archive (finished jobs in `range`), kept live (Realtime, with polling fallback). */
export function useQueueData(range: ArchiveRange) {
  const [machine, setMachine] = useState<MachineView | null>(null);
  const [queue, setQueue] = useState<QueueJob[] | null>(null);
  const [archive, setArchive] = useState<QueueJob[] | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rangeKey = JSON.stringify(range);

  const loadJobs = useCallback(async () => {
    try {
      const [q, a] = await Promise.all([listQueue(), listArchive(JSON.parse(rangeKey) as ArchiveRange)]);
      setQueue(q);
      setArchive(a);
      setError(null);
      const paths = [...q, ...a].map((j) => j.thumbnailPath).filter((p): p is string => !!p);
      if (paths.length) setThumbs(await thumbnailUrls(paths).catch(() => ({})));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [rangeKey]);

  const loadMachine = useCallback(async () => {
    try {
      setMachine(await getMachine());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    // subscribeQueue loads immediately, then on every change (Realtime) or poll.
    return subscribeQueue({ onJobs: () => void loadJobs(), onMachine: () => void loadMachine(), onLive: setLive });
  }, [loadJobs, loadMachine]);

  return { machine, queue, archive, thumbs, live, error, refresh: loadJobs };
}
