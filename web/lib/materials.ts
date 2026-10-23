/**
 * Material presets. Live in the `materials` table (teachers edit them on /admin); the built-in
 * list below is the seed data and the fallback when the database can't be reached.
 *
 * Numbers are starting points for a ~100 W CO₂ Lasersaur; teachers should tune them.
 */
import { getSupabase } from "./supabase/client";

export interface CutSettings {
  speed: number; // mm/min
  power: number; // %
  passes: number;
}

export interface EngraveSettings {
  speed: number;
  power: number;
  passes: number;
  pxsize: number; // mm between raster lines
}

export interface Material {
  /** The slug (e.g. "plywood-3mm") — what scenes store. */
  id: string;
  name: string;
  /** Thickness in mm (informational). */
  thickness: number;
  cut: CutSettings;
  score: CutSettings;
  /** Filled vector shapes. */
  engrave: EngraveSettings;
  /** Bitmaps / photos. */
  image: EngraveSettings;
  /** Database uuid (jobs/designs reference it). Absent for built-in fallbacks. */
  dbId?: string;
  active?: boolean;
  sortOrder?: number;
}

/** Built-in presets: the seed data, and the fallback if the database can't be reached. */
export const BUILTIN_MATERIALS: Material[] = [
  {
    id: "plywood-3mm",
    name: "Plywood, 3 mm (1/8″)",
    thickness: 3,
    cut: { speed: 900, power: 90, passes: 1 },
    score: { speed: 3000, power: 20, passes: 1 },
    engrave: { speed: 6000, power: 30, passes: 1, pxsize: 0.2 },
    image: { speed: 6000, power: 35, passes: 1, pxsize: 0.15 },
  },
  {
    id: "plywood-6mm",
    name: "Plywood, 6 mm (1/4″)",
    thickness: 6,
    cut: { speed: 450, power: 100, passes: 1 },
    score: { speed: 3000, power: 20, passes: 1 },
    engrave: { speed: 6000, power: 30, passes: 1, pxsize: 0.2 },
    image: { speed: 6000, power: 35, passes: 1, pxsize: 0.15 },
  },
  {
    id: "mdf-3mm",
    name: "MDF, 3 mm",
    thickness: 3,
    cut: { speed: 700, power: 95, passes: 1 },
    score: { speed: 3000, power: 20, passes: 1 },
    engrave: { speed: 6000, power: 35, passes: 1, pxsize: 0.2 },
    image: { speed: 6000, power: 40, passes: 1, pxsize: 0.15 },
  },
  {
    id: "acrylic-3mm",
    name: "Acrylic, 3 mm (cast)",
    thickness: 3,
    cut: { speed: 600, power: 80, passes: 1 },
    score: { speed: 3000, power: 15, passes: 1 },
    engrave: { speed: 6000, power: 25, passes: 1, pxsize: 0.15 },
    image: { speed: 6000, power: 25, passes: 1, pxsize: 0.1 },
  },
  {
    id: "acrylic-6mm",
    name: "Acrylic, 6 mm (cast)",
    thickness: 6,
    cut: { speed: 300, power: 95, passes: 1 },
    score: { speed: 3000, power: 15, passes: 1 },
    engrave: { speed: 6000, power: 25, passes: 1, pxsize: 0.15 },
    image: { speed: 6000, power: 25, passes: 1, pxsize: 0.1 },
  },
  {
    id: "cardstock",
    name: "Cardstock",
    thickness: 0.3,
    cut: { speed: 3000, power: 25, passes: 1 },
    score: { speed: 6000, power: 8, passes: 1 },
    engrave: { speed: 8000, power: 12, passes: 1, pxsize: 0.2 },
    image: { speed: 8000, power: 12, passes: 1, pxsize: 0.2 },
  },
  {
    id: "cardboard",
    name: "Corrugated cardboard",
    thickness: 4,
    cut: { speed: 2000, power: 45, passes: 1 },
    score: { speed: 5000, power: 12, passes: 1 },
    engrave: { speed: 8000, power: 15, passes: 1, pxsize: 0.25 },
    image: { speed: 8000, power: 15, passes: 1, pxsize: 0.25 },
  },
];

export const DEFAULT_MATERIAL_ID = "plywood-3mm";

/** Synchronous lookup in an already-loaded list (falls back to the default material). */
export function getMaterial(id: string | undefined, list: Material[] = BUILTIN_MATERIALS): Material {
  return list.find((m) => m.id === id) ?? list.find((m) => m.id === DEFAULT_MATERIAL_ID) ?? list[0] ?? BUILTIN_MATERIALS[0];
}

// ---- database row mapping (pure) ------------------------------------------------------------

/** A `public.materials` row as PostgREST returns it. */
export interface MaterialRow {
  id: string;
  slug: string;
  name: string;
  thickness_mm: number | string | null;
  settings: unknown;
  active: boolean;
  sort_order: number;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

function cutFrom(v: unknown): CutSettings | null {
  const o = v as Record<string, unknown> | null;
  const speed = num(o?.speed);
  const power = num(o?.power);
  if (speed == null || power == null) return null;
  return { speed, power, passes: num(o?.passes) ?? 1 };
}

function engraveFrom(v: unknown, fallbackPx = 0.2): EngraveSettings | null {
  const c = cutFrom(v);
  if (!c) return null;
  return { ...c, pxsize: num((v as Record<string, unknown>).pxsize) ?? fallbackPx };
}

/** Row → Material. Returns null if the settings JSON is unusable (one bad row can't break the editor). */
export function materialFromRow(row: MaterialRow): Material | null {
  const s = (row.settings ?? {}) as Record<string, unknown>;
  const cut = cutFrom(s.cut);
  const score = cutFrom(s.score);
  const engrave = engraveFrom(s.engrave);
  if (!row.slug || !cut || !score || !engrave) return null;
  return {
    id: row.slug,
    dbId: row.id,
    name: row.name,
    thickness: num(row.thickness_mm) ?? 0,
    cut,
    score,
    engrave,
    // Older rows had no separate photo settings: reuse the vector engrave ones.
    image: engraveFrom(s.image, engrave.pxsize) ?? { ...engrave },
    active: row.active,
    sortOrder: row.sort_order,
  };
}

/** Material → row fields for insert/update (`id` only when updating an existing row). */
export function materialToRow(m: Material): Omit<MaterialRow, "id"> & { id?: string } {
  return {
    ...(m.dbId ? { id: m.dbId } : {}),
    slug: m.id,
    name: m.name.trim(),
    thickness_mm: m.thickness,
    settings: { cut: { ...m.cut }, score: { ...m.score }, engrave: { ...m.engrave }, image: { ...m.image } },
    active: m.active ?? true,
    sort_order: m.sortOrder ?? 0,
  };
}

/** Readable problems with a preset a teacher is editing (empty = OK). */
export function validateMaterial(m: Material, maxSpeed = 8000): string[] {
  const errors: string[] = [];
  if (!m.name.trim()) errors.push("Give the material a name.");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(m.id)) {
    errors.push("The short id may only use lower-case letters, numbers and dashes (e.g. plywood-3mm).");
  }
  if (!(m.thickness >= 0)) errors.push("Thickness can't be negative.");
  const check = (label: string, s: CutSettings | EngraveSettings) => {
    if (!(s.speed > 0 && s.speed <= maxSpeed)) errors.push(`${label}: speed must be between 1 and ${maxSpeed} mm/min.`);
    if (!(s.power >= 0 && s.power <= 100)) errors.push(`${label}: power must be between 0 and 100%.`);
    if (!(Number.isInteger(s.passes) && s.passes >= 1)) errors.push(`${label}: passes must be a whole number of 1 or more.`);
    if ("pxsize" in s && !(s.pxsize > 0 && s.pxsize <= 2)) errors.push(`${label}: line gap must be more than 0 and at most 2 mm.`);
  };
  check("Cut", m.cut);
  check("Score", m.score);
  check("Engrave", m.engrave);
  check("Photo engrave", m.image);
  return errors;
}

// ---- database access ------------------------------------------------------------------------

const COLUMNS = "id, slug, name, thickness_mm, settings, active, sort_order";
let slugToUuid = new Map<string, string>();

async function fetchRows(includeInactive: boolean): Promise<Material[]> {
  let q = getSupabase().from("materials").select(COLUMNS);
  if (!includeInactive) q = q.eq("active", true);
  const { data, error } = await q.order("sort_order").order("name");
  if (error) throw new Error(error.message);
  return (data as MaterialRow[]).map(materialFromRow).filter((m): m is Material => !!m);
}

/** Active presets for the editor. Falls back to the built-ins (and says so) if the request fails. */
export async function getMaterials(timeoutMs = 8000): Promise<{ materials: Material[]; fallback: boolean }> {
  try {
    // Don't leave the editor without presets if the network hangs (the client retries quietly).
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), timeoutMs));
    const materials = await Promise.race([fetchRows(false), timeout]);
    if (!materials.length) throw new Error("no active materials");
    slugToUuid = new Map(materials.map((m) => [m.id, m.dbId!]));
    return { materials, fallback: false };
  } catch (e) {
    console.warn("Using built-in materials:", e);
    return { materials: BUILTIN_MATERIALS, fallback: true };
  }
}

/** Database uuid for a material slug (null if unknown, e.g. a deleted preset). */
export async function materialUuid(slug: string): Promise<string | null> {
  const known = slugToUuid.get(slug);
  if (known) return known;
  const { data } = await getSupabase().from("materials").select("id").eq("slug", slug).maybeSingle();
  if (data?.id) slugToUuid.set(slug, data.id);
  return data?.id ?? null;
}

// Teacher-only writes (RLS policy "teachers write materials" enforces it).

export async function listAllMaterials(): Promise<Material[]> {
  return fetchRows(true);
}

export async function saveMaterial(m: Material): Promise<Material> {
  const errors = validateMaterial(m);
  if (errors.length) throw new Error(errors.join(" "));
  const row = { ...materialToRow(m), updated_at: new Date().toISOString() };
  const { data, error } = await getSupabase().from("materials").upsert(row).select(COLUMNS).single();
  if (error) {
    if (error.code === "23505") throw new Error(`Another material already uses the id "${m.id}".`);
    if (error.code === "42501" || /row-level security/i.test(error.message)) throw new Error("Only teachers can change materials.");
    throw new Error(error.message);
  }
  return materialFromRow(data as MaterialRow) ?? m;
}

/** Persist the order shown on /admin (sort_order = 10, 20, 30 …). */
export async function saveMaterialOrder(list: Material[]): Promise<void> {
  const sb = getSupabase();
  const results = await Promise.all(
    list.filter((m) => m.dbId).map((m, i) => sb.from("materials").update({ sort_order: (i + 1) * 10 }).eq("id", m.dbId!)),
  );
  const failed = results.find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);
}
