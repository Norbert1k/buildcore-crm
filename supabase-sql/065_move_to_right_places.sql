-- 065: moves what was already filed (run once, after 064). Safe to run again: finds nothing left to do.
do $$
declare t record; f record; k record; v_n int; v_label text; v_ps uuid; v_key text; v_twin uuid; v_from text; v_same text; v_new uuid;
begin
  -- 1. Orders & Deliveries, RFIs → inside 00. Project Information, next number in the sequence
  for t in select d.* from project_doc_folders d where d.parent_key is null and d.label ~ '^\d+\. (Orders & Deliveries|RFIs)$' order by d.project_id, d.label loop
    select greatest(12, max(substring(label from '^\s*(\d+)')::int)) + 1 into v_n from project_doc_folders where project_id = t.project_id and parent_key = '00-project-information';
    v_label := lpad(coalesce(v_n, 13)::text, 2, '0') || '. ' || regexp_replace(t.label, '^\d+\. ', '');
    update project_doc_folders set parent_key = '00-project-information', label = v_label where id = t.id;
    update project_doc_files set folder_key = '00-project-information', subfolder_key = coalesce(subfolder_key, t.folder_key) where project_id = t.project_id and folder_key = t.folder_key;
  end loop;

  -- 2. One folder per company: Pure Vista = Purevista Ltd; George Lines is Lords' own merchant (same sender, same order numbers)
  for t in select a.project_id, a.folder_key bad, b.folder_key good, a.parent_key par from project_doc_folders a join project_doc_folders b on b.project_id = a.project_id and b.parent_key = a.parent_key
      join project_doc_folders o on o.project_id = a.project_id and o.folder_key = a.parent_key and o.label ~ 'Orders & Deliveries$'
      where (a.label ~ '^\d+\. Pure Vista$' and b.label ~ '^\d+\. Purevista Ltd$') or (a.label ~ '^\d+\. George Lines$' and b.label ~ '^\d+\. Lords Builders Merchants$') loop
    update project_doc_files set subfolder_key = t.good where project_id = t.project_id and subfolder_key = t.bad;
    delete from project_doc_folders where project_id = t.project_id and folder_key = t.bad;
    update project_doc_folders d set label = lpad(x.rn::text, 2, '0') || '. ' || regexp_replace(d.label, '^\d+\. ', '')
      from (select id, row_number() over (order by label) rn from project_doc_folders where project_id = t.project_id and parent_key = t.par) x
      where x.id = d.id and d.label is distinct from lpad(x.rn::text, 2, '0') || '. ' || regexp_replace(d.label, '^\d+\. ', '');
  end loop;

  -- 3. Subcontractor applications (and Garrod's final account, filed as one of our variations) → that subcontractor's own folder
  for f in select d.*, regexp_replace(c.label, '^\d+\. ', '') co from project_doc_files d
        join project_doc_folders o on o.project_id = d.project_id and o.folder_key = d.folder_key and o.parent_key is null and o.label ~ 'Subcontractor Applications$'
        join project_doc_folders c on c.project_id = d.project_id and c.folder_key = d.subfolder_key
      union all select d.*, 'Garrod Construction' from project_doc_files d where d.id = '0b8b3faf-50ad-45de-b4a4-928e532ad34f' loop
    select ps.id into v_ps from project_subcontractors ps join subcontractors s on s.id = ps.subcontractor_id where ps.project_id = f.project_id
      and trim(s.company_name) = case f.co when 'DJR Underfloor Heating Ltd' then 'WarmaDesigns Ltd' else f.co end order by ps.created_at limit 1;
    if v_ps is null then raise exception 'No subcontractor on the job for %', f.co; end if;
    v_from := doc_path(f.project_id, f.folder_key, f.subfolder_key);
    -- The very same file already put there by the team? Then that copy is the one
    select x.id into v_twin from project_sub_files x join storage.objects a on a.bucket_id = 'project-docs' and a.name = x.storage_path
      join storage.objects b on b.bucket_id = 'project-docs' and b.name = f.storage_path
      where x.project_sub_id = v_ps and x.folder_key like 'payment-applications%' and a.metadata->>'eTag' = b.metadata->>'eTag' limit 1;
    v_new := coalesce(v_twin, f.id);
    if v_twin is null then
      v_key := 'payment-applications';
      if f.file_name ~ 'Application for Payment 13' then      -- Garrod has a folder per application
        select folder_key into v_key from project_sub_folders where project_sub_id = v_ps and parent_key = 'payment-applications' and label = 'App 13';
        if v_key is null then
          v_key := 'payment-applications-custom-1798540000000-ap13';
          insert into project_sub_folders (project_id, project_sub_id, parent_key, folder_key, label) values (f.project_id, v_ps, 'payment-applications', v_key, 'App 13');
        end if;
      end if;
      perform set_config('app.moving_files', 'on', true);
      insert into project_sub_files (id, project_id, project_sub_id, folder_key, file_name, file_size, storage_path, direction, notes, created_at)
        values (f.id, f.project_id, v_ps, v_key, f.file_name, f.file_size, f.storage_path, 'received', 'Filed from email (Inbox)' || coalesce(', from ' || (f.meta->>'sender'), ''), f.created_at);
      perform set_config('app.moving_files', 'off', true);
    end if;
    perform set_config('app.moving_files', 'on', true);
    delete from project_doc_files where id = f.id;        -- its place in the list only: the file itself is now the subcontractor's entry above
    perform set_config('app.moving_files', 'off', true);
    insert into file_history (project_id, area, item, item_id, event, name, from_path, to_path, actor_name, by_agent)
      select f.project_id, 'documents', 'file', v_new, 'moved', f.file_name, v_from, sub_path(x.project_sub_id, x.folder_key) || case when v_twin is not null then ' (exact copy of ' || x.file_name || ', already there)' else '' end, 'Filing agent', true
        from project_sub_files x where x.id = v_new;
    update payments set sub_file_id = v_new, doc_file_id = null, updated_at = now(),
      subcontractor_id = coalesce(subcontractor_id, (select subcontractor_id from project_subcontractors where id = v_ps)) where doc_file_id = f.id;
    update intake_items i set filed_to = jsonb_build_object('target', 'sub_file', 'project_id', f.project_id, 'subcontractor_id', ps.subcontractor_id, 'project_sub_id', v_ps, 'sub_file_id', v_new, 'file_id', v_new,
        'label', trim(p.project_name) || ' › ' || regexp_replace(sub_path(v_ps, x.folder_key), '^Subcontractors › ', ''))
      from project_subcontractors ps, projects p, project_sub_files x where ps.id = v_ps and p.id = f.project_id and x.id = v_new and i.filed_to->>'file_id' = f.id::text;
  end loop;
  -- The emptied folders (the database refuses if anything is still inside)
  delete from project_doc_folders c using project_doc_folders o where o.project_id = c.project_id and o.folder_key = c.parent_key and o.parent_key is null and o.label ~ 'Subcontractor Applications$';
  delete from project_doc_folders where parent_key is null and label ~ 'Subcontractor Applications$';

  -- 4. The Inbox's own notes of where orders and RFIs went
  update intake_items i set filed_to = i.filed_to || jsonb_build_object('folder_key', d.folder_key, 'subfolder_key', d.subfolder_key, 'label', trim(p.project_name) || ' › ' || doc_path(d.project_id, d.folder_key, d.subfolder_key))
    from project_doc_files d join projects p on p.id = d.project_id
    where i.doc_type in ('supplier_order', 'rfi') and i.filed_to->>'file_id' = d.id::text and i.filed_to->>'folder_key' is distinct from d.folder_key;
end $$;
