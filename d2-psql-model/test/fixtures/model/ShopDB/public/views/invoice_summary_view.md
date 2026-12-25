# invoice_summary_view

Souhrn faktur podle odběratele.

Struktura pohledu: [invoice_summary_view.d2](./invoice_summary_view.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| customer_id | uuid | not null | Odběratel |
| total_amount | numeric(12, 2) | null | Celková částka |

## Účel

Vymyšlená data pro testy rozšíření.

## Definice pohledu

```sql
SELECT customer_id, sum(amount) AS total_amount
FROM invoice
GROUP BY customer_id;
```
