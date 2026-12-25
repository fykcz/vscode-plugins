# stock

Zásoba zboží ve skladu.

Definice tabulky: [stock.d2](./stock.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| warehouse_code | varchar(10) | not null, primary_key | Kód skladu |
| product_id | uuid | not null, primary_key, foreign_key (product.id) | Zboží |
| quantity | integer | not null, default: 0 | Počet kusů |

## Účel

Vymyšlená data pro testy rozšíření.

## Vztahy

- **stock** → **[product](./product.md)**: přes `product_id`
