-- AI output is its own compliance surface (state AI-disclosure statutes), not ADA.
-- Kept as a separate value so compliance reports do not conflate accessibility
-- obligations with AI-transparency obligations.
ALTER TYPE "ComplianceType" ADD VALUE 'AI_DISCLOSURE';
