# event_log

Událost z aplikace.

Definice tabulky: [event_log.d2](./event_log.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| id | uuid | not null, primary_key | Identifikátor |
| timestamp | timestamp | not null, primary_key | `createdAt` události |
| customer_id | uuid | not null | Odběratel z jiné databáze |
| invoice_id | uuid | null | Faktura z jiné databáze |
| hypertable | by_range('timestamp', INTERVAL '1 month') | if_not_exists = true, create_default_indexes = true | Dělení podle času |

## Účel

Vymyšlená data pro testy rozšíření.

## Vztahy

- **event_log** → **[customer](../../../ShopDB/public/tables/customer.md)**: přes `customer_id`
- **event_log** → **[invoice](../../../ShopDB/public/tables/invoice.md)**: přes `invoice_id`
