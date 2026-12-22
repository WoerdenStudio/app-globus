-- Nom et prénom du collaborateur Globus ayant programmé la livraison
-- (obligatoire dans le formulaire, vide pour les anciennes commandes)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ordered_by_name TEXT;
