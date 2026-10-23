import type { Metadata } from "next";
import { QueuePage } from "@/components/queue/QueuePage";

export const metadata: Metadata = { title: "Queue · Greenhill Laser" };

export default function Page() {
  return <QueuePage />;
}
