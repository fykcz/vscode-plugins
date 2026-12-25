# customer

Odběratel zboží.

Definice tabulky: [customer.d2](./customer.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| id | uuid | not null, default: uuid_generate_v7(), primary_key | Identifikátor |
| name | varchar(255) | not null | Název nebo celé jméno |
| icon | varchar(50) | null | Ikona v přehledu; rezervované slovo D2 |
| settings | jsonb | null | Nastavení odběratele; viz [JSON schéma](../json-schemes/customer.settings.schema.md) |
| status_id | integer | not null, foreign_key (customer_status.id) | Aktuální stav |
| size_id | uuid | null, foreign_key (catalog_item.id) | Velikost firmy |
| created_at | timestamp with time zone | not null, default: now() | Auditní údaj |
| created_by | uuid | not null | Auditní údaj |
| updated_at | timestamp with time zone | null | Auditní údaj |
| updated_by | uuid | null | Auditní údaj |

## Účel

Vymyšlená data pro testy rozšíření.

## Vztahy

- **customer** → **[customer_status](./customer_status.md)**: přes `status_id`
- **customer** → **[catalog_item](./catalog_item.md)**: přes `size_id` (catalog::CompanySize)
