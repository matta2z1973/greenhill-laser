-- Kiosk features: measured bed size, editing any waiting job at the laser, job notes.
-- Nothing here can start a cut.

-- "Initialize bed" at the kiosk measures the real travel between the limit switches.
-- The editor uses it (when set) instead of the built-in 1220 × 610 mm.
alter table public.machines
  add column bed_width_mm numeric(7, 2),
  add column bed_height_mm numeric(7, 2),
  add column bed_calibrated_at timestamptz;

-- Short human-readable note shown with a job, e.g. "Edited at the laser".
alter table public.jobs add column note text;

-- The laser PC is signed in to the website as the machine account so anyone at the laser can
-- open and edit a waiting job (teachers already read all designs).
create policy "machine reads all designs"
  on public.designs for select
  using (public.is_machine());

-- Swap a waiting job for an edited copy made at the laser (machine account) or by a teacher.
-- The copy keeps the original owner, design, material and place in line; the original is
-- canceled. The edited job file must be in the caller's own storage folder.
create function public.staff_replace_job(
  old_job uuid,
  new_job uuid,
  new_job_path text,
  new_name text,
  new_est_seconds int default null,
  new_thumbnail_path text default null,
  new_note text default 'Edited at the laser'
)
returns uuid
language plpgsql
security definer set search_path = ''
as $$
declare
  old public.jobs%rowtype;
begin
  if not (public.is_machine() or public.is_teacher()) then
    raise exception 'Only the laser or a teacher can edit someone else''s job.';
  end if;
  if split_part(new_job_path, '/', 1) <> auth.uid()::text then
    raise exception 'The edited job file must be in your own folder.';
  end if;
  -- Row lock: the agent can't claim or start the old job while we swap.
  select * into old from public.jobs
    where id = old_job and status in ('queued', 'loaded')
    for update;
  if not found then
    raise exception 'That job is no longer waiting, so it can''t be replaced.';
  end if;

  insert into public.jobs (id, owner_id, machine_id, design_id, material_id, name, job_path,
                           thumbnail_path, est_seconds, status, note)
  values (new_job, old.owner_id, old.machine_id, old.design_id, old.material_id,
          coalesce(nullif(new_name, ''), old.name), new_job_path, new_thumbnail_path,
          new_est_seconds, 'queued', new_note);
  -- the insert trigger stamps "now"; give the copy the original's place in line
  update public.jobs set queued_at = old.queued_at, queue_position = old.queue_position
    where id = new_job;
  update public.jobs set status = 'canceled', finished_at = now(), note = 'Replaced by an edited copy'
    where id = old_job;
  return new_job;
end;
$$;

revoke execute on function public.staff_replace_job(uuid, uuid, text, text, int, text, text) from public, anon;
