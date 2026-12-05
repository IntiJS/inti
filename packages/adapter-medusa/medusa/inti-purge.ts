/**
 * Inti purge notices from Medusa. Copy this file to `src/subscribers/inti-purge.ts` of the
 * Medusa project and set two variables there:
 *
 *   INTI_PURGE_URL=https://shop.example.com/api/medusa/purge
 *   INTI_PURGE_SECRET=<the same secret as INTI_MEDUSA_PURGE_SECRET on the site>
 *
 * When a product, a variant or its stock changes, the site drops that product's cached pages
 * and the listings; when something wider changes (a category, a price list) or the product
 * cannot be found any more, it drops the whole catalog. The body is signed with HMAC-SHA256
 * (`x-inti-signature: sha256=<hex>`), so the site accepts it from nobody else.
 *
 * It uses only `node:crypto` and `fetch`: nothing of Inti is installed in Medusa.
 */

import { createHmac } from 'node:crypto';

import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';

type Body = { source: string; ids?: string[]; all?: boolean };

/** Event → how to find the handles of the products it touches */
const HANDLES: Record<string, { entity: string; field: string }> = {
    'product.created': { entity: 'product', field: 'handle' },
    'product.updated': { entity: 'product', field: 'handle' },
    'product-variant.created': { entity: 'product_variant', field: 'product.handle' },
    'product-variant.updated': { entity: 'product_variant', field: 'product.handle' },
    'product-variant.deleted': { entity: 'product_variant', field: 'product.handle' },
    // Stock: a level belongs to an inventory item, linked to the variants that use it
    'inventory-level.created': { entity: 'inventory_level', field: 'inventory_item.variants.product.handle' },
    'inventory-level.updated': { entity: 'inventory_level', field: 'inventory_item.variants.product.handle' },
    'inventory-level.deleted': { entity: 'inventory_level', field: 'inventory_item.variants.product.handle' },
    // An order reserves stock: what is left to sell changes
    'order.placed': { entity: 'order', field: 'items.variant.product.handle' }
};

/** Everything of the catalog: a deleted product has no handle to read, a category or price list touches many */
const EVERYTHING = ['product.deleted', 'product-category.created', 'product-category.updated', 'product-category.deleted', 'price-list.created', 'price-list.updated', 'price-list.deleted'];

/** Every string at the end of a dotted path, through arrays: `items.variant.product.handle` */
export function collect(value: unknown, path: string[]): string[] {
    if (value == null) return [];
    if (Array.isArray(value)) return value.flatMap((entry) => collect(entry, path));
    if (path.length === 0) return typeof value === 'string' && value ? [value] : [];
    return collect((value as Record<string, unknown>)[path[0]], path.slice(1));
}

/** What to purge for one event. Any doubt purges everything: a stale price is worse than a cold cache */
export async function noticeFor(
    name: string,
    id: string | undefined,
    graph: (input: { entity: string; fields: string[]; filters: Record<string, unknown> }) => Promise<{ data: unknown[] }>,
    source = 'medusa'
): Promise<Body> {
    const how = HANDLES[name];
    if (!how || !id) return { source, all: true };
    try {
        const { data } = await graph({ entity: how.entity, fields: [how.field], filters: { id } });
        const ids = [...new Set(collect(data, how.field.split('.')))];
        return ids.length ? { source, ids } : { source, all: true };
    } catch {
        return { source, all: true };
    }
}

export function sign(body: string, secret: string): string {
    return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export default async function intiPurge({ event, container }: SubscriberArgs<{ id?: string }>) {
    const url = process.env.INTI_PURGE_URL;
    const secret = process.env.INTI_PURGE_SECRET;
    if (!url || !secret) return;

    const query = container.resolve('query') as { graph: Parameters<typeof noticeFor>[2] };
    const notice = await noticeFor(event.name, event.data?.id, (input) => query.graph(input), process.env.INTI_PURGE_SOURCE || 'medusa');
    const body = JSON.stringify(notice);

    try {
        const answer = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-inti-signature': sign(body, secret) },
            body,
            signal: AbortSignal.timeout(5000)
        });
        if (!answer.ok) console.warn(`[inti-purge] ${url} answered ${answer.status} for ${event.name}`);
    } catch (error) {
        // The site's cache expires on its own: a lost notice only delays a price change
        console.warn(`[inti-purge] could not reach ${url}: ${(error as Error).message}`);
    }
}

export const config: SubscriberConfig = {
    event: [...Object.keys(HANDLES), ...EVERYTHING]
};
