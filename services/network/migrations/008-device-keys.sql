-- Keep the binding even after device revocation.
CREATE TABLE orbit_device_keys (
  device_id uuid PRIMARY KEY REFERENCES orbit_devices(id),
  thumbprint text NOT NULL UNIQUE CHECK (length(thumbprint) = 43)
);
