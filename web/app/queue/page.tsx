import type { Metadata } from "next";
import { QueuePage } from "@/components/queue/QueuePage";

export const metadata: Metadata = { title: "Queue · Lasersaur" };

export default function Page() {
  return <QueuePage />;
}
