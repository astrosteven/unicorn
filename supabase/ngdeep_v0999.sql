-- 2026-12-24: NGDEEP release renamed v1.0 -> v0.999 (same catalog, same object ids). NGDEEP has no v1.0.
-- Relabels the rows that record which release a NGDEEP id belongs to. Safe to re-run.
-- (Same pattern as goodss_v0999.sql and goodsn_v0999.sql.)

-- 1. Global inspections and user labels made on the NGDEEP release now called v0.999.
update public.inspections   set version = '0.999' where field = 'NGDEEP' and version = '1.0';
update public.object_labels set version = '0.999' where field = 'NGDEEP' and version = '1.0';

-- 2. Saved queries with explicit per-field versions ("CEERS:1.0,NGDEEP:1.0").
update public.saved_queries
   set catalog_version = replace(catalog_version, 'NGDEEP:1.0', 'NGDEEP:0.999')
 where catalog_version like '%NGDEEP:1.0%';

-- 3. Saved queries holding a plain "1.0" that include NGDEEP: spell out every field, keeping the
--    site's current reading of a plain "1.0" (v1.0 for fields live on 12/2-12/3, else v0.99;
--    GOODS-S (old ids), GOODS-N and NGDEEP now v0.999).
update public.saved_queries q
   set catalog_version = (
     select string_agg(f || ':' || case
              when f in ('GOODS-N','NGDEEP') then '0.999'
              when f = 'GOODS-S' then '0.999'  -- pre-12-24 GOODS-S ids belong to v0.999
              when f in ('CEERS','EGS','PRIMER-UDS','A2744','PRIMER-COSMOS') then '1.0'
              else '0.99' end, ',' order by o)
       from jsonb_array_elements_text(to_jsonb(q.fields)) with ordinality as t(f, o))
 where q.catalog_version = '1.0' and to_jsonb(q.fields) ? 'NGDEEP';

-- Check: all three should be 0.
select (select count(*) from public.inspections   where field = 'NGDEEP' and version = '1.0') as insp_left,
       (select count(*) from public.object_labels where field = 'NGDEEP' and version = '1.0') as labels_left,
       (select count(*) from public.saved_queries where to_jsonb(fields) ? 'NGDEEP'
          and (catalog_version = '1.0' or catalog_version like '%NGDEEP:1.0%'))             as queries_left;
