-- Private account read state (inbox unread) is separate from the public
-- receipt cursor. Turning receipts off must not prevent clearing unread,
-- and turning them back on must not disclose progress recorded while off.
CREATE TABLE orbit_private_reads (
  room_id uuid NOT NULL,
  account_id uuid NOT NULL,
  through integer NOT NULL CHECK (through > 0),
  PRIMARY KEY (room_id, account_id),
  FOREIGN KEY (room_id, account_id) REFERENCES orbit_members(room_id, account_id),
  FOREIGN KEY (room_id, through) REFERENCES orbit_events(room_id, seq)
);
INSERT INTO orbit_private_reads(room_id,account_id,through)
SELECT room_id,account_id,through FROM orbit_receipts;
