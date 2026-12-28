-- Filing record: every file or folder added, moved, renamed or deleted in a job's
-- Documents or Handover is written down by the database itself — whoever or
-- whatever did it (a person, the filing agent, a script). Nobody can edit or
-- delete an entry. Shown in the CRM on Project › Documents / Handover ("Filing record").
-- Nothing here changes a file: if the record can't be written, the filing still goes through.

create table if not exists public.file_history (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  project_id  uuid,
  area        text not null check (area in ('documents', 'handover')),
  item        text not null check (item in ('file', 'folder')),
  item_id     uuid,
  event       text not null check (event in ('on file', 'added', 'moved', 'renamed', 'moved and renamed', 'new version', 'deleted')),
  name        text not null,
  old_name    text,
  from_path   text,
  to_path     text,
  actor       uuid,
  actor_name  text not null,
  by_agent    boolean not null default false
);
create index if not exists file_history_project_idx on public.file_history (project_id, id desc);
create index if not exists file_history_item_idx on public.file_history (item_id);

-- The fixed folders, as people see them
create or replace function public.doc_folder_name(k text) returns text language sql immutable as $$
  select case k
    when '00-project-information' then '00. Project Information' when '01-project-order' then '01. Project Order'
    when '02-payment-application' then '02. Payment Application' when '03-payment-notice' then '03. Payment Notice (Client)'
    when '04-variations' then '04. Variations' when '05-progress-report' then '05. Project Progress Report'
    when '06-project-programme' then '06. Project Programme'
    when 'drawings' then '01. Drawings' when 'reports' then '02. Surveys & Reports' when 'csa' then '03. CSA'
    when 'cff' then '04. CFF - Cashflow Forecast' when 'f10' then '05. F10' when 'hs' then '06. Health & Safety'
    when 'pci' then '07. PCI — Pre-Construction Information' when 'cpp' then '08. CPP — Construction Phase Plan'
    when 'planning' then '09. Planning' when 'utilities' then '10. Utilities' when 'meetings' then '11. Meetings'
    when 'photos' then '12. Project Photos'
    when 'cff-archive' then 'CFF archive' when 'case_study' then 'Case study'
    when '04-project-programme' then 'Project Programme (old folder)' when '05-project-programme' then 'Project Programme (old folder)' end
$$;

-- Names of the Handover folders (the template in HSHandover.jsx) not listed yet
insert into public.hs_folder_paths (folder_key, full_path)
select v.k, v.p from (values
  ('s1', 'Section 1 | H&S File'),
  ('s10', 'Section 10 | Operating Documents'),
  ('s10-1', 'Section 10 | Operating Documents/10.1 Operating Records'),
  ('s11', 'Section 11 | Certificates'),
  ('s11-1', 'Section 11 | Certificates/11.1 Building Control & Building Insurance'),
  ('s11-1-01', 'Section 11 | Certificates/11.1 Building Control & Building Insurance/01. Flats Certs'),
  ('s11-1-02', 'Section 11 | Certificates/11.1 Building Control & Building Insurance/02. Building Insurance'),
  ('s11-10', 'Section 11 | Certificates/11.10 Fire Stopping Certificate'),
  ('s11-11', 'Section 11 | Certificates/11.11 Water Efficiency Certs (Block)'),
  ('s11-12', 'Section 11 | Certificates/11.12 Planning Approval & Condition Sign Off'),
  ('s11-2', 'Section 11 | Certificates/11.2 Emergency Lighting Safety Certificate'),
  ('s11-2-01', 'Section 11 | Certificates/11.2 Emergency Lighting Safety Certificate/01. Communal Lighting'),
  ('s11-2-02', 'Section 11 | Certificates/11.2 Emergency Lighting Safety Certificate/02. Emergency Lighting'),
  ('s11-3', 'Section 11 | Certificates/11.3 Electrical Safety Certificate'),
  ('s11-3-01', 'Section 11 | Certificates/11.3 Electrical Safety Certificate/01. EICR'),
  ('s11-4', 'Section 11 | Certificates/11.4 Fire Alarm Certificate'),
  ('s11-4-01', 'Section 11 | Certificates/11.4 Fire Alarm Certificate/01. Commissioning Certificates'),
  ('s11-5', 'Section 11 | Certificates/11.5 AOV & Smoke Shaft'),
  ('s11-6', 'Section 11 | Certificates/11.6 Dry Riser Commissioning'),
  ('s11-7', 'Section 11 | Certificates/11.7 Lift Commissioning'),
  ('s11-7-01', 'Section 11 | Certificates/11.7 Lift Commissioning/01. Declarations & Test Certs'),
  ('s11-7-02', 'Section 11 | Certificates/11.7 Lift Commissioning/02. Lift'),
  ('s11-7-02-01', 'Section 11 | Certificates/11.7 Lift Commissioning/02. Lift/01. Owner Manual'),
  ('s11-7-02-02', 'Section 11 | Certificates/11.7 Lift Commissioning/02. Lift/02. Drawings'),
  ('s11-7-02-03', 'Section 11 | Certificates/11.7 Lift Commissioning/02. Lift/03. Service Contact Details'),
  ('s11-8', 'Section 11 | Certificates/11.8 Energy Performance Certificates & SAP'),
  ('s11-8-01', 'Section 11 | Certificates/11.8 Energy Performance Certificates & SAP/01. EPCs'),
  ('s11-8-02', 'Section 11 | Certificates/11.8 Energy Performance Certificates & SAP/02. SAPs'),
  ('s11-9', 'Section 11 | Certificates/11.9 Air & Sound Test Certificates'),
  ('s11-9-01', 'Section 11 | Certificates/11.9 Air & Sound Test Certificates/01. MVHR Air Test'),
  ('s11-9-02', 'Section 11 | Certificates/11.9 Air & Sound Test Certificates/02. Air Permeability Test'),
  ('s11-9-03', 'Section 11 | Certificates/11.9 Air & Sound Test Certificates/03. Sound Test'),
  ('s2', 'Section 2 | Project Directory'),
  ('s3', 'Section 3 | Record Drawings'),
  ('s3-1', 'Section 3 | Record Drawings/3.1 As Built Drawings'),
  ('s3-1-01', 'Section 3 | Record Drawings/3.1 As Built Drawings/01. Superseded'),
  ('s3-1-02', 'Section 3 | Record Drawings/3.1 As Built Drawings/02. Unclassified'),
  ('s3-1-03', 'Section 3 | Record Drawings/3.1 As Built Drawings/03. Floor Plans'),
  ('s3-1-04', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings'),
  ('s3-1-04-01', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/01. Superseded'),
  ('s3-1-04-02', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/02. Unclassified'),
  ('s3-1-04-03', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/03. Fire Strategy'),
  ('s3-1-04-04', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/04. Ceiling Layout'),
  ('s3-1-04-05', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/05. Floor Setting Out Plan'),
  ('s3-1-04-06', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/06. Floor Finishes'),
  ('s3-1-04-07', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/07. Internal Wall Type'),
  ('s3-1-04-08', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/08. External Wall Type'),
  ('s3-1-04-09', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/09. Window and Door Code'),
  ('s3-1-04-10', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/10. External Wall Setting Out'),
  ('s3-1-04-11', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/11. Cavity Barrier Locations'),
  ('s3-1-04-12', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/12. Proposed Stair Core'),
  ('s3-1-04-13', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/13. Service Hole Setting Out'),
  ('s3-1-04-14', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/14. Slab Setting Out'),
  ('s3-1-04-15', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/04. Floor Plans'),
  ('s3-1-04-16', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/05. Elevations'),
  ('s3-1-04-17', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/17. Block Slab Edge'),
  ('s3-1-04-18', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/18. Angled Brick Bay'),
  ('s3-1-04-19', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/19. Lift Plan'),
  ('s3-1-04-20', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/20. Sections AA BB CC'),
  ('s3-1-04-21', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/21. Window Head Cill & Jamb'),
  ('s3-1-04-22', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/22. Roof Detail & Type'),
  ('s3-1-04-23', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/23. Special Shaped Bricks'),
  ('s3-1-04-24', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/24. Bolt on Balcony'),
  ('s3-1-04-25', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/25. Terrace'),
  ('s3-1-04-26', 'Section 3 | Record Drawings/3.1 As Built Drawings/04. Drawings/26. Lift Overrun Junction'),
  ('s3-1-05', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings'),
  ('s3-1-05-01', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/01. Floor Area Measure'),
  ('s3-1-05-02', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/01. Superseded'),
  ('s3-1-05-03', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/02. Unclassified'),
  ('s3-1-05-04', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/04. External Wall Detail'),
  ('s3-1-05-05', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/05. External Doors'),
  ('s3-1-05-06', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/06. Internal Doors'),
  ('s3-1-05-07', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/03. Windows'),
  ('s3-1-05-08', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/08. Substation'),
  ('s3-1-05-09', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/09. Bathroom & Showers (Elevations)'),
  ('s3-1-05-10', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/10. Internal Wall Types'),
  ('s3-1-05-11', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/11. Separating Floor Types'),
  ('s3-1-05-12', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/12. AOV Hatch'),
  ('s3-1-05-13', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/13. Site Setting Out Plan'),
  ('s3-1-05-14', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/14. Site Setting Out Externals'),
  ('s3-1-05-15', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/15. Soffit Detail - Brick Wall'),
  ('s3-1-05-16', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/16. Stone Detail External'),
  ('s3-1-05-17', 'Section 3 | Record Drawings/3.1 As Built Drawings/05. General Drawings/17. Brickwork Detail External'),
  ('s3-2', 'Section 3 | Record Drawings/3.2 Soft & Hard Landscaping'),
  ('s3-3', 'Section 3 | Record Drawings/3.3 Services Drawings'),
  ('s3-4', 'Section 3 | Record Drawings/3.4 Sprinkler'),
  ('s4', 'Section 4 | Construction Materials'),
  ('s4-1', 'Section 4 | Construction Materials/4.1 Schedule of Equipment'),
  ('s4-1-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions'),
  ('s4-1-01-00', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/01. Unclassified'),
  ('s4-1-01-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/01. Siniat'),
  ('s4-1-01-01-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/01. Siniat/01. Blue - Sound'),
  ('s4-1-01-01-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/01. Siniat/02. Pink - Fire'),
  ('s4-1-01-01-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/01. Siniat/03. Green - Moisture'),
  ('s4-1-01-01-04', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/01. Siniat/04. White - Standard'),
  ('s4-1-01-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/02. Knauf'),
  ('s4-1-01-02-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/02. Knauf/01. Blue - Sound'),
  ('s4-1-01-02-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/02. Knauf/02. Pink - Fire'),
  ('s4-1-01-02-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/02. Knauf/03. Green - Moisture'),
  ('s4-1-01-02-04', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/02. Knauf/04. White - Standard'),
  ('s4-1-01-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/01. Walls & Partitions/03. British Gypsum'),
  ('s4-1-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/02. Doors'),
  ('s4-1-02-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/02. Doors/01. Door Closer'),
  ('s4-1-02-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/02. Doors/01. Ironmongery'),
  ('s4-1-02-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/02. Doors/02. Doors'),
  ('s4-1-02-04', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/02. Doors/04. Door Handles'),
  ('s4-1-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/03. Smoke Shaft'),
  ('s4-1-04', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/03. Roofing'),
  ('s4-1-05', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/04. Radiators'),
  ('s4-1-05-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/04. Radiators/01. Mylek Rads'),
  ('s4-1-05-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/04. Radiators/01. Bathrooms'),
  ('s4-1-06', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/05. Plumbing'),
  ('s4-1-06-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/05. Plumbing/01. SVPs & RWPs'),
  ('s4-1-06-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/05. Plumbing/02. Booster Set with Enhanced Controls'),
  ('s4-1-06-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/05. Plumbing/01. Gas Safe Certificates'),
  ('s4-1-07', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/06. Electrical'),
  ('s4-1-07-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/06. Electrical/01. CCTV'),
  ('s4-1-07-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/06. Electrical/02. Electric'),
  ('s4-1-07-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/06. Electrical/03. Intercom'),
  ('s4-1-08', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/08. Mastics'),
  ('s4-1-09', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/07. Insulation'),
  ('s4-1-10', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/10. Lintels'),
  ('s4-1-11', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/08. Bathrooms'),
  ('s4-1-12', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/12. PV Panels'),
  ('s4-1-13', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/13. Pipe Lagging'),
  ('s4-1-14', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/09. MVHR'),
  ('s4-1-15', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/15. Cylinders'),
  ('s4-1-16', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/10. Flooring'),
  ('s4-1-17', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/17. Fire Foam'),
  ('s4-1-18', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/11. Lifts'),
  ('s4-1-18-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/11. Lifts/01. Maintenance Agreement'),
  ('s4-1-18-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/11. Lifts/02. Lift'),
  ('s4-1-18-02-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/11. Lifts/02. Lift/01. Owner Manual'),
  ('s4-1-18-02-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/11. Lifts/02. Lift/02. Declarations & Test Certs'),
  ('s4-1-18-02-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/11. Lifts/02. Lift/03. Drawings'),
  ('s4-1-18-02-04', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/11. Lifts/02. Lift/04. Service Contact Details'),
  ('s4-1-19', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/12. Lighting'),
  ('s4-1-20', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/13. Landscaping'),
  ('s4-1-21', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/21. Lightning Conductor'),
  ('s4-1-22', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/22. Plantroom Tanks'),
  ('s4-1-23', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/14. Windows'),
  ('s4-1-23-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/14. Windows/01. Acoustics Specs'),
  ('s4-1-23-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/14. Windows/02. Design Specs'),
  ('s4-1-23-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/14. Windows/03. Cills'),
  ('s4-1-24', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/15. Brickwork'),
  ('s4-1-24-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/15. Brickwork/01. Bricks'),
  ('s4-1-24-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/15. Brickwork/02. Mortar'),
  ('s4-1-25', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/16. Kitchens'),
  ('s4-1-26', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/26. Wardrobes'),
  ('s4-1-27', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/27. Access Panels'),
  ('s4-1-28', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/28. Bike & Bin Store (External)'),
  ('s4-1-29', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/29. Balcony'),
  ('s4-1-29-01', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/29. Balcony/01. As-Built GAs'),
  ('s4-1-29-02', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/29. Balcony/02. COSHH'),
  ('s4-1-29-03', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/29. Balcony/03. Structural Calculations'),
  ('s4-1-30', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/17. Fire System'),
  ('s4-1-31', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/31. Sprinklers'),
  ('s4-1-32', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/18. Residents Information'),
  ('s4-1-33', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/33. Fire Sealant & Paint'),
  ('s4-1-34', 'Section 4 | Construction Materials/4.1 Schedule of Equipment/19. HVAC'),
  ('s5', 'Section 5 | Health and Safety'),
  ('s5-1', 'Section 5 | Health and Safety/5.1 Site Investigations, Environmental Reports & Soil Remediation'),
  ('s5-2', 'Section 5 | Health and Safety/5.2 Site Waste Management Plan (Record Information)'),
  ('s6', 'Section 6 | Structural Design'),
  ('s6-1', 'Section 6 | Structural Design/6.1 Structural Designs - Principle'),
  ('s6-2', 'Section 6 | Structural Design/6.2 Structural Engineer'),
  ('s7', 'Section 7 | Services'),
  ('s7-1', 'Section 7 | Services/7.1 Services Overview'),
  ('s7-1-01', 'Section 7 | Services/7.1 Services Overview/01. As Built Drawings'),
  ('s7-1-01-01', 'Section 7 | Services/7.1 Services Overview/01. As Built Drawings/01. Floor Plans'),
  ('s7-1-01-02', 'Section 7 | Services/7.1 Services Overview/01. As Built Drawings/02. Roof'),
  ('s7-1-02', 'Section 7 | Services/7.1 Services Overview/02. As Built - Fire'),
  ('s7-1-02-01', 'Section 7 | Services/7.1 Services Overview/02. As Built - Fire/01. Unclassified'),
  ('s7-1-02-02', 'Section 7 | Services/7.1 Services Overview/02. As Built - Fire/02. As Fitted Drawings - As Wired Devices'),
  ('s7-1-02-03', 'Section 7 | Services/7.1 Services Overview/02. As Built - Fire/03. Fire Strategy'),
  ('s7-1-02-04', 'Section 7 | Services/7.1 Services Overview/02. As Built - Fire/04. Fire System Data'),
  ('s7-1-02-04-01', 'Section 7 | Services/7.1 Services Overview/02. As Built - Fire/04. Fire System Data/01. Data Sheets'),
  ('s7-1-03', 'Section 7 | Services/7.1 Services Overview/02. Utilities'),
  ('s7-1-03-01', 'Section 7 | Services/7.1 Services Overview/02. Utilities/01. Electrical'),
  ('s7-1-03-02', 'Section 7 | Services/7.1 Services Overview/02. Utilities/02. Fibre'),
  ('s8', 'Section 8 | O&M Manuals'),
  ('s8-1', 'Section 8 | O&M Manuals/8.1 Residents Information Pack'),
  ('s8-2', 'Section 8 | O&M Manuals/8.2 Façade & Roof Maintenance Information'),
  ('s8-3', 'Section 8 | O&M Manuals/8.3 Cleaning and Maintenance'),
  ('s8-4', 'Section 8 | O&M Manuals/8.4 Catalogue - All'),
  ('s8-4-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions'),
  ('s8-4-01-00', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/01. Unclassified'),
  ('s8-4-01-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/01. Siniat'),
  ('s8-4-01-01-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/01. Siniat/01. Blue - Sound'),
  ('s8-4-01-01-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/01. Siniat/02. Pink - Fire'),
  ('s8-4-01-01-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/01. Siniat/03. Green - Moisture'),
  ('s8-4-01-01-04', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/01. Siniat/04. White - Standard'),
  ('s8-4-01-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/02. Knauf'),
  ('s8-4-01-02-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/02. Knauf/01. Blue - Sound'),
  ('s8-4-01-02-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/02. Knauf/02. Pink - Fire'),
  ('s8-4-01-02-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/02. Knauf/03. Green - Moisture'),
  ('s8-4-01-02-04', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/02. Knauf/04. White - Standard'),
  ('s8-4-01-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/01. Walls & Partitions/03. British Gypsum'),
  ('s8-4-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/02. Doors'),
  ('s8-4-02-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/02. Doors/01. Door Closer'),
  ('s8-4-02-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/02. Doors/01. Ironmongery'),
  ('s8-4-02-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/02. Doors/02. Doors'),
  ('s8-4-02-04', 'Section 8 | O&M Manuals/8.4 Catalogue - All/02. Doors/04. Door Handles'),
  ('s8-4-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/03. Smoke Shaft'),
  ('s8-4-04', 'Section 8 | O&M Manuals/8.4 Catalogue - All/03. Roof'),
  ('s8-4-05', 'Section 8 | O&M Manuals/8.4 Catalogue - All/04. Radiators'),
  ('s8-4-06', 'Section 8 | O&M Manuals/8.4 Catalogue - All/05. Plumbing'),
  ('s8-4-06-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/05. Plumbing/01. SVPs & RWPs'),
  ('s8-4-06-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/05. Plumbing/02. Booster Set with Enhanced Controls'),
  ('s8-4-06-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/05. Plumbing/01. Gas Safe Certificates'),
  ('s8-4-07', 'Section 8 | O&M Manuals/8.4 Catalogue - All/06. Electrical'),
  ('s8-4-07-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/06. Electrical/01. CCTV'),
  ('s8-4-07-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/06. Electrical/02. Electric'),
  ('s8-4-07-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/06. Electrical/03. Intercom'),
  ('s8-4-08', 'Section 8 | O&M Manuals/8.4 Catalogue - All/08. Mastics'),
  ('s8-4-09', 'Section 8 | O&M Manuals/8.4 Catalogue - All/07. Insulation'),
  ('s8-4-10', 'Section 8 | O&M Manuals/8.4 Catalogue - All/10. Lintels'),
  ('s8-4-11', 'Section 8 | O&M Manuals/8.4 Catalogue - All/08. Bathrooms'),
  ('s8-4-12', 'Section 8 | O&M Manuals/8.4 Catalogue - All/12. PV Panels'),
  ('s8-4-13', 'Section 8 | O&M Manuals/8.4 Catalogue - All/13. Power On'),
  ('s8-4-13-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/13. Power On/01. Electrical Design Pack'),
  ('s8-4-13-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/13. Power On/02. Fibre'),
  ('s8-4-13-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/13. Power On/03. Electrical Design Pack'),
  ('s8-4-14', 'Section 8 | O&M Manuals/8.4 Catalogue - All/14. Pipe Lagging'),
  ('s8-4-15', 'Section 8 | O&M Manuals/8.4 Catalogue - All/09. MVHR'),
  ('s8-4-16', 'Section 8 | O&M Manuals/8.4 Catalogue - All/16. Cylinders'),
  ('s8-4-17', 'Section 8 | O&M Manuals/8.4 Catalogue - All/10. Flooring'),
  ('s8-4-17-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/10. Flooring/01. Tiles'),
  ('s8-4-17-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/10. Flooring/02. Carpet Tile'),
  ('s8-4-18', 'Section 8 | O&M Manuals/8.4 Catalogue - All/18. Fire Foam'),
  ('s8-4-19', 'Section 8 | O&M Manuals/8.4 Catalogue - All/11. Lifts'),
  ('s8-4-19-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/11. Lifts/01. Maintenance Agreement'),
  ('s8-4-19-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/11. Lifts/02. Lift'),
  ('s8-4-19-02-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/11. Lifts/02. Lift/01. Owner Manual'),
  ('s8-4-19-02-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/11. Lifts/02. Lift/02. Declarations & Test Certs'),
  ('s8-4-19-02-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/11. Lifts/02. Lift/03. Drawings'),
  ('s8-4-19-02-04', 'Section 8 | O&M Manuals/8.4 Catalogue - All/11. Lifts/02. Lift/04. Service Contact Details'),
  ('s8-4-20', 'Section 8 | O&M Manuals/8.4 Catalogue - All/12. Lighting'),
  ('s8-4-21', 'Section 8 | O&M Manuals/8.4 Catalogue - All/13. Landscaping'),
  ('s8-4-22', 'Section 8 | O&M Manuals/8.4 Catalogue - All/22. Lightning Conductor'),
  ('s8-4-23', 'Section 8 | O&M Manuals/8.4 Catalogue - All/23. Plantroom Tanks'),
  ('s8-4-24', 'Section 8 | O&M Manuals/8.4 Catalogue - All/14. Windows'),
  ('s8-4-24-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/14. Windows/01. Acoustics Specs'),
  ('s8-4-24-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/14. Windows/02. Design Spec'),
  ('s8-4-24-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/14. Windows/03. Cills'),
  ('s8-4-25', 'Section 8 | O&M Manuals/8.4 Catalogue - All/15. Brickwork'),
  ('s8-4-25-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/15. Brickwork/01. Bricks'),
  ('s8-4-25-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/15. Brickwork/02. Mortar'),
  ('s8-4-26', 'Section 8 | O&M Manuals/8.4 Catalogue - All/16. Kitchens'),
  ('s8-4-27', 'Section 8 | O&M Manuals/8.4 Catalogue - All/27. Wardrobes'),
  ('s8-4-28', 'Section 8 | O&M Manuals/8.4 Catalogue - All/28. Access Panels'),
  ('s8-4-29', 'Section 8 | O&M Manuals/8.4 Catalogue - All/29. Bike & Bin Store (External)'),
  ('s8-4-30', 'Section 8 | O&M Manuals/8.4 Catalogue - All/30. Balcony'),
  ('s8-4-30-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/30. Balcony/01. As-Built GAs'),
  ('s8-4-30-02', 'Section 8 | O&M Manuals/8.4 Catalogue - All/30. Balcony/02. COSHH'),
  ('s8-4-30-03', 'Section 8 | O&M Manuals/8.4 Catalogue - All/30. Balcony/03. Structural Calculations'),
  ('s8-4-31', 'Section 8 | O&M Manuals/8.4 Catalogue - All/17. Fire System'),
  ('s8-4-31-01', 'Section 8 | O&M Manuals/8.4 Catalogue - All/17. Fire System/01. Data Sheets'),
  ('s8-4-32', 'Section 8 | O&M Manuals/8.4 Catalogue - All/32. Sprinklers'),
  ('s8-4-33', 'Section 8 | O&M Manuals/8.4 Catalogue - All/18. Residents Information'),
  ('s8-4-34', 'Section 8 | O&M Manuals/8.4 Catalogue - All/34. Fire Sealant & Paint'),
  ('s8-4-35', 'Section 8 | O&M Manuals/8.4 Catalogue - All/19. HVAC'),
  ('s8-4-36', 'Section 8 | O&M Manuals/8.4 Catalogue - All/36. Paint'),
  ('s8-4-37', 'Section 8 | O&M Manuals/8.4 Catalogue - All/37. OFNL'),
  ('s9', 'Section 9 | Commissioning Documents'),
  ('s9-1', 'Section 9 | Commissioning Documents/9.1 Commissioning Records (Part 1)'),
  ('s9-2', 'Section 9 | Commissioning Documents/9.2 Commissioning Records (Part 2)')
) v(k, p) where not exists (select 1 from public.hs_folder_paths h where h.folder_key = v.k);

-- "00. Project Information › 01. Drawings › 03. KSA – Structural"
create or replace function public.doc_path(p uuid, top text, sub text) returns text
language plpgsql stable security definer set search_path = public as $$
declare k text := sub; parts text[] := '{}'; lbl text; par text; n int := 0;
begin
  while k is not null and k <> '' and k is distinct from top and n < 20 loop
    n := n + 1; lbl := null; par := null;
    select f.label, f.parent_key into lbl, par from project_doc_folders f where f.project_id = p and f.folder_key = k limit 1;
    parts := coalesce(lbl, doc_folder_name(k), '(deleted folder)') || parts;
    k := par;
  end loop;
  if top is not null then
    lbl := null;
    select f.label into lbl from project_doc_folders f where f.project_id = p and f.folder_key = top limit 1;
    parts := coalesce(doc_folder_name(top), lbl, top) || parts;
  end if;
  return array_to_string(parts, ' › ');
end $$;

create or replace function public.hs_path(p uuid, k0 text) returns text
language plpgsql stable security definer set search_path = public as $$
declare k text := k0; parts text[] := '{}'; lbl text; par text; n int := 0;
begin
  if k0 = '_inbox' then return 'Kept out of the handover'; end if;
  while k is not null and k <> '' and n < 20 loop
    n := n + 1; lbl := null; par := null;
    select f.label, f.parent_key into lbl, par from hs_folders f where f.project_id = p and f.folder_key = k limit 1;
    if lbl is null then
      select replace(h.full_path, '/', ' › ') into lbl from hs_folder_paths h where h.folder_key = k limit 1;
      parts := coalesce(lbl, k) || parts; exit;
    end if;
    parts := lbl || parts; k := par;
  end loop;
  return array_to_string(parts, ' › ');
end $$;

create or replace function public.log_filing() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  r jsonb := coalesce(n, o);
  hand boolean := tg_table_name like 'hs_%';
  fold boolean := tg_table_name like '%folders';
  p uuid := (r->>'project_id')::uuid;
  nm text; onm text; fp text; tp text; ev text; who uuid := auth.uid(); wname text;
begin
  nm := coalesce(r->>case when fold then 'label' else 'file_name' end, '(no name)');
  if o is not null then
    onm := o->>case when fold then 'label' else 'file_name' end;
    fp := case when hand then hs_path(p, o->>case when fold then 'parent_key' else 'folder_key' end)
               when fold then doc_path(p, null, o->>'parent_key')
               else doc_path(p, o->>'folder_key', o->>'subfolder_key') end;
  end if;
  if n is not null then
    tp := case when hand then hs_path(p, n->>case when fold then 'parent_key' else 'folder_key' end)
               when fold then doc_path(p, null, n->>'parent_key')
               else doc_path(p, n->>'folder_key', n->>'subfolder_key') end;
  end if;
  if tg_op = 'INSERT' then ev := 'added';
  elsif tg_op = 'DELETE' then ev := 'deleted';
  else
    ev := case
      when fp is distinct from tp and onm is distinct from nm then 'moved and renamed'
      when fp is distinct from tp then 'moved'
      when onm is distinct from nm then 'renamed'
      when not fold and (o->>'storage_path') is distinct from (n->>'storage_path') then 'new version' end;
    if ev is null then return null; end if;      -- nothing about its place or name changed
  end if;
  select coalesce(nullif(full_name, ''), email) into wname from profiles where id = who;
  insert into file_history (project_id, area, item, item_id, event, name, old_name, from_path, to_path, actor, actor_name, by_agent)
  values (p, case when hand then 'handover' else 'documents' end, case when fold then 'folder' else 'file' end, (r->>'id')::uuid, ev, nm,
          case when onm is distinct from nm then onm end, fp, tp, who, coalesce(wname, case when who is null then 'Filing agent' else 'Unknown user' end), who is null);
  return null;
exception when others then
  raise warning 'filing record not written: %', sqlerrm;   -- never stop the filing itself
  return null;
end $$;

drop trigger if exists filing_record on public.project_doc_files;
create trigger filing_record after insert or delete or update of file_name, folder_key, subfolder_key, storage_path, project_id on public.project_doc_files for each row execute function public.log_filing();
drop trigger if exists filing_record on public.project_doc_folders;
create trigger filing_record after insert or delete or update of label, parent_key, project_id on public.project_doc_folders for each row execute function public.log_filing();
drop trigger if exists filing_record on public.hs_files;
create trigger filing_record after insert or delete or update of file_name, folder_key, storage_path, project_id on public.hs_files for each row execute function public.log_filing();
drop trigger if exists filing_record on public.hs_folders;
create trigger filing_record after insert or delete or update of label, parent_key, project_id on public.hs_folders for each row execute function public.log_filing();

-- Read-only for staff; no one (not even the agents) can change or remove an entry
alter table public.file_history enable row level security;
drop policy if exists "Staff read the filing record" on public.file_history;
create policy "Staff read the filing record" on public.file_history for select to authenticated using (public.is_crm_staff());
revoke all on public.file_history from anon, authenticated, service_role;
grant select on public.file_history to authenticated, service_role;
create or replace function public.file_history_locked() returns trigger language plpgsql as $$
begin raise exception 'The filing record can''t be changed'; end $$;
drop trigger if exists locked on public.file_history;
create trigger locked before update or delete on public.file_history for each row execute function public.file_history_locked();
revoke execute on function public.doc_path(uuid, text, text), public.hs_path(uuid, text), public.log_filing() from public, anon, authenticated;

-- Starting point: where everything stands today (once)
insert into public.file_history (at, project_id, area, item, item_id, event, name, to_path, actor_name, by_agent)
select f.created_at, f.project_id, 'documents', 'file', f.id, 'on file', f.file_name, doc_path(f.project_id, f.folder_key, f.subfolder_key), 'Before the record began', false
  from public.project_doc_files f where not exists (select 1 from public.file_history where event = 'on file' and area = 'documents')
 order by f.created_at;
insert into public.file_history (at, project_id, area, item, item_id, event, name, to_path, actor_name, by_agent)
select f.created_at, f.project_id, 'handover', 'file', f.id, 'on file', f.file_name, hs_path(f.project_id, f.folder_key), 'Before the record began', false
  from public.hs_files f where not exists (select 1 from public.file_history where event = 'on file' and area = 'handover')
 order by f.created_at;

notify pgrst, 'reload schema';
select area, event, count(*) from public.file_history group by 1, 2;
