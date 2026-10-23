import type { Metadata } from "next";
import { AdminPage } from "@/components/admin/AdminPage";

export const metadata: Metadata = { title: "Teacher area · Greenhill Laser" };

export default function Page() {
  return <AdminPage />;
}
