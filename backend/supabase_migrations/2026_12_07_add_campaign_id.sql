-- Safe, additive Supabase migration. Apply manually through the Supabase SQL Editor
-- after backing up the project. Existing delivery rows remain untouched and NULL.
ALTER TABLE public.daily_entitlements
  ADD COLUMN IF NOT EXISTS campaign_id UUID;

ALTER TABLE public.deliveries
  ADD COLUMN IF NOT EXISTS campaign_id UUID;

ALTER TYPE public.verification_method_enum
  ADD VALUE IF NOT EXISTS 'fingerprint_zk4500';

CREATE INDEX IF NOT EXISTS idx_daily_entitlements_campaign
  ON public.daily_entitlements(campaign_id);

CREATE INDEX IF NOT EXISTS idx_deliveries_campaign
  ON public.deliveries(campaign_id);
