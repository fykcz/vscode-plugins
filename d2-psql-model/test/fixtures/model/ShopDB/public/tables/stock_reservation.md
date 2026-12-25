# stock_reservation

Rezervace zásoby.

Definice tabulky: [stock_reservation.d2](./stock_reservation.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| id | uuid | not null, default: uuid_generate_v7(), primary_key | Identifikátor |
| warehouse_code | varchar(10) | not null, foreign_key (stock.warehouse_code) | Kód skladu |
| product_id | uuid | not null, foreign_key (stock.product_id) | Zboží |

## Účel

Vymyšlená data pro testy rozšíření.

## Vztahy

- **stock_reservation** → **[stock](./stock.md)**: přes `warehouse_code`, `product_id` (ON DELETE CASCADE)
