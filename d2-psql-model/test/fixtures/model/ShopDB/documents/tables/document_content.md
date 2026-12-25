# document_content

Obsah dokumentu.

Definice tabulky: [document_content.d2](./document_content.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| document_id | uuid | not null, primary_key, foreign_key (document.id) | Dokument |
| data | bytea | not null | Binární obsah |

## Účel

Vymyšlená data pro testy rozšíření.

## Vztahy

- **document_content** → **[document](./document.md)**: přes `document_id`
