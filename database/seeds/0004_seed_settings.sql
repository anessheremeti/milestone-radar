-- Initial application settings (non-secret). Mirrors server/src/repositories/defaults.js.
insert into public.app_settings (id, settings) values (1, '{
  "scoring": {
    "weights": { "confidence": 0.30, "explicitness": 0.25, "offering_relevance": 0.25, "context_sufficiency": 0.20 },
    "offeringRelevance": { "home_purchase": 0.9, "marriage": 0.8, "new_business": 0.7, "new_family_responsibilities": 1.0, "other_life_transition": 0.5 },
    "minConfidence": 0.7
  },
  "retention": { "candidateDays": 14, "holdDays": 3, "suppressionDays": 90, "auditDays": 365 },
  "search": { "language": "en", "maxResultsPerRun": 200,
              "defaultQueries": ["\"first home\"", "\"got married\"", "\"own business\"", "baby", "\"new job\"", "house", "wedding"] },
  "brand": { "companyName": "AMANET", "senderSignature": "— The AMANET team",
             "guidelines": ["Plain, friendly language; no jargon.", "One idea per message; offer information, never a hard sell.", "Always respect a lack of response as a \"no\"."] },
  "jurisdiction": { "market": "Unconfigured", "note": "Target market must be set by compliance. Never inferred from posts." }
}'::jsonb)
on conflict (id) do nothing;

-- Promote your first admin after they sign up (replace the email):
-- update public.profiles set role = 'admin' where email = 'admin@your-company.example';
