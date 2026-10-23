-- Designs can embed large photos, so the scene JSON lives in storage
-- (designs/<owner_id>/<id>.json) and the row keeps metadata only.
alter table public.designs alter column scene drop not null;
alter table public.designs add column scene_path text;
alter table public.designs add column object_count int not null default 0;
