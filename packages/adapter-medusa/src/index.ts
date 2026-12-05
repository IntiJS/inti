/**
 * `@intijs/adapter-medusa`: a Medusa catalog for Astro sites built with Inti.
 *
 * Medusa is not a page CMS here: pages stay in the site's CMS (or the local store), and Medusa is
 * the catalog next to it, read through `@intijs/core/catalog` with a publishable key.
 */

export { createMedusaClient } from './client.js';
export type { MedusaClient, MedusaClientOptions, MedusaQuery } from './client.js';
export { medusaCatalogSource, toItem, priceOf, stockOf, productFields, UNSUPPORTED } from './source.js';
export type { MedusaCatalogOptions, MedusaProduct } from './source.js';
export { medusaPurgeRoute } from './purge.js';
export type { MedusaPurgeOptions } from './purge.js';
