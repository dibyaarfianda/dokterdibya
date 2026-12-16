-- A draft sent to the supplier becomes 'ordered': its quantities are subtracted from the
-- recommendation until staff mark the goods received (then 'archived').
-- 'ordered' is appended at the end of the ENUM so existing rows keep their value.
ALTER TABLE order_drafts
    MODIFY COLUMN status ENUM('draft','archived','ordered') NOT NULL DEFAULT 'draft',
    ADD COLUMN IF NOT EXISTS ordered_at DATETIME NULL AFTER status;
