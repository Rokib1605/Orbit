-- B61-B X03-X05 + G01-G03 gate evaluations behind flags
-- x03_gate/x04_gate/x05_gate/g01_gate/g02_gate/g03_gate
-- (synthetic-only, same pattern as 083). Widens the gate
-- vocabulary only, verdict still has no promoted value,
-- counts/violation counts only. Reaped at expiry
-- (cleanup xgate). Privacy (xGateEvaluations).
ALTER TABLE orbit_x_gate_evaluations
  DROP CONSTRAINT IF EXISTS
    orbit_x_gate_evaluations_gate_check;
ALTER TABLE orbit_x_gate_evaluations
  ADD CONSTRAINT orbit_x_gate_evaluations_gate_check
  CHECK (gate IN ('X01', 'X02', 'X03', 'X04', 'X05',
    'G01', 'G02', 'G03'));
