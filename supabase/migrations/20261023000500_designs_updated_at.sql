-- Keep designs.updated_at correct no matter which client writes the row.
create function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger designs_touch_updated_at
  before update on public.designs
  for each row execute function public.touch_updated_at();
