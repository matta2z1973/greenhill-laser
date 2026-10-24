-- Re-queueing a design: a student may replace their own waiting job with a new copy, which
-- takes over the old one's place in line. Nothing here can start a cut.

-- A job's place in line is always the server's clock, so nobody can jump the queue by
-- sending an old queued_at with their insert. replace_queued_job() moves it on purpose.
create function public.jobs_set_queued_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.queued_at := now();
  return new;
end;
$$;

create trigger jobs_set_queued_at
  before insert on public.jobs
  for each row execute function public.jobs_set_queued_at();

revoke execute on function public.jobs_set_queued_at() from public, anon, authenticated;

-- Cancel old_job and give new_job its place in line. Both must be the caller's; the old one
-- must still be waiting (queued, or loaded at the kiosk: the agent drops canceled jobs).
create function public.replace_queued_job(old_job uuid, new_job uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  place timestamptz;
begin
  -- Row lock: the agent can't claim or start the old job while we swap.
  select queued_at into place from public.jobs
    where id = old_job and owner_id = auth.uid() and status in ('queued', 'loaded')
    for update;
  if not found then
    raise exception 'The earlier copy is no longer waiting, so it can''t be replaced.';
  end if;
  update public.jobs set queued_at = place
    where id = new_job and owner_id = auth.uid() and status = 'queued';
  if not found then
    raise exception 'The new copy of this job wasn''t found.';
  end if;
  update public.jobs set status = 'canceled', finished_at = now() where id = old_job;
end;
$$;

revoke execute on function public.replace_queued_job(uuid, uuid) from public, anon;
