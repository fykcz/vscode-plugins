# customer_vip

Rozšíření odběratele o výhody.

Definice tabulky: [customer_vip.d2](./customer_vip.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| customer_id | uuid | not null, primary_key, foreign_key (customer.id) | Odběratel |
| discount | numeric(5, 2) | not null, default: 0.00, check: discount >= 0 | Sleva v %; `0` = bez slevy (viz ceník) |

## Účel

Vymyšlená data pro testy rozšíření.

## Vztahy

- **customer_vip** → **[customer](./customer.md)**: přes `customer_id`
