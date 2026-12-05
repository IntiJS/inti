# @intijs/adapter-medusa

A **Medusa catalog** for Astro sites built with [Inti](https://github.com/intijs/inti): products, variants, categories, prices of a region with or without taxes, stock of a sales channel, translated fields and signed purge notices. Pages stay in the site's CMS (or Inti's local store); [Medusa](https://medusajs.com) stays the owner of the products.

It is a `CatalogSource` for `@intijs/core/catalog`, not a page adapter. It reads Medusa 2's Store API (checked against the source of v2.23.2). Inti is in beta.

> **Not on npm yet.** Install from git as described under [Installation](https://github.com/intijs/inti#-installation).

## Connecting

```ts
import { createMedusaClient, medusaCatalogSource } from '@intijs/adapter-medusa';
import { createCacheManager } from '@intijs/core/cache';
import { cachedCatalogSource, createCatalog } from '@intijs/core/catalog';
import { env } from '@intijs/core/server';

const medusa = createMedusaClient({
  url: env('INTI_MEDUSA_URL')!,
  publishableKey: env('INTI_MEDUSA_PUBLISHABLE_KEY')!,   // pk_…
  locale: 'es-ES'                                        // optional: Medusa's translations
});

export const cache = createCacheManager({ staleIfError: 86_400 });
export const products = cachedCatalogSource(
  medusaCatalogSource({
    client: medusa,
    regionId: env('INTI_MEDUSA_REGION_ID')!,   // reg_…: prices and currency
    countryCode: 'es'                          // optional: taxes
  }),
  { cache }
);
export const catalog = createCatalog([products]);
```

- **No secret on the site.** The publishable key only names the sales channels the site sells in; the Store API never returns drafts or products of other channels.
- **A region is required.** Medusa has no price outside a region: `regionId` picks the prices and the currency.
- **Taxes** are computed by Medusa when the region has automatic taxes and `countryCode` is set. `taxes: 'included'` (the default) shows what a consumer pays, `'excluded'` the net price. Without tax data the plain price is shown.
- **Stock** (`inventory_quantity`) needs a publishable key with one sales channel, or `salesChannelId`; Medusa refuses otherwise. `stock: false` skips it.

## Products

| Concern | What it does |
|---|---|
| Identity | The product's `handle` is the slug and the id: `/products/blue-shirt`. A purge notice names handles too |
| Variants | Every variant with its option values (`{ Size: 'M' }`), price and stock |
| Prices | `calculated_price` of the region; `compareAt` from the original price when a price list lowers it |
| Stock | A variant whose inventory Medusa does not manage is always available; one that allows backorders is `BackOrder` when nothing is left |
| Shown price | The lowest among what can be bought now |
| Images | The thumbnail first, then the images by rank. Medusa serves them (file module, S3 or local): no proxy |
| Collections | Medusa's **product categories**, by handle. A category lists the products of its descendants too |
| Attributes | Options, type, tags, Medusa's product collection and material |
| Listing | Search (`q`), category, sort by name or newest, pages, total |
| Sitemap | `listSummaries` reads handles only, as many per request as the sitemap asks |

### What the Store API cannot do

The Store API has no price range, no sort by price, no attribute filters, no "in stock only" and no facets. They are left out, never computed on one page of results (that would hide products of the other pages):

| Query | Result |
|---|---|
| `priceMin`, `priceMax`, `filters`, `inStock`, `facets` | Ignored |
| `sort: 'price-asc' \| 'price-desc'` | Medusa's default order |

Each one warns once (`warn` option). `source.unsupported` lists them so a page can hide those controls. Medusa 2.21+ has a configurable `/store/search` endpoint with facets and ranges; its fields depend on each store's index definition, so it is not used yet.

## Purge notices

Medusa does not call webhooks by itself. Copy [`medusa/inti-purge.ts`](medusa/inti-purge.ts) to `src/subscribers/` of the Medusa project and set there:

```bash
INTI_PURGE_URL=https://shop.example.com/api/medusa/purge
INTI_PURGE_SECRET=<a long random secret>
```

On the site, the same secret:

```ts
// src/pages/api/medusa/purge.ts
import { medusaPurgeRoute } from '@intijs/adapter-medusa';
import { env } from '@intijs/core/server';
import { cache } from '../../../lib/catalog';

export const prerender = false;
export const POST = medusaPurgeRoute({ cache, secret: () => env('INTI_MEDUSA_PURGE_SECRET') });
```

| Event in Medusa | What the site drops |
|---|---|
| `product.created`, `product.updated` | That product and the listings |
| `product-variant.*` | Its product and the listings |
| `inventory-level.*`, `order.placed` | The products whose stock changed, and the listings |
| `product.deleted`, `product-category.*`, `price-list.*` | The whole catalog |

The subscriber reads handles with Medusa's `query.graph`; when it cannot (a deleted product, an unexpected shape) it drops the whole catalog. It signs the body with HMAC-SHA256 (`x-inti-signature`), the format of the core's `catalogPurgeRoute`, and uses only `node:crypto` and `fetch`: nothing of Inti is installed in Medusa. A lost notice only delays a change until the cache entry expires (60 s for an item by default).

## Not included yet

- **Cart and checkout.** Medusa's carts, shipping options and payment sessions need a cart contract in the core, shared with other commerce sources. Until then, link to the store's own checkout.
- **Customer accounts.**

## Checked

`bun test` covers the client, the mapping of a product as Medusa 2.23 answers it, the queries sent for each catalog call, the purge route and the subscriber. It has not been run against a live Medusa server yet.
