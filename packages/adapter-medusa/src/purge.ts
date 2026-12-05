/**
 * Medusa's change notices, received.
 *
 * Medusa does not call webhooks by itself: a subscriber in the Medusa project does, the one in
 * `medusa/inti-purge.ts` of this package. It signs the body with HMAC-SHA256 and a shared
 * secret, and names products by handle, the id this catalog uses.
 *
 *   // src/pages/api/medusa/purge.ts
 *   export const POST = medusaPurgeRoute({ cache, secret: () => env('INTI_MEDUSA_PURGE_SECRET') });
 *
 * It is the core's signed purge route for one source: a notice with handles drops those
 * products and the listings; one with `all` (a category, a price list, a deleted product)
 * drops the whole catalog.
 */

import type { CacheManager } from '@intijs/core/cache';
import { catalogPurgeRoute } from '@intijs/core/catalog';

export interface MedusaPurgeOptions {
    cache: CacheManager;
    /** Shared secret, the subscriber's `INTI_PURGE_SECRET`. A function, so it is read at request time */
    secret: string | (() => string | undefined);
    /** Catalog name. Default `medusa` */
    source?: string;
}

export function medusaPurgeRoute(options: MedusaPurgeOptions) {
    return catalogPurgeRoute({ cache: options.cache, sources: [options.source ?? 'medusa'], secret: options.secret });
}
