import { beforeEach, describe, expect, it, vi } from "vitest";

// A tiny stand-in for the two tables addTeacher touches.
const db = {
  profiles: [] as { id: string; email: string; role: string }[],
  invites: [] as { email: string; role: string }[],
};

vi.mock("@/lib/supabase/client", () => ({
  getSupabase: () => ({
    from(table: string) {
      if (table === "profiles")
        return {
          select: () => ({ eq: (_c: string, email: string) => Promise.resolve({ data: db.profiles.filter((p) => p.email === email), error: null }) }),
          update: (patch: { role: string }) => ({
            eq: (_c: string, id: string) => ({
              select: () => {
                const p = db.profiles.find((x) => x.id === id);
                if (p) p.role = patch.role;
                return Promise.resolve({ data: p ? [{ id }] : [], error: null });
              },
            }),
          }),
        };
      return {
        upsert: (row: { email: string; role: string }) => {
          db.invites = [...db.invites.filter((i) => i.email !== row.email), row];
          return Promise.resolve({ error: null });
        },
      };
    },
  }),
}));

describe("add a teacher by email", () => {
  beforeEach(() => {
    db.profiles = [
      { id: "s1", email: "sam@greenhill.org", role: "student" },
      { id: "t1", email: "pat@greenhill.org", role: "teacher" },
      { id: "m1", email: "innovation@greenhill.org", role: "machine" },
    ];
    db.invites = [];
  });

  it("promotes someone who has signed in before", async () => {
    const { addTeacher } = await import("@/lib/admin");
    expect(await addTeacher("  Sam@Greenhill.org ")).toBe("promoted");
    expect(db.profiles[0].role).toBe("teacher");
    expect(db.invites).toEqual([]);
  });

  it("invites someone who hasn't, once, in lower case", async () => {
    const { addTeacher } = await import("@/lib/admin");
    expect(await addTeacher("New.Teacher@greenhill.org")).toBe("invited");
    expect(await addTeacher("new.teacher@greenhill.org")).toBe("invited");
    expect(db.invites).toEqual([{ email: "new.teacher@greenhill.org", role: "teacher" }]);
  });

  it("says when they already are one, and refuses other domains and the laser account", async () => {
    const { addTeacher } = await import("@/lib/admin");
    expect(await addTeacher("pat@greenhill.org")).toBe("already");
    await expect(addTeacher("pat@gmail.com")).rejects.toThrow("@greenhill.org");
    await expect(addTeacher("innovation@greenhill.org")).rejects.toThrow("laser PC");
    expect(db.profiles[2].role).toBe("machine");
  });
});
