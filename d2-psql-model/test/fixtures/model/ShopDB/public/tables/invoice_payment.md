# invoice_payment

Platba faktury.

Definice tabulky: [invoice_payment.d2](./invoice_payment.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| invoice_id | uuid | not null, primary_key, foreign_key (invoice.id) | Faktura |
| paid_amount | numeric(10,2) | not null | Zaplacená částka |

## Účel

Vymyšlená data pro testy rozšíření.

## Vztahy

- **invoice_payment** → **[invoice](./invoice.md)**: přes `invoice_id`
