# catalog_item

Položka katalogu (společný číselník).

Definice tabulky: [catalog_item.d2](./catalog_item.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| id | uuid | not null, default: uuid_generate_v7(), primary_key | Identifikátor |
| catalog | varchar(50) | not null | Název katalogu |
| name | varchar(255) | not null | Název položky |
| ux_catalog_item | catalog, name | unique | Index |

## Účel

Vymyšlená data pro testy rozšíření.
