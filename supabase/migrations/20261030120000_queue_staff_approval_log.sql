-- Teacher tools: reorder the queue on the website, optional teacher approval before a job may
-- be cut, and a durable job log (who cut what, when, with which settings).
--
-- Safety: approval only makes a job *allowed* to be started at the laser. Nothing here loads,
-- starts or signals the agent to start anything; a cut still starts only at the machine.

-------------------------------------------------------------------------------
-- Columns
-------------------------------------------------------------------------------
-- Per laser: students' jobs wait for a teacher's OK before the kiosk will load or start them.
alter table public.machines add column require_approval boolean not null default false;

alter table public.jobs
  add column approved_at timestamptz,
  add column approved_by uuid references public.profiles (id) on delete set null,
  -- Compact summary of the steps (operation, speed, power, passes, ...) written by the web app
  -- when the job is queued, for the job log. The job file in storage stays the source of truth.
  add column settings jsonb
    check (settings is null or (jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 16000));

-------------------------------------------------------------------------------
-- Approval is stamped by the server, never chosen by a student
-------------------------------------------------------------------------------
-- Jobs queued by a teacher or the laser PC are approved at once; everyone else's start
-- unapproved, whatever the insert says. auth.uid() is null only in the SQL editor (admin).
create function public.jobs_set_approval()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    if public.is_teacher() or public.is_machine() then
      new.approved_at := now();
      new.approved_by := auth.uid();
    else
      new.approved_at := null;
      new.approved_by := null;
    end if;
  end if;
  return new;
end;
$$;

create trigger jobs_set_approval
  before insert on public.jobs
  for each row execute function public.jobs_set_approval();

-- On update: only teachers and the laser PC change approval, and approved_by is always the
-- person who did it. Backstop for the agent's own check: a job that needs approval can't be
-- claimed (queued -> loaded) without it.
create function public.jobs_guard_approval()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.approved_at is distinct from old.approved_at or new.approved_by is distinct from old.approved_by then
    if auth.uid() is not null and not (public.is_teacher() or public.is_machine()) then
      raise exception 'Only a teacher can approve jobs.';
    end if;
    if auth.uid() is not null then
      new.approved_by := case when new.approved_at is null then null else auth.uid() end;
    end if;
  end if;
  if new.status = 'loaded' and old.status = 'queued' and new.approved_at is null
     and exists (select 1 from public.machines m where m.id = new.machine_id and m.require_approval) then
    raise exception 'This job needs a teacher''s approval before it can be loaded.';
  end if;
  return new;
end;
$$;

create trigger jobs_guard_approval
  before update on public.jobs
  for each row execute function public.jobs_guard_approval();

-- Only teachers switch approval on or off (the laser PC updates machines for its heartbeat).
create function public.protect_machine_settings()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.require_approval is distinct from old.require_approval
     and auth.uid() is not null and not public.is_teacher() then
    raise exception 'Only teachers can change whether jobs need approval.';
  end if;
  return new;
end;
$$;

create trigger protect_machine_settings
  before update on public.machines
  for each row execute function public.protect_machine_settings();

revoke execute on function public.jobs_set_approval() from public, anon, authenticated;
revoke execute on function public.jobs_guard_approval() from public, anon, authenticated;
revoke execute on function public.protect_machine_settings() from public, anon, authenticated;

-------------------------------------------------------------------------------
-- Approve / un-approve / reject (teachers on the website; the kiosk after a local teacher PIN)
-------------------------------------------------------------------------------
create function public.set_job_approval(job uuid, approved boolean default true)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  if not (public.is_teacher() or public.is_machine()) then
    raise exception 'Only a teacher can approve jobs.';
  end if;
  update public.jobs set approved_at = case when approved then now() else null end
    where id = job and status in ('queued', 'loaded');
  if not found then
    raise exception 'That job is no longer waiting.';
  end if;
end;
$$;

-- Rejecting cancels the job with a note saying who turned it down.
create function public.reject_job(job uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  who text;
begin
  if not (public.is_teacher() or public.is_machine()) then
    raise exception 'Only a teacher can reject jobs.';
  end if;
  select case when p.role = 'machine' then 'a teacher at the laser'
              else coalesce(nullif(trim(p.full_name), ''), p.email) end
    into who from public.profiles p where p.id = auth.uid();
  update public.jobs
    set status = 'canceled', finished_at = now(), note = 'Not approved by ' || coalesce(who, 'a teacher')
    where id = job and status in ('queued', 'loaded');
  if not found then
    raise exception 'That job is no longer waiting.';
  end if;
end;
$$;

revoke execute on function public.set_job_approval(uuid, boolean) from public, anon;
revoke execute on function public.reject_job(uuid) from public, anon;

-------------------------------------------------------------------------------
-- Reorder from the website (teachers). Same rule as the kiosk: the moved job's new
-- queue_position sits between its new neighbours, so no other job changes.
-------------------------------------------------------------------------------
-- before_job: the waiting job it should now come right before; null = the end of the line.
create function public.move_queued_job(job uuid, before_job uuid default null)
returns timestamptz
language plpgsql
security definer set search_path = ''
as $$
declare
  me public.jobs%rowtype;
  nxt timestamptz;
  prv timestamptz;
  pos timestamptz;
begin
  if not public.is_teacher() then
    raise exception 'Only teachers can reorder the queue.';
  end if;
  select * into me from public.jobs where id = job and status = 'queued' for update;
  if not found then
    raise exception 'That job is no longer waiting, so it can''t be moved.';
  end if;
  if before_job is null then
    select max(queue_position) into prv from public.jobs
      where machine_id = me.machine_id and status = 'queued' and id <> job;
    pos := coalesce(prv + interval '1 second', me.queue_position);
  else
    select queue_position into nxt from public.jobs
      where id = before_job and machine_id = me.machine_id and status = 'queued' and id <> job;
    if not found then
      raise exception 'The queue changed; refresh and try again.';
    end if;
    select max(queue_position) into prv from public.jobs
      where machine_id = me.machine_id and status = 'queued' and id not in (job, before_job)
        and queue_position < nxt;
    pos := case when prv is null then nxt - interval '1 second' else prv + (nxt - prv) / 2 end;
  end if;
  update public.jobs set queue_position = pos where id = job;
  return pos;
end;
$$;

revoke execute on function public.move_queued_job(uuid, uuid) from public, anon;

-------------------------------------------------------------------------------
-- staff_replace_job: also carries the edited copy's settings. Approval: an edit by a teacher
-- is approved by that teacher; an edit at the laser (machine account) carries no approval.
-- New signature, so drop and create.
-------------------------------------------------------------------------------
drop function public.staff_replace_job(uuid, uuid, text, text, int, text, text);

create function public.staff_replace_job(
  old_job uuid,
  new_job uuid,
  new_job_path text,
  new_name text,
  new_est_seconds int default null,
  new_thumbnail_path text default null,
  new_note text default 'Edited at the laser',
  new_settings jsonb default null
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
                           thumbnail_path, est_seconds, status, note, settings)
  values (new_job, old.owner_id, old.machine_id, old.design_id, old.material_id,
          coalesce(nullif(new_name, ''), old.name), new_job_path, new_thumbnail_path,
          new_est_seconds, 'queued', new_note, new_settings);
  -- the insert triggers stamp "now" (and approve, for staff); give the copy the original's
  -- place in line, and drop the approval unless a teacher made the edit
  update public.jobs
    set queued_at = old.queued_at, queue_position = old.queue_position,
        approved_at = case when public.is_teacher() then approved_at else null end
    where id = new_job;
  update public.jobs set status = 'canceled', finished_at = now(), note = 'Replaced by an edited copy'
    where id = old_job;
  return new_job;
end;
$$;

revoke execute on function public.staff_replace_job(uuid, uuid, text, text, int, text, text, jsonb) from public, anon;

-------------------------------------------------------------------------------
-- Job log: one row per run on the laser, kept when the job itself is deleted
-------------------------------------------------------------------------------
create table public.job_log (
  id                bigint generated always as identity primary key,
  job_id            uuid not null,          -- no FK: jobs get deleted, the log stays
  machine_id        text,
  owner_id          uuid references public.profiles (id) on delete set null,
  owner_email       text,
  owner_name        text,
  job_name          text not null,
  material_name     text,
  settings          jsonb,
  -- done | failed | canceled (stopped from the web after starting) | stopped (stopped at the
  -- laser or by a restart: the job went back in the queue, but material was cut)
  status            text not null check (status in ('done', 'failed', 'canceled', 'stopped')),
  error             text,
  note              text,
  queued_at         timestamptz,
  started_at        timestamptz not null,
  finished_at       timestamptz not null,
  approved_at       timestamptz,
  approved_by       uuid,                   -- no FK: a snapshot, like the name below
  approved_by_name  text,
  logged_at         timestamptz not null default now()
);

create index job_log_finished_idx on public.job_log (finished_at desc);
create index job_log_owner_idx on public.job_log (owner_id, finished_at desc);

alter table public.job_log enable row level security;

-- Teachers read everything, everyone else their own runs. No write policies: only the
-- trigger below (security definer) adds rows.
create policy "teachers read the job log, owners their own runs"
  on public.job_log for select
  using (public.is_teacher() or owner_id = auth.uid());

revoke insert, update, delete on public.job_log from anon, authenticated;

-- A run ends when a started job reaches done/failed/canceled, or goes back to the queue
-- after starting (Stop at the laser, agent restart). Canceled before it started: not a run.
create function public.log_job_run()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
declare
  result text;
  began timestamptz := coalesce(new.started_at, old.started_at);
  owner public.profiles%rowtype;
  approver public.profiles%rowtype;
begin
  if new.status is not distinct from old.status or began is null then
    return null;
  end if;
  if new.status in ('done', 'failed', 'canceled') then
    result := new.status::text;
  elsif new.status = 'queued' and old.status in ('running', 'paused') then
    result := 'stopped';
  else
    return null;
  end if;
  select * into owner from public.profiles where id = new.owner_id;
  if new.approved_by is not null then
    select * into approver from public.profiles where id = new.approved_by;
  end if;
  insert into public.job_log (job_id, machine_id, owner_id, owner_email, owner_name, job_name,
                              material_name, settings, status, error, note, queued_at,
                              started_at, finished_at, approved_at, approved_by, approved_by_name)
  values (new.id, new.machine_id, new.owner_id, owner.email, owner.full_name, new.name,
          (select m.name from public.materials m where m.id = new.material_id), new.settings,
          result, new.error, new.note, new.queued_at, began,
          coalesce(case when result = 'stopped' then null else new.finished_at end, now()),
          new.approved_at, new.approved_by,
          case when approver.role = 'machine' then 'Teacher PIN at the laser'
               else coalesce(nullif(trim(approver.full_name), ''), approver.email) end);
  return null;
end;
$$;

create trigger log_job_run
  after update of status on public.jobs
  for each row execute function public.log_job_run();

revoke execute on function public.log_job_run() from public, anon, authenticated;
