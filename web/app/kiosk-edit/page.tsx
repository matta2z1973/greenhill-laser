import type { Metadata } from "next";
import { KioskEditPage } from "@/components/edit/KioskEditPage";

export const metadata: Metadata = { title: "Edit job · Lasersaur" };

export default function Page() {
  return <KioskEditPage />;
}
