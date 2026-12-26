# d2-psql-model — zadání

Rozšíření pro VS Code, které usnadňuje práci s datovým modelem PostgreSQL zapsaným v jazyce [D2](https://d2lang.com/) a dokumentovaným v Markdownu.

Stav: zadání, zatím bez implementace.

## 1. Cíle

- Rychle se pohybovat mezi tabulkami, vazbami, diagramy a dokumentací.
- Hned při psaní vidět, že si D2, dokumentace a diagramy neodpovídají.
- Mít přehled o celém modelu bez otevírání desítek souborů.

Mimo rozsah: vlastní zvýrazňování syntaxe a obecný náhled D2 (zajišťuje rozšíření `terrastruct.d2`), připojení k databázi, generování SQL.

## 2. Zásady

- **Zdrojem pravdy jsou soubory modelu.** Rozšíření nezavádí vlastní metadata ani konfigurační soubor v modelu.
- **Do modelu se nepřidávají technické značky.** Žádný atribut `link` v D2 a žádné technické komentáře v D2. Komentáře v D2 jsou popisy tabulek a sloupců, rozšíření je tak čte.
- **YAML hlavička v MD se zatím nepoužívá.** Viz otevřené otázky.
- **Diagram je samostatná vizualizace** vazeb mezi vyjmenovanými tabulkami. Tabulky nevlastní ani netřídí: tabulka může být v libovolném počtu diagramů i v žádném. Jediné zařazení tabulky je databáze a schéma.
- **První verze soubory modelu jen čte.** Mění je až funkce verze 1.1, a to na výslovný příkaz. Jedinou výjimkou jsou kapitoly Sloupce a Vztahy, které se aktualizují při uložení D2.
- **Žádná data z reálných modelů v tomto repozitáři.** Testy používají malý vymyšlený model. Skutečný model slouží jen k ruční kontrole, jen ke čtení, a jeho názvy, obsah ani cesty se sem nezapisují.

## 3. Struktura modelu

```
<model>/
  AGENTS.md, README.md
  common/header.d2, styles.d2, placeholders.d2
  <databáze>/<schéma>/
    README.md
    tables/<tabulka>.d2 + <tabulka>.md
    views/<pohled>.d2 + <pohled>.md        (může obsahovat jen .gitkeep)
    diagrams/<Diagram>.d2 + <Diagram>.md
    diagrams/images/*.png                  (generuje CI, ignorovat)
    json-schemes/<tabulka>.<sloupec>.schema.json + .md   (nepovinné)
    seeds/<tabulka>.json                   (nepovinné, nejvýš jeden na tabulku)
```

Kořen modelu je adresář, který obsahuje `common/header.d2` a aspoň jeden adresář `<databáze>/<schéma>/tables`. Může být kdekoli ve workspace a může jich být víc. Nastavení `d2PsqlModel.roots` detekci přepíše.

Odkud se co pozná:

| Informace                                 | Zdroj                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| Databáze, schéma, tabulka nebo pohled     | cesta a název souboru                                                                |
| Sloupce, typy, omezení, krátké popisy     | `tables/*.d2`, `views/*.d2`                                                          |
| Odchozí vazby (z tabulky na jiné)         | `tables/<tabulka>.d2` této tabulky; jiné vazby v něm nejsou                          |
| Příchozí vazby (z jiných na tabulku)      | nejsou nikde zapsané, dopočítají se z odchozích vazeb všech ostatních tabulek modelu |
| Diagramy, ve kterých je tabulka zobrazená | importy v `diagrams/*.d2`                                                            |
| Druh tabulky (číselník, hypertable, …)    | `class`                                                                              |
| JSON schéma a seed                        | název souboru                                                                        |

## 4. Formát souborů

Soubory jsou v UTF-8 bez BOM. Konce řádků mohou být CRLF i LF, parser musí umět obojí.

### 4.1 Tabulka a pohled (`.d2`)

```
...@../../../common/header

invoice: { # Faktura odběratele
  shape: sql_table
  class: list
  id: uuid {constraint: [not null; default: uuid_generate_v7(); primary_key]}
  customer_id: uuid {constraint: [not null; foreign_key; customer.id]} # Odběratel; vyplněno vždy
  parent_id: uuid {constraint: [null; foreign_key; invoice.id]} # Původní faktura
  document_id: uuid {constraint: [null]} # Dokument v jiném schématu
  unit_id: uuid {constraint: [null; foreign_key; catalog_item.id]} # Měrná jednotka
  "icon": varchar(50) {constraint: [null]} # Rezervované slovo D2 je v uvozovkách
  amount: numeric(10, 2) {constraint: [not null; default: 0.00; check: amount >= 0]} # Částka
  search: tsvector {constraint: [computed: number, note; config: simple; index: gin]} # Fulltext
  ux_invoice: customer_id, number {constraint: [unique]} # Číslo je u odběratele jedinečné
  ix_invoice_open: index(customer_id, due_date DESC) WHERE paid_at IS NULL
}

invoice <-> customer: customer_id = id {
  class: many_to_one
}
```

Pravidla a výjimky, které musí parser zvládnout:

- Soubor obsahuje právě jednu tabulku a její jméno odpovídá názvu souboru. `class` je nepovinný.
- **Popis** je komentář za `{` u tabulky a za omezením u sloupce. Nemusí existovat: chybí u generovaného `id`, auditních sloupců (`created_at`, `created_by`, `updated_at`, `updated_by`, pokud jsou) a indexů. Text může obsahovat `` ` ``, `;`, `=` i závorky.
- **Samostatný řádek komentáře** uvnitř tabulky (`  # …`) se ignoruje.
- **Typ** může obsahovat mezery, čárky a závorky (`timestamp with time zone`, `numeric(10, 2)`).
- **Omezení** jsou oddělená středníkem. Hodnota může obsahovat čárky, dvojtečky a závorky (`default: uuid_generate_v7()`, `computed: a, b`).
- **Cíl cizího klíče** `tabulka.sloupec` stojí hned za `foreign_key`, případně za ním následuje např. `deferrable initially immediate`.
- **Řádky, které nejsou sloupce:**
  - `ux_…: a, b {constraint: [unique]}` je unikátní index,
  - `ix_…: index(…)`, případně s `WHERE …`, je index; `idx_…` je index pojmenovaný knihovnou. S `{constraint: [unique]}` je unikátní,
  - `hypertable: by_range('timestamp', INTERVAL '1 month') {constraint: [if_not_exists = true, create_default_indexes = true]}` je nastavení TimescaleDB. Rozhoduje název řádku.
- **Složený primární klíč** má `primary_key` u každého sloupce.

### 4.2 Vazba

Soubor tabulky obsahuje **jen odchozí vazby**, tedy vazby z této tabulky na jiné (nebo na sebe samu). Vazba je vždy v souboru tabulky, která má cizí klíč, a ta je vlevo. Příchozí vazby se do souboru nezapisují, rozšíření je získá z indexu celého modelu.

```
invoice_line <-> invoice: invoice_id = id {
  class: many_to_one
}
```

- **Popisek** má jeden z tvarů:
  - `sloupec = cílový_sloupec`
  - `"sloupec = cílový_sloupec\ncatalog::UnitOfMeasure"` — druhý řádek je název katalogu nebo poznámka (např. `deferrable initially immediate`); `\n` je v souboru zapsané doslova
  - `(a, b, c)`, případně `(a, b, c) ON DELETE CASCADE` — složený cizí klíč, cílové sloupce mají stejná jména
- **Tělo** obsahuje buď `class`, nebo vlastní `source-arrowhead` a `target-arrowhead` s vnořenými bloky.
- Tabulka může odkazovat sama na sebe a na stejnou tabulku může vést víc vazeb.
- **Třídy:** `many_to_one`, `one_to_many`, `one_to_one`, `one_to_one_opt`, `inherits`, `link_to_list_item` (vazba na položku katalogu), `logical_fk`, `logical_fk_one`.
- **Logická vazba** (`logical_fk`, `logical_fk_one`) nemá fyzický cizí klíč, sloupec proto nemá `foreign_key`. Vede do jiného schématu nebo i jiné databáze. V D2 je jen jméno cílové tabulky.

**Vyhledání cíle podle jména:** stejné schéma → stejná databáze → celý model. Když je na stejné úrovni víc shod, nabídnou se všechny a kontrola to ohlásí jako nejednoznačné.

### 4.3 Diagram (`.d2`)

```
...@../../../common/header

# Tabulky
...@../tables/invoice
...@../tables/customer
...@../views/invoice_summary_view
...@../../public/tables/person

# Cíle vazeb, které nejsou v diagramu
...@../../../common/placeholders
```

- Diagram obsahuje jen importy a komentáře. Cesta importu je bez přípony `.d2` a počítá se od souboru diagramu.
- Komentáře v diagramu slouží jen čtenáři a rozšíření jim nepřikládá význam. Všechny importy tabulek a pohledů jsou rovnocenné.
- Tabulka se může importovat i z jiného schématu téže databáze, resp. logickou vazbou ze schématu jiné databáze.

Dokumentace diagramu (`<Diagram>.md`) má v kapitole `## Tabulky` seznam všech zobrazených tabulek a pohledů. README schématu má tři samostatné seznamy: `## Tabulky`, `## Pohledy` (jen když existují) a `## Diagramy`.

### 4.4 Dokumentace tabulky (`.md`)

- `# <tabulka>`, shrnutí, odkaz na D2.
- `## Sloupce` — tabulka Sloupec | Typ | Omezení | Popis, všechny řádky z D2 včetně indexů a `hypertable`, ve stejném pořadí.
- `## Účel` a podle potřeby `## Počáteční hodnoty`, `## Poznámky` a další.
- `## Vztahy` — `- **zdroj** → **[cíl](./cíl.md)**: …`. Text za dvojtečkou má volnou formu, strojově se čte jen cíl.
- U pohledu je povinná `## Definice pohledu` s blokem `sql`.

Sloupec Omezení má v MD jiný zápis než v D2. Porovnává se jen `null` / `not null`.

## 5. Verze 1.0

### 5.1 Navigace

Funguje v D2 souborech modelu:

- **Přejít na definici** (F12, Ctrl+klik) z importu v diagramu, z cílové tabulky vazby a z `tabulka.sloupec` v omezení (na řádek sloupce).
- **Najít odkazy** (Shift+F12) na tabulku: vazby, omezení, importy v diagramech.
- **Popis po najetí myší** na tabulku: popis, druh, primární klíč, odkazy na D2, MD a na diagramy, ve kterých je zobrazená. Na sloupec: typ, omezení, popis.
- **CodeLens nad tabulkou:** dokumentace · diagramy (N) · odkazují sem (N) · seed · JSON schémata. Zobrazí se jen to, co existuje.
- **Příkaz „Přejít na tabulku“** s vyhledáváním podle názvu i popisu.
- **Příkaz „Přepnout D2 ↔ MD“**.
- **Osnova (Outline)** tabulky: sloupce, indexy, vazby.

### 5.2 Strom modelu

Panel v postranní liště: databáze → schéma → tabulky a pohledy, podle abecedy, pohledy s vlastní ikonou. Pod tabulkou odchozí a příchozí vazby a pod nimi seed, pokud ho tabulka má. Klik otevře D2, u seedu soubor se seed daty, z kontextové nabídky dokumentace a diagramy, ve kterých je tabulka zobrazená. Strom sleduje aktivní editor a jde filtrovat podle názvu.

Diagramy jsou ve stromu, v každém kořeni schématu, v adresáři `diagrams`, otevírají se příkazem „Přejít na diagram“ nebo od tabulky.

### 5.3 Kontrola

Výsledky jsou v panelu Problems, u konkrétního řádku. Aktualizují se při psaní (se zpožděním) i při změně souborů mimo editor.

| Kód    | Kontrola                                                                              | Závažnost |
| ------ | ------------------------------------------------------------------------------------- | --------- |
| `M001` | Název tabulky neodpovídá názvu souboru                                                | chyba     |
| `M002` | Import vede na neexistující soubor                                                    | chyba     |
| `M003` | Řádek, kterému parser nerozumí                                                        | varování  |
| `M004` | Import `common/header` chybí, nebo není první (platí i pro diagramy)                  | chyba     |
| `M101` | Cíl vazby neexistuje nebo není jednoznačný                                            | chyba     |
| `M102` | Vazba nezačíná v tabulce daného souboru                                               | chyba     |
| `M103` | Sloupec vazby neexistuje ve zdrojové nebo cílové tabulce                              | chyba     |
| `M104` | `foreign_key` bez vazby                                                               | chyba     |
| `M105` | Fyzická vazba, jejíž sloupec nemá `foreign_key`                                       | chyba     |
| `M106` | Cíl za `foreign_key` chybí, není oddělený středníkem, neexistuje nebo neodpovídá vazbě | chyba     |
| `M201` | Tabulka nemá MD                                                                       | chyba     |
| `M202` | Sloupce v MD se liší od D2 (chybí, přebývají, pořadí)                                 | varování  |
| `M203` | Typ nebo `null` / `not null` v MD se liší od D2                                       | varování  |
| `M204` | Cíle v `## Vztahy` neodpovídají vazbám v D2                                           | varování  |
| `M205` | Pohled nemá `## Definice pohledu`                                                     | varování  |
| `M301` | Diagram nemá MD, nebo se seznam `## Tabulky` v MD liší od importů diagramu            | varování  |
| `M302` | Tabulka nebo diagram chybí v README schématu                                          | varování  |
| `M303` | `placeholders` není v diagramu posledním importem                                     | varování  |
| `M401` | Sloupec `json` / `jsonb` nemá JSON schéma nebo jeho dokumentaci                       | varování  |
| `M402` | Sloupce v seedu neodpovídají D2                                                       | varování  |
| `M403` | Tabulka má víc než jeden seed (stejné `table.name` ve více souborech schématu)        | chyba     |
| `M501` | Sloupec nemá `null` ani `not null` (mimo indexy, `hypertable` a sloupce s `computed`) | varování  |
| `M502` | Popis nezačíná velkým písmenem nebo končí tečkou                                      | informace |

Závažnost jde změnit nebo kontrolu vypnout v nastavení `d2PsqlModel.checks`.

**Stejné kontroly jdou spustit z příkazové řádky** (pro CI): `d2-psql-model check <cesta> [--format text|json]`. Návratový kód je nenulový, pokud existuje aspoň jedna chyba.

## 6. Další verze

## 6.1 Verze 1.1

- **Nová tabulka / pohled:** založí D2 i MD a doplní README schématu. Spouští se z kontextové nabídky schématu nebo příkazem, zadává se název a krátký popis. V README se zařadí podle abecedy, do diagramů se nezařazuje. Tabulka má sloupec `id` (`uuid`, `uuid_generate_v7()`, primární klíč), na auditní sloupce se rozšíření pokaždé zeptá. Pohled má jen `id` a v definici SQL `-- TODO`. S prvním souborem se smaže `.gitkeep`.
- **Nová databáze a schéma:** nová databáze má schéma `public`. Schéma dostane adresáře `diagrams`, `tables` a `views` s `.gitkeep` a README. Do přehledu ve společném README se přidá řádek s krátkým popisem, na který se rozšíření zeptá. Databáze se zakládá tlačítkem + v záhlaví panelu, z kontextové nabídky databáze nebo příkazem (prázdná oblast stromu nabídku ve VS Code mít nemůže), schéma z kontextové nabídky databáze nebo příkazem. Když ve workspace žádný model není, založí se v jeho kořeni i `common/` a společné README. Prázdné schéma je ve stromu vidět.
- **Přejmenování databáze** z kontextové nabídky stromu, s náhledem změn: adresář, importy, odkazy a všechny výskyty v MD modelu včetně zpětných apostrofů. Webové adresy a komentáře v D2 se nemění. Soubory mimo model se nemění, po přejmenování se v nich starý název vyhledá.
- **Přejmenování tabulky** ve všech souborech modelu včetně názvů souborů, s náhledem změn. Mění i indexy `ux_` a `ix_` s názvem tabulky. Výskyty v běžném textu MD nabídne v náhledu nezaškrtnuté. Sloupce `<tabulka>_id` nemění. Spouští se klávesou F2 na názvu v D2 nebo z kontextové nabídky stromu. Přejmenuje i seed a JSON schémata včetně odkazů. Výskyty ve zpětných apostrofech nemění, po přejmenování zobrazí seznam souborů MD, kde zůstaly. Komentáře v D2 nemění. Když je zapnuté `markdown.updateLinksOnFileMove.enabled`, přejmenují se soubory MD až po potvrzení a mimo náhled, protože VS Code by jinak odkazy opravoval podruhé podle zastaralých pozic a poškodil je. Adresář databáze se vždy přejmenuje až po potvrzení a mimo náhled, a to přesunem souborů po jednom: Windows nepřejmenují adresář, který jiný program sleduje, a VS Code ho sleduje při kontrole odkazů v Markdownu. Když některý soubor nejde přesunout, vrátí se všechny zpět.
- **Doplnění MD podle D2** (rychlá oprava k `M202` a `M203`), popisy se zachovají. Popis nového řádku je komentář z D2, u `id`, auditních sloupců a indexů bez komentáře ustálený text. Sloupec přejmenovaný v D2 se pozná podle stejné pozice a typu a popis si ponechá. V omezeních se mění jen `null` / `not null`.
- **Aktualizace MD při uložení D2:** uložení tabulky nebo pohledu upraví kapitolu Sloupce stejně jako rychlá oprava. Navíc převezme změněná omezení a změněný komentář, ten ale jen tehdy, když je popis v MD prázdný nebo odpovídal předchozímu komentáři. Vlastní popis v MD zůstává. Když D2 obsahuje řádek, kterému parser nerozumí, neaktualizuje se nic. Sloupec, který se po odebrání vrátí, dostane svůj popis zpět, dokud je VS Code otevřený. MD se rovnou uloží, pokud v něm nebyly neuložené změny. Vypíná se nastavením `d2PsqlModel.updateDocumentationOnSave`.
- **Vztahy při uložení D2** (i jako rychlá oprava k `M204`): nová vazba dostane řádek ``- **zdroj** → **[cíl](./cíl.md)**: `sloupec` = `cílový_sloupec` ``, řádek zrušené vazby se odebere, vlastní texty a pořadí ostatních zůstanou. Chybějící kapitola se založí na konci, prázdná se odebere. Tabulka se převede na seznam, jen když každý její řádek odkazuje na cíl některé vazby. Když cíl vazby neexistuje nebo není jednoznačný, nemění se nic.
- **Vazba z cizího klíče** (rychlá oprava k `M104`): doplní blok vazby i s `class`. Unikátní sloupec nebo celý primární klíč dostane `one_to_one_opt`, cíl, na který vede většina vazeb jako `link_to_list_item`, tuto třídu, jinak `many_to_one`. Úplný složený klíč tvoří jednu vazbu.
- **Středník za `foreign_key`** (rychlá oprava k `M106`): zápis `foreign_key: tabulka.sloupec` se ohlásí srozumitelně a opraví.
- **Doplňování při psaní:** názvy tabulek a sloupců ve vazbách a omezeních, třídy, typy.
- **Náhled diagramu s klikacími tabulkami.** SVG vytvoří `d2` do dočasného adresáře, odkazy doplní rozšíření až ve svém náhledu. Do modelu se nic nezapisuje. Klik na tabulku ukáže její okolí, dvojklik otevře její D2. Náhled zobrazuje i neuložené změny.
- **Okolí tabulky:** dočasný diagram tabulky a jejích sousedů: tabulek, na které odkazuje, a tabulek, které odkazují na ni.

## 6.2 Verze 1.2

- **Formulář na vytváření/editaci tabulek:** editaci tabulky umožnit i pomocí formuláře.
  
  - Zadání jména tabulky, popis tabulky a účelu tabulky
  
  - Editace (přidávání, změna, mazání) jednotlivých sloupců tabulky
    
    - Jméno sloupce
    
    - Datový typ sloupce
    
    - Null/Not null
    
    - Další omezení a vlastnosti
    
    - Popis sloupce
    
    - U sloupců typu JSON umožnit editovat schéma v adresáři `json-schemes`.
  
  - Editace (přidávání, změna, mazání) vazeb na jiné tabulky
    
    - Výběr sloupců z aktuální tabulky
    
    - Výběr cílové tabulky, kontrola datového typu sloupce primárního klíče
    
    - Možnost zadávat vazby pouze směrem ven
  
  - Editace indexů
  
  - Editace seed hodnot

## 7. Technický návrh

- TypeScript, sestavení přes esbuild, balíček `.vsix` přes `@vscode/vsce`.
- Dvě oddělené části:
  - `src/core` — parser, index modelu, kontroly. **Nesmí importovat `vscode`**, používá ho i příkazová řádka.
  - `src/extension` — napojení na VS Code.
- **Vlastní parser** podmnožiny D2 z kapitoly 4. `d2` CLI není pro verzi 1.0 potřeba. Parser vrací pozice (řádek, sloupec) a na neznámém řádku nespadne, jen ho ohlásí jako `M003`.
- **Index v paměti:** po startu se načte celý model, při změně jen dotčený soubor. Z odchozích vazeb index průběžně sestavuje i obrácený směr (příchozí vazby). Neuložený obsah editoru má přednost před diskem.
- **Aktivace** jen ve workspace, kde existuje `**/common/header.d2`, nebo spuštěním příkazu.
- Jazyk `d2` registruje rozšíření `terrastruct.d2`. Nedeklarovat ho znovu; poskytovatele registrovat podle cesty (`**/*.d2`), aby fungovaly i bez něj.
- Na Windows musí `d2` dostat absolutní cestu s dopřednými lomítky (`C:/…`), jinak selže import `../` (verze 1.1).
- Texty rozhraní jsou v angličtině.

## 8. Testy a převzetí

- **Vymyšlený model** v `test/fixtures`: dvě databáze, z toho jedna se dvěma schématy, a každá zvláštnost z kapitoly 4 aspoň jednou.
- Každá kontrola má test, který nález vyvolá, a test, kdy nález být nemá.
- Test s konci řádků CRLF i LF.

Verze 1.0 je hotová, když:

1. Testy projdou a `.vsix` jde nainstalovat.
2. Navigace, strom i kontrola fungují na skutečném modelu (cca 155 tabulek a pohledů, 36 diagramů).
3. Na skutečném modelu nevzniknou falešné nálezy. Kontroly `M001`, `M002`, `M101`–`M106`, `M201`–`M205`, `M301`–`M303`, `M401`, `M501` a `M502` na něm mají při zadání **nula nálezů** (ověřeno skriptem 25. 12. 2026). Pokud některá něco ohlásí, je nejdřív podezřelý parser. Kontroly `M004` a `M403` byly doplněny při vývoji a mají na něm také nula nálezů. U ostatních kontrol výchozí stav změřený není.
4. Načtení celého modelu trvá do 1 sekundy, kontrola po úpravě souboru do 200 ms.

## 9. Doporučený postup

1. Kostra projektu, vymyšlený model, parser s testy.
2. Index a kontroly, příkazová řádka. Ověřit na skutečném modelu.
3. Kontroly v panelu Problems.
4. Navigace, popisy po najetí myší, CodeLens.
5. Strom modelu, balíček.

## 10. Otevřené otázky

- **YAML hlavička v MD:** má smysl jen pro údaje, které nejde odvodit, hlavně `status: planned | active | deprecated`. Rozhodnout podle zkušenosti s verzí 1.
- **Distribuce:** `.vsix` v GitHub Releases, `publisher` je `fykcz`, licence PolyForm Perimeter 1.0.0. Zbývá rozhodnout, zda i Marketplace.
- **Úroveň VS Code** (`engines.vscode`), kterou je potřeba podporovat.
