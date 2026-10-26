import type { Metadata } from "next";
import { EditJobPage } from "@/components/edit/EditJobPage";

export const metadata: Metadata = { title: "Edit job · Lasersaur" };

export default function Page() {
  return <EditJobPage />;
}
