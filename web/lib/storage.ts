/**
 * Design (scene) persistence. The ONLY module that knows where designs are saved.
 * - Metadata row in `designs`; the scene JSON (which can embed photos) in Storage bucket
 *   `designs` at `<uid>/<design id>.json`, plus an optional `<uid>/<design id>.png` thumbnail.
 * - A local auto-draft in localStorage as a crash guard.
 */
import { materialUuid } from "./materials";
import type { Scene } from "./scene";
import { getSupabase, requireUserId } from "./supabase/client";

const BUCKET = "designs";
const DRAFT_KEY = "greenhill-laser:draft";

export interface DesignSummary {
  id: string;
  name: string;
  updatedAt: string;
  objectCount: number;
  /** Short-lived signed URL for the thumbnail, if there is one. */
  thumbnailUrl: string | null;
}

export function isScene(v: unknown): v is Scene {
  const s = v as Scene;
  return !!s && s.format === "greenhill-scene" && s.version === 1 && Array.isArray(s.objects);
}

// ---- pure helpers (unit-tested) -------------------------------------------------------------

export const designPaths = (uid: string, id: string) => ({ scene: `${uid}/${id}.json`, thumbnail: `${uid}/${id}.png` });

/** The `designs` row for a scene. The scene itself is in Storage, so `scene` stays null. */
export function designRow(scene: Scene, uid: string, materialId: string | null, hasThumbnail: boolean, now = new Date()) {
  const paths = designPaths(uid, scene.id);
  return {
    id: scene.id,
    owner_id: uid,
    name: scene.name.trim() || "Untitled design",
    material_id: materialId,
    object_count: scene.objects.length,
    scene_path: paths.scene,
    thumbnail_path: hasThumbnail ? paths.thumbnail : null,
    updated_at: now.toISOString(),
  };
}

const friendly = (message: string, fallback: string) => {
  if (/row-level security|permission|42501/i.test(message)) return "You don't have permission to change that design.";
  if (/payload too large|exceeded the maximum|413/i.test(message)) return "This design is too big to save (large photos take a lot of space). Try smaller images.";
  if (/fetch|network/i.test(message)) return "We couldn't reach the server. Check your connection and try again.";
  return `${fallback} (${message})`;
};

// ---- database + storage ---------------------------------------------------------------------

export async function saveDesign(scene: Scene, thumbnail?: Blob | null): Promise<Scene> {
  const sb = getSupabase();
  const uid = await requireUserId();
  const saved: Scene = { ...scene, updatedAt: new Date().toISOString() };
  const paths = designPaths(uid, scene.id);

  const up = await sb.storage.from(BUCKET).upload(paths.scene, new Blob([JSON.stringify(saved)], { type: "application/json" }), {
    upsert: true,
    contentType: "application/json",
  });
  if (up.error) throw new Error(friendly(up.error.message, "The design couldn't be saved."));

  let hasThumb = false;
  if (thumbnail) {
    const t = await sb.storage.from(BUCKET).upload(paths.thumbnail, thumbnail, { upsert: true, contentType: "image/png" });
    hasThumb = !t.error; // a missing thumbnail is fine
  }

  const row = designRow(saved, uid, await materialUuid(scene.materialId).catch(() => null), hasThumb);
  const { error } = await sb.from("designs").upsert(row);
  if (error) throw new Error(friendly(error.message, "The design couldn't be saved."));
  return saved;
}

/** "My designs", newest first. */
export async function listDesigns(): Promise<DesignSummary[]> {
  const sb = getSupabase();
  const uid = await requireUserId();
  const { data, error } = await sb
    .from("designs")
    .select("id, name, updated_at, object_count, thumbnail_path")
    .eq("owner_id", uid)
    .order("updated_at", { ascending: false });
  if (error) throw new Error(friendly(error.message, "Your designs couldn't be loaded."));
  const rows = data ?? [];
  const thumbPaths = rows.map((r) => r.thumbnail_path).filter((p): p is string => !!p);
  const urls = new Map<string, string>();
  if (thumbPaths.length) {
    const signed = await sb.storage.from(BUCKET).createSignedUrls(thumbPaths, 3600);
    for (const s of signed.data ?? []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl);
  }
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    updatedAt: r.updated_at,
    objectCount: r.object_count ?? 0,
    thumbnailUrl: r.thumbnail_path ? urls.get(r.thumbnail_path) ?? null : null,
  }));
}

export async function loadDesign(id: string): Promise<Scene> {
  const sb = getSupabase();
  const { data: row, error } = await sb.from("designs").select("name, scene_path").eq("id", id).maybeSingle();
  if (error || !row?.scene_path) throw new Error("That design couldn't be found.");
  const file = await sb.storage.from(BUCKET).download(row.scene_path);
  if (file.error || !file.data) throw new Error("That design's file couldn't be downloaded.");
  const scene = JSON.parse(await file.data.text());
  if (!isScene(scene)) throw new Error("That design file is damaged.");
  // The row is the source of truth for the name (renames don't rewrite the file).
  return { ...scene, name: row.name };
}

export async function renameDesign(id: string, name: string): Promise<void> {
  const clean = name.trim();
  if (!clean) throw new Error("Give the design a name.");
  const { error } = await getSupabase().from("designs").update({ name: clean, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(friendly(error.message, "The design couldn't be renamed."));
}

/** Delete the row, then its files (an orphaned file is harmless; a row without a file isn't). */
export async function deleteDesign(id: string): Promise<void> {
  const sb = getSupabase();
  const { data: row } = await sb.from("designs").select("scene_path, thumbnail_path").eq("id", id).maybeSingle();
  const { error } = await sb.from("designs").delete().eq("id", id);
  if (error) throw new Error(friendly(error.message, "The design couldn't be deleted."));
  const files = [row?.scene_path, row?.thumbnail_path].filter((p): p is string => !!p);
  if (files.length) await sb.storage.from(BUCKET).remove(files);
}

/** True if this scene has been saved to the database (jobs may only reference saved designs). */
export async function designExists(id: string): Promise<boolean> {
  const { data } = await getSupabase().from("designs").select("id").eq("id", id).maybeSingle();
  return !!data;
}

// ---- local crash-guard draft ----------------------------------------------------------------

/** Autosaved work-in-progress, restored on reload. Failures are ignored (best-effort). */
export function saveDraft(scene: Scene): void {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(scene));
  } catch {
    /* quota: skip autosave */
  }
}

export function loadDraft(): Scene | null {
  try {
    const v = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null");
    return isScene(v) ? v : null;
  } catch {
    return null;
  }
}

/** Parse a scene from a file the user picked. */
export function parseSceneJson(text: string): Scene {
  const v = JSON.parse(text);
  if (!isScene(v)) throw new Error("That file isn't a saved Greenhill Laser design.");
  return v;
}
