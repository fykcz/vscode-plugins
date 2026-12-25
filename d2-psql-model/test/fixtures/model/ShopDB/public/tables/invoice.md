# invoice

Faktura odběratele.

Definice tabulky: [invoice.d2](./invoice.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| id | uuid | not null, default: uuid_generate_v7(), primary_key | Identifikátor |
| number | varchar(20) | not null | Číslo faktury |
| customer_id | uuid | not null, foreign_key (customer.id) | Odběratel; vyplněno vždy |
| payer_id | uuid | null, foreign_key (customer.id) | Plátce, pokud se liší od odběratele |
| parent_id | uuid | null, foreign_key (invoice.id), deferrable initially immediate | Původní faktura |
| document_id | uuid | null | Dokument v jiném schématu |
| amount | numeric(10, 2) | not null, default: 0.00, check: amount >= 0 | `amount` = součet řádků; včetně DPH (21 %) |
| due_date | date | not null | Datum splatnosti |
| paid_at | timestamp with time zone | null | Okamžik zaplacení |
| due_month | integer | not null, due_month=year*100 + month | Měsíc splatnosti |
| search | tsvector | computed: number, note, config: simple, index: gin | Fulltext |
| ux_invoice | customer_id, number | unique | Číslo je u odběratele jedinečné |
| ix_invoice_open | index(customer_id, due_date DESC) WHERE paid_at IS NULL |  | Index |

## Účel

Vymyšlená data pro testy rozšíření.

## Vztahy

- **invoice** → **[customer](./customer.md)**: přes `customer_id`
- **invoice** → **[customer](./customer.md)**: přes `payer_id`
- **invoice** → **[invoice](./invoice.md)**: přes `parent_id` (deferrable initially immediate)
- **invoice** → **[document](../../documents/tables/document.md)**: přes `document_id`
