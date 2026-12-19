# Honey Palace Marketing & Leads Platform — Public REST API v1

## Authentication
Generate a scoped API key inside the admin dashboard under `/settings` (**Admin-only**). Raw secrets are shown **once** at creation time and stored exclusively as SHA-256 hashes in `api_keys`.

Send the key on every request using one of:
- `Authorization: Bearer hp_live_...`
- `x-api-key: hp_live_...`

Available scopes:
- `leads:read` — read non-deleted CRM leads (`GET /api/v1/leads`)
- `leads:write` — create or deduplicate/merge leads via `upsertLead` (`POST /api/v1/leads`)
- `reports:read` — read reconciled weekly & monthly performance reports (`GET /api/v1/reports`)

---

## Endpoints

### 1. List Leads
`GET /api/v1/leads?limit=50&track=horeca&stage=qualified`

```bash
curl -H "Authorization: Bearer $HP_API_KEY" \
  "https://leads.thehoneypalaceafrica.com/api/v1/leads?limit=25&track=horeca"
```

### 2. Upsert Lead (Phone / Email Dedupe + AI Scoring)
`POST /api/v1/leads`

```bash
curl -X POST "https://leads.thehoneypalaceafrica.com/api/v1/leads" \
  -H "Authorization: Bearer $HP_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Chef Ama Owusu",
    "company": "Labone Artisanal Bistro",
    "phone": "+233244000999",
    "email": "kitchen@labonebistro.example.gh",
    "track": "horeca",
    "interest": "2 x 25L bulk raw honey jerrycans",
    "marketing_consent": true
  }'
```

### 3. Read Reconciled Performance Reports
`GET /api/v1/reports?limit=10`

```bash
curl -H "Authorization: Bearer $HP_API_KEY" \
  "https://leads.thehoneypalaceafrica.com/api/v1/reports?limit=5"
```

---

## Public Booking, Proposals & Webhooks
- **Booking Link:** `GET /book/[slug]` & `POST /api/public/book/[slug]` (books call, moves lead to `meeting`, halts nurture sequences, generates pre-call handoff brief)
- **Proposal E-Sign:** `GET /proposal/[token]` & `POST /api/public/proposal/[token]/sign`
- **Paystack / Mobile Money Webhook:** `POST /api/webhooks/paystack` (verifies `x-paystack-signature` HMAC-SHA512 against `PAYSTACK_SECRET_KEY`, marks quote `paid` and lead `won` on `charge.success`)
- **Automation Webhook (Zapier / n8n / Make):** `POST /api/webhooks/automation` (`x-automation-secret`)
