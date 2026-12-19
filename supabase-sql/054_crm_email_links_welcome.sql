-- crm-email-link: "welcome" emails for new CRM accounts (a sign-in link instead of a temporary password)
alter table public.crm_email_links drop constraint if exists crm_email_links_kind_check;
alter table public.crm_email_links add constraint crm_email_links_kind_check check (kind in ('signin', 'reset', 'welcome'));
