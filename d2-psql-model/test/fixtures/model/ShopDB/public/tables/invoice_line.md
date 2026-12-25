# invoice_line

Řádek faktury.

Definice tabulky: [invoice_line.d2](./invoice_line.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| invoice_id | uuid | not null, primary_key, foreign_key (invoice.id) | Faktura |
| line_number | smallint | not null, primary_key | Pořadí řádku |
| warehouse_code | varchar(10) | not null, foreign_key (stock.warehouse_code) | Kód skladu |
| product_id | uuid | not null, foreign_key (stock.product_id) | Zboží |
| unit_id | uuid | null, foreign_key (catalog_item.id) | Měrná jednotka |

## Účel

Vymyšlená data pro testy rozšíření.

## Vztahy

- **invoice_line** → **[invoice](./invoice.md)**: přes `invoice_id`
- **invoice_line** → **[stock](./stock.md)**: přes `warehouse_code`, `product_id`
- **invoice_line** → **[catalog_item](./catalog_item.md)**: přes `unit_id` (catalog::UnitOfMeasure)
