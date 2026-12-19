-- Seed default message templates across all four tracks (idempotent via message_templates_name_uniq)

insert into message_templates (name, track, channel, body) values
(
  'B2C welcome + coupon',
  'b2c',
  'whatsapp',
  'Hi {{name}}! Thanks for your interest in The Honey Palace Africa. Here is your 5 Home Tests to Spot Fake Honey guide + 10% off your first order with code WELCOME10. Raw, FDA & Halal certified Ghanaian honey, delivered to your door.'
),
(
  'HoReCa sample offer',
  'horeca',
  'whatsapp',
  'Hello {{name}}, this is The Honey Palace Africa. We supply FDA/GSA-certified raw honey to hotels, cafes and supermarkets with monthly restock and official tax invoices. May we send you our wholesale rate card and a tasting sample kit?'
),
(
  'Manufacturer spec pack',
  'manufacturer',
  'email',
  'Dear {{name}}, thank you for your enquiry. Attached is our wholesale spec sheet and FDA/GSA/Halal compliance pack. We supply 25L jerrycans through to metric-ton drums plus pure beeswax. What monthly volume are you considering?'
),
(
  'CSR / beekeeping intro',
  'csr_beekeeping',
  'email',
  'Dear {{name}}, The Honey Palace Africa has trained 3,000+ smallholder beekeepers and deployed 5,000+ modern hives, with partners including GIZ. We would love to share our impact brochure and discuss a turnkey apiary programme.'
)
on conflict (name) do nothing;
