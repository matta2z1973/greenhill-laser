-- Material presets in the shape the web editor uses (web/lib/materials.ts):
-- slug = the editor's material id; settings = { cut, score, engrave, image }, where
-- cut/score = {speed, power, passes} and engrave/image add pxsize.
-- Replaces the four placeholder rows from the initial migration (nothing references them yet).

alter table public.materials add column slug text;
delete from public.materials;
alter table public.materials alter column slug set not null;
alter table public.materials add constraint materials_slug_key unique (slug);

insert into public.materials (slug, name, thickness_mm, sort_order, settings) values
  ('plywood-3mm', 'Plywood, 3 mm (1/8″)', 3, 10,
   '{"cut":{"speed":900,"power":90,"passes":1},"score":{"speed":3000,"power":20,"passes":1},
     "engrave":{"speed":6000,"power":30,"passes":1,"pxsize":0.2},"image":{"speed":6000,"power":35,"passes":1,"pxsize":0.15}}'),
  ('plywood-6mm', 'Plywood, 6 mm (1/4″)', 6, 20,
   '{"cut":{"speed":450,"power":100,"passes":1},"score":{"speed":3000,"power":20,"passes":1},
     "engrave":{"speed":6000,"power":30,"passes":1,"pxsize":0.2},"image":{"speed":6000,"power":35,"passes":1,"pxsize":0.15}}'),
  ('mdf-3mm', 'MDF, 3 mm', 3, 30,
   '{"cut":{"speed":700,"power":95,"passes":1},"score":{"speed":3000,"power":20,"passes":1},
     "engrave":{"speed":6000,"power":35,"passes":1,"pxsize":0.2},"image":{"speed":6000,"power":40,"passes":1,"pxsize":0.15}}'),
  ('acrylic-3mm', 'Acrylic, 3 mm (cast)', 3, 40,
   '{"cut":{"speed":600,"power":80,"passes":1},"score":{"speed":3000,"power":15,"passes":1},
     "engrave":{"speed":6000,"power":25,"passes":1,"pxsize":0.15},"image":{"speed":6000,"power":25,"passes":1,"pxsize":0.1}}'),
  ('acrylic-6mm', 'Acrylic, 6 mm (cast)', 6, 50,
   '{"cut":{"speed":300,"power":95,"passes":1},"score":{"speed":3000,"power":15,"passes":1},
     "engrave":{"speed":6000,"power":25,"passes":1,"pxsize":0.15},"image":{"speed":6000,"power":25,"passes":1,"pxsize":0.1}}'),
  ('cardstock', 'Cardstock', 0.3, 60,
   '{"cut":{"speed":3000,"power":25,"passes":1},"score":{"speed":6000,"power":8,"passes":1},
     "engrave":{"speed":8000,"power":12,"passes":1,"pxsize":0.2},"image":{"speed":8000,"power":12,"passes":1,"pxsize":0.2}}'),
  ('cardboard', 'Corrugated cardboard', 4, 70,
   '{"cut":{"speed":2000,"power":45,"passes":1},"score":{"speed":5000,"power":12,"passes":1},
     "engrave":{"speed":8000,"power":15,"passes":1,"pxsize":0.25},"image":{"speed":8000,"power":15,"passes":1,"pxsize":0.25}}');
