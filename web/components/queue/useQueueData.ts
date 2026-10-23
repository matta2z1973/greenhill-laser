"use client";

import { useCallback, useEffect, useState } from "react";
import { getMachine, listMyRecentJobs, listQueue, subscribeQueue } from "@/lib/queue";
import type { MachineView, QueueJob } from "@/lib/queueModel";

/** Machine status + queue + my recent jobs, kept live (Realtime, with polling fallback). */
export function useQueueData() {
  const [machine, setMachine] = useState<MachineView | null>(null);
  const [queue, setQueue] = useState<QueueJob[] | null>(null);
  const [mine, setMine] = useState<QueueJob[] | null>(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    try {
      const [q, m] = await Promise.all([listQueue(), listMyRecentJobs()]);
      setQueue(q);
      setMine(m);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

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

  return { machine, queue, mine, live, error, refresh: loadJobs };
}
