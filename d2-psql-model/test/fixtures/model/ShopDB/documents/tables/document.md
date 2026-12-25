# document

Uložený dokument.

Definice tabulky: [document.d2](./document.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| id | uuid | not null, default: uuid_generate_v7(), primary_key | Identifikátor |
| file_name | varchar(255) | not null | Název souboru |

## Účel

Vymyšlená data pro testy rozšíření.
