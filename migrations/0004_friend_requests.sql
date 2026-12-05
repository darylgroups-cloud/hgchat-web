ALTER TABLE contacts ADD COLUMN status TEXT NOT NULL DEFAULT 'accepted';
CREATE INDEX IF NOT EXISTS idx_contacts_target_status ON contacts(contact_user_id, status);
