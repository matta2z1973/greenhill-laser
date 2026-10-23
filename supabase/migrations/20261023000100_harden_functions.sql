-- Security advisor fixes.
-- Pin search_path on helper/trigger functions.
alter function public.is_teacher() set search_path = '';
alter function public.is_machine() set search_path = '';
alter function public.protect_role() set search_path = '';
alter function public.check_school_email() set search_path = '';

-- Trigger function: fires regardless of EXECUTE grants, so nobody needs to call it via the API.
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Owners cancel/stop their own jobs; signed-out visitors have no use for it.
revoke execute on function public.owner_job_action(uuid, text) from public, anon;

-- current_role_is() stays executable by anon and authenticated: RLS policies call it via
-- is_teacher()/is_machine() on every request, and it only reveals the caller's own role.
