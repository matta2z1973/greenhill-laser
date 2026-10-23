import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/LoginForm";

export const metadata: Metadata = { title: "Sign in · Greenhill Laser" };

export default function LoginPage() {
  return (
    <main className="grid h-dvh place-items-center bg-stone-100 p-4">
      <LoginForm />
    </main>
  );
}
