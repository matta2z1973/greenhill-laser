-- Reordering the queue at the kiosk. Jobs used to run in queued_at order; a separate
-- queue_position lets the operator move a job up or down without changing when it was sent.

alter table public.jobs add column queue_position timestamptz;
update public.jobs set queue_position = queued_at;
alter table public.jobs alter column queue_position set not null;
alter table public.jobs alter column queue_position set default now();

-- New jobs join the end of the line. Like queued_at, students can't choose it.
create or replace function public.jobs_set_queued_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.queued_at := now();
  new.queue_position := new.queued_at;
  return new;
end;
$$;

-- A replacement copy takes over the old one's place in line, wherever it had been moved.
create or replace function public.replace_queued_job(old_job uuid, new_job uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  place timestamptz;
  pos timestamptz;
begin
  -- Row lock: the agent can't claim or start the old job while we swap.
  select queued_at, queue_position into place, pos from public.jobs
    where id = old_job and owner_id = auth.uid() and status in ('queued', 'loaded')
    for update;
  if not found then
    raise exception 'The earlier copy is no longer waiting, so it can''t be replaced.';
  end if;
  update public.jobs set queued_at = place, queue_position = pos
    where id = new_job and owner_id = auth.uid() and status = 'queued';
  if not found then
    raise exception 'The new copy of this job wasn''t found.';
  end if;
  update public.jobs set status = 'canceled', finished_at = now() where id = old_job;
end;
$$;

-- Only the kiosk (machine) and teachers reorder: both already have UPDATE on jobs, students don't.
create index jobs_queue_position_idx on public.jobs (machine_id, status, queue_position);
