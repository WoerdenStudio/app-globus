-- Entreprise du destinataire (facultatif)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS client_company TEXT;
