/**
 * Medusa products as a `CatalogSource`.
 *
 * - **Identity by handle.** Medusa's `handle` is unique, readable and stable, so it is the slug
 *   and the item id at once (`/products/blue-shirt`). A purge notice names handles too.
 * - **Prices of one region.** Medusa has no price without a region: `regionId` picks the price
 *   list and the currency. With `countryCode` and a region with automatic taxes, Medusa also
 *   computes the price with and without taxes, and `taxes` chooses which one is shown.
 * - **Stock of the sales channel** the publishable key names (`inventory_quantity`). A variant
 *   whose inventory Medusa does not manage is always available; one that allows backorders is
 *   `BackOrder` when nothing is left.
 * - **Published only**: the Store API never returns drafts, and only products of the key's
 *   sales channels.
 * - **Categories** are the collections, by handle. A category page lists its descendants' products
 *   too, as a shopper expects.
 *
 * What the Store API cannot do is left out, never faked on one page of results: a price range,
 * sorting by price, attribute filters, "in stock only" and facets. `unsupported` names them;
 * a query that asks for one is answered without it and warns once.
 */

import type {
    CatalogCollection,
    CatalogItem,
    CatalogPage,
    CatalogQuery,
    CatalogSort,
    CatalogSource,
    CatalogSummaryPage,
    CatalogVariant
} from '@intijs/core/catalog';

import { isNotFound } from '@intijs/core/errors';

import type { MedusaClient, MedusaQuery } from './client.js';

export interface MedusaCatalogOptions {
    client: MedusaClient;
    /** Catalog name: the purge route and the bound blocks use it. Default `medusa` */
    name?: string;
    /** Region whose prices and currency are shown (`reg_…`). Required: Medusa prices per region */
    regionId: string;
    /** Country of the shopper (`us`, `es`). With it, Medusa computes taxes for regions with automatic taxes */
    countryCode?: string;
    /** Prices with taxes (`included`, the default: what a consumer pays) or without. Only when Medusa computed taxes */
    taxes?: 'included' | 'excluded';
    /** Ask for stock. Default true. Needs a publishable key with one sales channel, or `salesChannelId` */
    stock?: boolean;
    /** The sales channel for stock when the key has several */
    salesChannelId?: string;
    /** Categories per request of `listCollections`. Default 100 */
    batchSize?: number;
    /** Called once per unsupported query feature. Default `console.warn` */
    warn?: (message: string) => void;
}

/** Query features the Store API has no way to answer */
export const UNSUPPORTED: ReadonlyArray<keyof CatalogQuery | `sort:${CatalogSort}`> = [
    'priceMin',
    'priceMax',
    'filters',
    'inStock',
    'facets',
    'sort:price-asc',
    'sort:price-desc'
];

// --- What Medusa answers (only the fields read here) ---

interface MedusaPrice {
    calculated_amount?: number | null;
    original_amount?: number | null;
    calculated_amount_with_tax?: number | null;
    calculated_amount_without_tax?: number | null;
    original_amount_with_tax?: number | null;
    original_amount_without_tax?: number | null;
    currency_code?: string | null;
}

interface MedusaVariant {
    id: string;
    title?: string | null;
    sku?: string | null;
    barcode?: string | null;
    ean?: string | null;
    upc?: string | null;
    calculated_price?: MedusaPrice | null;
    inventory_quantity?: number | null;
    manage_inventory?: boolean | null;
    allow_backorder?: boolean | null;
    options?: Array<{ value: string; option_id?: string | null; option?: { title?: string } | null }> | null;
}

export interface MedusaProduct {
    id: string;
    handle: string;
    title: string;
    subtitle?: string | null;
    description?: string | null;
    thumbnail?: string | null;
    material?: string | null;
    images?: Array<{ url: string; rank?: number | null }> | null;
    options?: Array<{ id: string; title: string; values?: Array<{ value: string }> | null }> | null;
    variants?: MedusaVariant[] | null;
    categories?: Array<{ id: string; name: string; handle: string }> | null;
    collection?: { id: string; title: string; handle: string } | null;
    type?: { value: string } | null;
    tags?: Array<{ value: string }> | null;
    updated_at?: string | null;
}

interface MedusaCategory {
    id: string;
    name: string;
    handle: string;
    parent_category_id?: string | null;
    updated_at?: string | null;
    category_children?: MedusaCategory[] | null;
}

const MAX_PAGE = 100;

/** Product fields on top of Medusa's defaults: prices, stock and categories */
export function productFields(stock: boolean): string {
    return ['*variants.calculated_price', ...(stock ? ['+variants.inventory_quantity'] : []), '+variants.manage_inventory', '+variants.allow_backorder', '*categories'].join(',');
}

const CATEGORY_FIELDS = 'id,name,handle,parent_category_id,updated_at';

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const finite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** The amount Medusa computed for the wanted tax treatment, and the one before discounts */
export function priceOf(price: MedusaPrice | null | undefined, want: 'included' | 'excluded') {
    if (!price) return undefined;
    const pick = (withTax: unknown, withoutTax: unknown, plain: unknown) =>
        finite(want === 'included' ? withTax : withoutTax) ?? finite(plain);
    const amount = pick(price.calculated_amount_with_tax, price.calculated_amount_without_tax, price.calculated_amount);
    if (amount === undefined) return undefined;
    const original = pick(price.original_amount_with_tax, price.original_amount_without_tax, price.original_amount);
    return {
        amount,
        currency: text(price.currency_code)?.toUpperCase(),
        compareAt: original !== undefined && original > amount ? original : undefined
    };
}

/** Stock and availability of a variant, as a shopper sees it */
export function stockOf(variant: MedusaVariant, askedForStock: boolean): Pick<CatalogVariant, 'availability' | 'quantity'> {
    if (variant.manage_inventory === false || !askedForStock) return { availability: 'InStock' };
    const quantity = Math.max(0, finite(variant.inventory_quantity) ?? 0);
    if (quantity > 0) return { availability: 'InStock', quantity };
    return { availability: variant.allow_backorder ? 'BackOrder' : 'OutOfStock', quantity };
}

/** From a Medusa product to a catalog item */
export function toItem(product: MedusaProduct, options: { taxes: 'included' | 'excluded'; stock: boolean }): CatalogItem {
    const optionTitle = new Map((product.options ?? []).map((option) => [option.id, option.title]));

    const variants: CatalogVariant[] = (product.variants ?? []).map((variant) => {
        const values: Record<string, string> = {};
        for (const value of variant.options ?? []) {
            const title = text(value.option?.title) ?? (value.option_id ? optionTitle.get(value.option_id) : undefined);
            if (title) values[title] = value.value;
        }
        return {
            id: variant.id,
            sku: text(variant.sku),
            title: text(variant.title),
            barcode: text(variant.barcode) ?? text(variant.ean) ?? text(variant.upc),
            options: values,
            price: priceOf(variant.calculated_price, options.taxes),
            ...stockOf(variant, options.stock)
        };
    });

    // The lowest price among what can be bought; among everything when nothing can
    const buyable = variants.filter((variant) => variant.availability !== 'OutOfStock' && variant.price);
    const priced = (buyable.length ? buyable : variants).filter((variant) => variant.price);
    const lowest = priced.reduce<CatalogVariant | undefined>(
        (best, variant) => (!best || Number(variant.price!.amount) < Number(best.price!.amount) ? variant : best),
        undefined
    );

    const tracked = variants.filter((variant) => variant.quantity !== undefined);
    const untracked = variants.some((variant) => variant.quantity === undefined);
    const quantity = tracked.length && !untracked ? tracked.reduce((sum, variant) => sum + (variant.quantity ?? 0), 0) : undefined;
    const availability = variants.some((variant) => variant.availability === 'InStock')
        ? 'InStock'
        : variants.some((variant) => variant.availability === 'BackOrder')
          ? 'BackOrder'
          : variants.length
            ? 'OutOfStock'
            : undefined;

    const images = [
        ...(text(product.thumbnail) ? [product.thumbnail as string] : []),
        ...[...(product.images ?? [])].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0)).map((image) => image.url)
    ].filter((url, index, all) => Boolean(url) && all.indexOf(url) === index);

    const attributes: Record<string, string[]> = {};
    for (const option of product.options ?? []) {
        const values = [...new Set((option.values ?? []).map((value) => value.value).filter(Boolean))];
        if (values.length) attributes[option.title] = values;
    }
    if (text(product.type?.value)) attributes.Type = [product.type!.value];
    const tags = (product.tags ?? []).map((tag) => tag.value).filter(Boolean);
    if (tags.length) attributes.Tags = tags;
    if (text(product.collection?.title)) attributes.Collection = [product.collection!.title];
    if (text(product.material)) attributes.Material = [product.material as string];

    const single = variants.length === 1 ? variants[0] : undefined;

    return {
        id: product.handle,
        slug: product.handle,
        title: product.title,
        description: text(product.description),
        images,
        sku: single?.sku,
        barcode: single?.barcode,
        collections: (product.categories ?? []).map((category) => ({ id: category.id, slug: category.handle, title: category.name })),
        price: lowest?.price,
        availability,
        quantity,
        variants: variants.length > 1 ? variants : undefined,
        attributes: Object.keys(attributes).length ? attributes : undefined,
        updatedAt: text(product.updated_at),
        extra: {
            medusaId: product.id,
            subtitle: text(product.subtitle),
            collection: product.collection ? { id: product.collection.id, handle: product.collection.handle, title: product.collection.title } : undefined,
            taxes: options.taxes
        }
    };
}

const ORDER: Partial<Record<CatalogSort, string>> = {
    name: 'title',
    newest: '-created_at'
};

/** Several values of one filter, as Medusa's query parser reads arrays: `category_id[0]=…` */
function many(key: string, values: string[]): MedusaQuery {
    if (values.length === 1) return { [key]: values[0] };
    return Object.fromEntries(values.map((value, index) => [`${key}[${index}]`, value]));
}

/** The category and every category under it */
function descendantIds(category: MedusaCategory): string[] {
    return [category.id, ...(category.category_children ?? []).flatMap(descendantIds)];
}

const toCollection = (category: MedusaCategory): CatalogCollection => ({
    id: category.id,
    slug: category.handle,
    title: category.name,
    parentId: text(category.parent_category_id),
    updatedAt: text(category.updated_at)
});

export function medusaCatalogSource(options: MedusaCatalogOptions): CatalogSource & { readonly unsupported: typeof UNSUPPORTED } {
    const { client } = options;
    if (!options.regionId) throw new Error('[medusa] `regionId` is required: Medusa has no price outside a region.');
    const name = options.name ?? 'medusa';
    const taxes = options.taxes ?? 'included';
    const stock = options.stock ?? true;
    const batch = Math.max(1, Math.min(MAX_PAGE, options.batchSize ?? MAX_PAGE));
    const warn = options.warn ?? ((message: string) => console.warn(message));
    const fields = productFields(stock);

    const warned = new Set<string>();
    const unsupported = (feature: string) => {
        if (warned.has(feature)) return;
        warned.add(feature);
        warn(`[medusa] The Store API cannot answer "${feature}": the listing is returned without it.`);
    };

    /** Region, country and sales channel: what makes Medusa compute prices, taxes and stock */
    const context: MedusaQuery = {
        region_id: options.regionId,
        country_code: options.countryCode?.toLowerCase(),
        sales_channel_id: stock ? options.salesChannelId : undefined
    };

    const products = (query: MedusaQuery) =>
        client.get<{ products: MedusaProduct[]; count: number }>('products', { fields, ...context, ...query }, { resource: 'products' });

    async function categoryByHandle(handle: string, withDescendants = false): Promise<MedusaCategory | null> {
        const answer = await client.get<{ product_categories: MedusaCategory[] }>(
            'product-categories',
            {
                handle,
                limit: 1,
                fields: withDescendants ? `${CATEGORY_FIELDS},*category_children` : CATEGORY_FIELDS,
                include_descendants_tree: withDescendants || undefined
            },
            { resource: 'product-categories' }
        );
        return answer.product_categories?.[0] ?? null;
    }

    const item = (product: MedusaProduct) => toItem(product, { taxes, stock });

    return {
        name,
        unsupported: UNSUPPORTED,
        idOf: (slug) => slug,

        async getItem(slug) {
            if (!slug) return null;
            const answer = await products({ handle: slug, limit: 1 });
            const product = answer.products?.find((candidate) => candidate.handle === slug);
            return product ? item(product) : null;
        },

        async list(query: CatalogQuery = {}): Promise<CatalogPage> {
            const pageSize = Math.max(1, Math.min(MAX_PAGE, query.pageSize ?? 24));
            const page = Math.max(1, query.page ?? 1);

            if (query.priceMin !== undefined) unsupported('priceMin');
            if (query.priceMax !== undefined) unsupported('priceMax');
            if (query.inStock) unsupported('inStock');
            if (query.facets?.length) unsupported('facets');
            if (Object.values(query.filters ?? {}).some((values) => values.length)) unsupported('filters');
            if (query.sort === 'price-asc' || query.sort === 'price-desc') unsupported(`sort:${query.sort}`);

            const filter: MedusaQuery = {};
            if (query.search) filter.q = query.search;
            if (query.collection) {
                // A slug (handle) or an id (`pcat_…`)
                const category = query.collection.startsWith('pcat_')
                    ? { id: query.collection, name: '', handle: '' }
                    : await categoryByHandle(query.collection, true);
                if (!category) return { items: [], total: 0, page, pageSize };
                Object.assign(filter, many('category_id', descendantIds(category)));
            }
            const order = query.sort ? ORDER[query.sort] : undefined;

            const answer = await products({ ...filter, order, limit: pageSize, offset: (page - 1) * pageSize });
            return { items: (answer.products ?? []).map(item), total: answer.count ?? 0, page, pageSize };
        },

        async listCollections(): Promise<CatalogCollection[]> {
            const all: CatalogCollection[] = [];
            for (let offset = 0; ; offset += batch) {
                const answer = await client.get<{ product_categories: MedusaCategory[]; count: number }>(
                    'product-categories',
                    { fields: CATEGORY_FIELDS, limit: batch, offset, order: 'rank' },
                    { resource: 'product-categories' }
                );
                const rows = answer.product_categories ?? [];
                all.push(...rows.map(toCollection));
                if (rows.length < batch || all.length >= (answer.count ?? 0)) return all;
            }
        },

        async getCollection(slug) {
            const category = slug.startsWith('pcat_')
                ? (await client.get<{ product_category?: MedusaCategory }>(`product-categories/${encodeURIComponent(slug)}`, { fields: CATEGORY_FIELDS }, { resource: 'product-category' })
                      .catch((error) => (isNotFound(error) ? { product_category: undefined } : Promise.reject(error)))).product_category ?? null
                : await categoryByHandle(slug);
            return category ? toCollection(category) : null;
        },

        async listSummaries({ page, pageSize }): Promise<CatalogSummaryPage> {
            // Handles only: no prices, so no region and no stock lookups, and a page as large as asked
            const answer = await client.get<{ products: Array<Pick<MedusaProduct, 'handle' | 'updated_at'>>; count: number }>(
                'products',
                { fields: 'id,handle,updated_at', order: 'id', limit: pageSize, offset: (page - 1) * pageSize },
                { resource: 'products' }
            );
            return {
                items: (answer.products ?? []).map((product) => ({ slug: product.handle, updatedAt: text(product.updated_at) })),
                total: answer.count ?? 0
            };
        }
    };
}
