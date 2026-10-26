// RLS and trigger tests: runs the migrations in an in-memory Postgres (PGlite) with a
// minimal stand-in for Supabase auth/storage, then checks who can do what.
// Run: npm test (in supabase/)
import { PGlite } from '@electric-sql/pglite'
import fs from 'fs'
const db = new PGlite()
const stub = `
create schema auth; create schema storage;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
alter table storage.objects enable row level security;
create publication supabase_realtime;
create role anon; create role authenticated;
`
await db.exec(stub)
const migrations = new URL('../migrations/', import.meta.url)
for (const f of fs.readdirSync(migrations).sort()) {
  await db.exec(fs.readFileSync(new URL(f, migrations), 'utf8'))
}
await db.exec(`grant usage on schema public, auth, storage to authenticated;
grant all on all tables in schema public, storage to authenticated;
grant execute on all functions in schema public, auth, storage to authenticated;`)
const ok = (m) => console.log('PASS', m), bad = (m) => { console.log('FAIL', m); process.exitCode = 1 }
async function expectErr(sql, m) { try { await db.exec(sql); bad(m + ' (no error)') } catch (e) { ok(m + ' -> ' + e.message.split('\n')[0]) } }
// signup
await expectErr(`insert into auth.users (email) values ('kid@gmail.com')`, 'non-greenhill signup blocked')
const ins = async (e) => (await db.query(`insert into auth.users (email) values ($1) returning id`, [e])).rows[0].id
const stu = await ins('Student@Greenhill.org'), stu2 = await ins('other@greenhill.org'), tea = await ins('teacher@greenhill.org'), mac = await ins('abbondanziom+laser@greenhill.org')
const n = (await db.query(`select count(*)::int c from public.profiles`)).rows[0].c; n === 4 ? ok('profiles created') : bad('profiles ' + n)
// admin (no uid) promotes
await db.exec(`update public.profiles set role='teacher' where id='${tea}'; update public.profiles set role='machine' where id='${mac}'`); ok('admin promotion with no uid')
const as = async (uid) => { await db.exec(`reset role; select set_config('test.uid', '${uid}', false); set role authenticated;`) }
await as(stu)
await expectErr(`update public.profiles set role='teacher' where id='${stu}'`, 'student self-promotion blocked')
const vis = (await db.query(`select count(*)::int c from public.profiles`)).rows[0].c; vis === 1 ? ok('student sees only own profile') : bad('student sees ' + vis)
const mats = (await db.query(`select count(*)::int c from public.materials`)).rows[0].c; mats === 7 ? ok('student reads materials') : bad('mats ' + mats)
await expectErr(`insert into public.materials (slug, name, settings) values ('x','x','{}')`, 'student cannot write materials')
const job = (await db.query(`insert into public.jobs (name, job_path) values ('j', 'x') returning id`)).rows[0].id; ok('student queues job')
await expectErr(`insert into public.jobs (name, job_path, status) values ('j','x','running')`, 'student cannot insert running job')
const upd = await db.query(`update public.jobs set status='running' where id='${job}'`); upd.affectedRows === 0 ? ok('student cannot set running (0 rows)') : bad('student updated job')
await as(stu2)
await db.query(`select public.owner_job_action('${job}', 'cancel')`)
await as(tea); let st = (await db.query(`select status from public.jobs where id='${job}'`)).rows[0].status; st === 'queued' ? ok('other student cannot cancel') : bad('other canceled')
await as(stu); await db.query(`select public.owner_job_action('${job}', 'cancel')`)
st = (await db.query(`select status from public.jobs where id='${job}'`)).rows[0].status; st === 'canceled' ? ok('owner cancels own queued job') : bad('cancel ' + st)
await db.exec(`insert into public.designs (name, scene) values ('d','{}')`); ok('student saves design')
await as(stu2); const dv = (await db.query(`select count(*)::int c from public.designs`)).rows[0].c; dv === 0 ? ok('other student cannot see design') : bad('design leak')
await as(tea); const dt = (await db.query(`select count(*)::int c from public.designs`)).rows[0].c; dt === 1 ? ok('teacher sees designs') : bad('teacher designs ' + dt)
await db.exec(`update public.profiles set role='teacher' where id='${stu2}'`); ok('teacher promotes student')
await as(mac); const j2 = (await db.query(`update public.jobs set status='done' where id='${job}'`)).affectedRows; j2 === 1 ? ok('machine updates job') : bad('machine job')
const m = (await db.query(`update public.machines set status='{"state":"idle"}' where id='lasersaur'`)).affectedRows; m === 1 ? ok('machine updates status') : bad('machine status')
// storage
await as(stu); await db.exec(`insert into storage.objects (bucket_id, name) values ('jobs', '${stu}/a.json')`); ok('student writes own folder')
await expectErr(`insert into storage.objects (bucket_id, name) values ('jobs', '${stu2}/a.json')`, 'student cannot write other folder')
await as(mac); const so = (await db.query(`select count(*)::int c from storage.objects`)).rows[0].c; so === 1 ? ok('machine reads job files') : bad('machine files ' + so)
// re-queueing: queued_at is the server's, replace keeps the old place in line
await as(stu)
const early = (await db.query(`insert into public.jobs (name, job_path, queued_at) values ('jump', 'x', '2000-01-01') returning queued_at`)).rows[0].queued_at
early.getFullYear() > 2000 ? ok('student cannot backdate queued_at') : bad('queue jump ' + early)
const oldJ = (await db.query(`insert into public.jobs (name, job_path) values ('keychain', 'x') returning id, queued_at`)).rows[0]
await new Promise((r) => setTimeout(r, 5))
const newJ = (await db.query(`insert into public.jobs (name, job_path) values ('keychain', 'y') returning id`)).rows[0].id
await as(tea)
const other = (await db.query(`select id from public.profiles where email='other@greenhill.org'`)).rows[0].id
await db.exec(`reset role; select set_config('test.uid', '${other}', false); set role authenticated;`)
await expectErr(`select public.replace_queued_job('${oldJ.id}', '${newJ}')`, 'cannot replace someone else\'s job')
await as(stu); await db.query(`select public.replace_queued_job('${oldJ.id}', '${newJ}')`)
const rows = (await db.query(`select id, status, queued_at from public.jobs where id in ('${oldJ.id}', '${newJ}')`)).rows
const o = rows.find((r) => r.id === oldJ.id), nw = rows.find((r) => r.id === newJ)
o.status === 'canceled' && nw.status === 'queued' && +nw.queued_at === +oldJ.queued_at ? ok('replace cancels old, new takes its place') : bad('replace ' + JSON.stringify(rows))
await as(mac); await db.exec(`update public.jobs set status='running' where id='${newJ}'`)
await as(stu)
const third = (await db.query(`insert into public.jobs (name, job_path) values ('keychain', 'z') returning id`)).rows[0].id
await expectErr(`select public.replace_queued_job('${newJ}', '${third}')`, 'cannot replace a running job')
// delete + thumbnails
await as(stu)
const delMine = (await db.query(`insert into public.jobs (name, job_path) values ('del', 'x') returning id`)).rows[0].id
const delOther = (await db.query(`insert into public.jobs (name, job_path) values ('keep', 'x') returning id`)).rows[0].id
await db.exec(`reset role; select set_config('test.uid', '${other}', false); set role authenticated;`)
await db.exec(`update public.profiles set role='student' where id='${other}'`)
await as(stu2)
const nd = (await db.query(`delete from public.jobs where id='${delOther}'`)).affectedRows
nd === 0 ? ok('student cannot delete others\' jobs') : bad('deleted other job')
await as(stu); const md = (await db.query(`delete from public.jobs where id='${delMine}'`)).affectedRows
md === 1 ? ok('owner deletes own queued job') : bad('owner delete ' + md)
await as(mac); await db.exec(`update public.jobs set status='running' where id='${delOther}'`)
await as(stu); const rd = (await db.query(`delete from public.jobs where id='${delOther}'`)).affectedRows
rd === 0 ? ok('owner cannot delete a running job') : bad('deleted running')
await as(mac); const mr = (await db.query(`delete from public.jobs where id='${delOther}'`)).affectedRows
mr === 0 ? ok('kiosk cannot delete a running job') : bad('machine deleted running')
await db.exec(`update public.jobs set status='done' where id='${delOther}'`)
const mdn = (await db.query(`delete from public.jobs where id='${delOther}'`)).affectedRows
mdn === 1 ? ok('kiosk deletes archived job') : bad('machine archive delete ' + mdn)
await as(stu); await db.exec(`insert into storage.objects (bucket_id, name) values ('job-thumbs', '${stu}/t.png')`); ok('student uploads own thumbnail')
await expectErr(`insert into storage.objects (bucket_id, name) values ('job-thumbs', '${stu2}/t.png')`, 'student cannot upload into another folder')
await as(stu2); const tv = (await db.query(`select count(*)::int c from storage.objects where bucket_id='job-thumbs'`)).rows[0].c
tv === 1 ? ok('everyone signed in sees job thumbnails') : bad('thumb visibility ' + tv)
const jv = (await db.query(`select count(*)::int c from storage.objects where bucket_id='jobs'`)).rows[0].c
jv === 0 ? ok('job files stay private') : bad('job file leak ' + jv)
// queue order: queue_position follows queued_at for new jobs; only machine/teachers move it
await as(stu)
const q1 = (await db.query(`insert into public.jobs (name, job_path, queue_position) values ('q1', 'x', '2000-01-01') returning id, queued_at, queue_position`)).rows[0]
q1.queue_position.getTime() === q1.queued_at.getTime() ? ok('new job joins the end of the line') : bad('queue_position ' + q1.queue_position)
const moved = (await db.query(`update public.jobs set queue_position = '2000-01-01' where id = '${q1.id}'`)).affectedRows
moved === 0 ? ok('student cannot reorder the queue') : bad('student reordered')
await as(mac)
const mm = (await db.query(`update public.jobs set queue_position = '2000-01-01' where id = '${q1.id}'`)).affectedRows
mm === 1 ? ok('kiosk reorders the queue') : bad('machine reorder ' + mm)
await as(stu)
const q2 = (await db.query(`insert into public.jobs (name, job_path) values ('q1', 'y') returning id`)).rows[0].id
await db.query(`select public.replace_queued_job('${q1.id}', '${q2}')`)
const rq = (await db.query(`select queue_position from public.jobs where id = '${q2}'`)).rows[0]
rq.queue_position.getUTCFullYear() === 2000 ? ok('replacement keeps the moved place in line') : bad('replace position ' + rq.queue_position)
// kiosk edit: the laser (machine) or a teacher swaps a waiting job for an edited copy
await as(stu)
const k1 = (await db.query(`insert into public.jobs (name, job_path) values ('sign', 'x') returning id`)).rows[0].id
await as(mac)
await db.exec(`update public.jobs set queue_position = '2001-01-01' where id = '${k1}'`)
const kNew = (await db.query(`select gen_random_uuid() id`)).rows[0].id
await expectErr(`select public.staff_replace_job('${k1}', '${kNew}', '${stu}/x.json', 'sign v2')`, 'edited file must be in the caller folder')
await db.query(`select public.staff_replace_job('${k1}', '${kNew}', '${mac}/${kNew}.json', 'sign v2', 120)`)
const kr = (await db.query(`select owner_id, status, note, queue_position, name from public.jobs where id = '${kNew}'`)).rows[0]
kr.owner_id === stu && kr.status === 'queued' && kr.name === 'sign v2' ? ok('kiosk edit keeps the student as owner') : bad('kiosk edit row ' + JSON.stringify(kr))
kr.queue_position.getUTCFullYear() === 2001 ? ok('kiosk edit keeps the place in line') : bad('kiosk edit position ' + kr.queue_position)
kr.note === 'Edited at the laser' ? ok('kiosk edit is labelled') : bad('kiosk edit note ' + kr.note)
const ko = (await db.query(`select status from public.jobs where id = '${k1}'`)).rows[0].status
ko === 'canceled' ? ok('kiosk edit cancels the original') : bad('original ' + ko)
await expectErr(`select public.staff_replace_job('${k1}', gen_random_uuid(), '${mac}/y.json', 'again')`, 'cannot replace a job that is no longer waiting')
const kd = (await db.query(`select count(*)::int c from public.designs`)).rows[0].c
kd >= 1 ? ok('machine reads student designs') : bad('machine designs ' + kd)
await db.exec(`update public.machines set bed_width_mm = 1235.5, bed_height_mm = 618 where id = 'lasersaur'`); ok('machine stores measured bed size')
await as(stu2)
await expectErr(`select public.staff_replace_job('${kNew}', gen_random_uuid(), '${stu2}/z.json', 'hijack')`, 'student cannot use staff replace')
const bw = (await db.query(`select bed_width_mm from public.machines where id = 'lasersaur'`)).rows[0].bed_width_mm
Number(bw) === 1235.5 ? ok('everyone reads the measured bed size') : bad('bed width ' + bw)
