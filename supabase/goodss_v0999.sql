-- 2026-12-14: GOODS-S release renamed v1.0 -> v0.999 (same catalog, same object ids).
-- Relabels the rows that record which release a GOODS-S id belongs to. Safe to re-run.

-- 1. Global inspections and user labels made on the GOODS-S release now called v0.999.
update public.inspections   set version = '0.999' where field = 'GOODS-S' and version = '1.0';
update public.object_labels set version = '0.999' where field = 'GOODS-S' and version = '1.0';

-- 2. Saved queries with explicit per-field versions ("CEERS:1.0,GOODS-S:1.0").
update public.saved_queries
   set catalog_version = replace(catalog_version, 'GOODS-S:1.0', 'GOODS-S:0.999')
 where catalog_version like '%GOODS-S:1.0%';

-- 3. Saved queries holding a plain "1.0" that include GOODS-S: spell out every field, keeping the
--    site's current reading of a plain "1.0" (v1.0 for fields live on 12/2-12/3, else v0.99).
update public.saved_queries q
   set catalog_version = (
     select string_agg(f || ':' || case
              when f = 'GOODS-S' then '0.999'
              when f in ('GOODS-N','NGDEEP','CEERS','EGS','PRIMER-UDS','A2744','PRIMER-COSMOS') then '1.0'
              else '0.99' end, ',' order by o)
       from jsonb_array_elements_text(to_jsonb(q.fields)) with ordinality as t(f, o))
 where q.catalog_version = '1.0' and to_jsonb(q.fields) ? 'GOODS-S';

-- Check: all three should be 0.
select (select count(*) from public.inspections   where field = 'GOODS-S' and version = '1.0') as insp_left,
       (select count(*) from public.object_labels where field = 'GOODS-S' and version = '1.0') as labels_left,
       (select count(*) from public.saved_queries where to_jsonb(fields) ? 'GOODS-S'
          and (catalog_version = '1.0' or catalog_version like '%GOODS-S:1.0%'))             as queries_left;
