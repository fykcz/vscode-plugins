# customer_status

Stav odběratele.

Definice tabulky: [customer_status.d2](./customer_status.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| id | integer | not null, primary_key | Identifikátor |
| name | varchar(100) | not null | Název stavu |
| enum_code | varchar(50) | not null, unique | Kód pro aplikaci |
| is_default | boolean | not null, default: false | Výchozí stav nového odběratele |

## Účel

Vymyšlená data pro testy rozšíření.

## Počáteční hodnoty

Hodnoty jsou v [customer_status.json](../seeds/customer_status.json).
