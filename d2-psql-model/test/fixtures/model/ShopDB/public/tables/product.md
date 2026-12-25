# product

Prodávané zboží.

Definice tabulky: [product.d2](./product.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| id | uuid | not null, default: uuid_generate_v7(), primary_key | Identifikátor |
| code | varchar(20) | not null | Skladový kód |
| name | varchar(255) | not null, index | Název zboží |
| weight | double precision | null | Hmotnost v kg |
| idx_product_code | index(code) | unique | Index |
| idx_product_weight | index(weight) |  | Index |

## Účel

Vymyšlená data pro testy rozšíření.
