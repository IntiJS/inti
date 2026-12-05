import { describe, test, expect } from 'bun:test';
import { signCatalogPurge } from '@intijs/core/catalog';
import { createMedusaClient, medusaCatalogSource, medusaPurgeRoute, toItem, priceOf, stockOf, type MedusaProduct } from '../src/index.js';
import { collect, noticeFor, sign } from '../medusa/inti-purge.js';

type Call = { url: URL; headers: Record<string, string> };

function server(handler: (call: Call) => { status?: number; body?: unknown }) {
    const calls: Call[] = [];
    const fetch = (async (input: string, init: RequestInit = {}) => {
        const headers = Object.fromEntries(new Headers(init.headers).entries());
        const call = { url: new URL(String(input)), headers };
        calls.push(call);
        const result = handler(call);
        return new Response(JSON.stringify(result.body ?? null), { status: result.status ?? 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    return { fetch, calls };
}

/** A product as Medusa 2.23's Store API answers it with the fields this adapter asks for */
const SHIRT: MedusaProduct = {
    id: 'prod_01',
    handle: 'blue-shirt',
    title: 'Blue shirt',
    subtitle: 'Organic cotton',
    description: '<p>Soft.</p>',
    thumbnail: 'https://cdn.test/shirt.jpg',
    material: 'Cotton',
    images: [
        { url: 'https://cdn.test/back.jpg', rank: 1 },
        { url: 'https://cdn.test/shirt.jpg', rank: 0 }
    ],
    options: [
        { id: 'opt_size', title: 'Size', values: [{ value: 'S' }, { value: 'M' }] },
        { id: 'opt_color', title: 'Color', values: [{ value: 'Blue' }] }
    ],
    variants: [
        {
            id: 'variant_s',
            title: 'S / Blue',
            sku: 'SH-S',
            options: [
                { value: 'S', option_id: 'opt_size' },
                { value: 'Blue', option_id: 'opt_color' }
            ],
            calculated_price: {
                calculated_amount: 20,
                original_amount: 25,
                calculated_amount_with_tax: 24.2,
                calculated_amount_without_tax: 20,
                original_amount_with_tax: 30.25,
                original_amount_without_tax: 25,
                currency_code: 'eur'
            },
            inventory_quantity: 0,
            manage_inventory: true,
            allow_backorder: false
        },
        {
            id: 'variant_m',
            title: 'M / Blue',
            sku: 'SH-M',
            options: [
                { value: 'M', option_id: 'opt_size' },
                { value: 'Blue', option_id: 'opt_color' }
            ],
            calculated_price: { calculated_amount: 22, original_amount: 22, calculated_amount_with_tax: 26.62, calculated_amount_without_tax: 22, currency_code: 'eur' },
            inventory_quantity: 3,
            manage_inventory: true,
            allow_backorder: false
        }
    ],
    categories: [{ id: 'pcat_shirts', name: 'Shirts', handle: 'shirts' }],
    collection: { id: 'pcol_summer', title: 'Summer', handle: 'summer' },
    type: { value: 'Apparel' },
    tags: [{ value: 'organic' }],
    updated_at: '2026-12-01T10:00:00.000Z'
};

describe('client', () => {
    test('the Store API, with the publishable key and the locale', async () => {
        const medusa = server(() => ({ body: { products: [] } }));
        const client = createMedusaClient({ url: 'https://api.test/', publishableKey: 'pk_1', locale: 'es-ES', fetch: medusa.fetch });
        await client.get('products', { handle: 'x', limit: 1 });
        expect(medusa.calls[0].url.pathname).toBe('/store/products');
        expect(medusa.calls[0].url.searchParams.get('handle')).toBe('x');
        expect(medusa.calls[0].headers['x-publishable-api-key']).toBe('pk_1');
        expect(medusa.calls[0].headers['x-medusa-locale']).toBe('es-ES');
    });

    test("Medusa's own message ends up in the error", async () => {
        const medusa = server(() => ({ status: 400, body: { type: 'invalid_data', message: 'Region with id reg_x not found' } }));
        const client = createMedusaClient({ url: 'https://api.test', publishableKey: 'pk_1', fetch: medusa.fetch });
        await expect(client.get('products')).rejects.toThrow('Region with id reg_x not found');
    });

    test('without a key or a region it refuses to start', () => {
        expect(() => createMedusaClient({ url: 'https://api.test', publishableKey: '' })).toThrow('publishableKey');
        const client = createMedusaClient({ url: 'https://api.test', publishableKey: 'pk_1' });
        expect(() => medusaCatalogSource({ client, regionId: '' })).toThrow('regionId');
    });
});

describe('products to items', () => {
    test('handle as slug and id; variants with option titles; prices with taxes; lowest buyable price', () => {
        const item = toItem(SHIRT, { taxes: 'included', stock: true });
        expect(item.id).toBe('blue-shirt');
        expect(item.slug).toBe('blue-shirt');
        expect(item.variants?.map((variant) => variant.options)).toEqual([
            { Size: 'S', Color: 'Blue' },
            { Size: 'M', Color: 'Blue' }
        ]);
        // S is cheaper but sold out: the price shown is M's
        expect(item.price).toEqual({ amount: 26.62, currency: 'EUR', compareAt: undefined });
        expect(item.variants?.[0].price).toEqual({ amount: 24.2, currency: 'EUR', compareAt: 30.25 });
        expect(item.availability).toBe('InStock');
        expect(item.quantity).toBe(3);
        expect(item.images).toEqual(['https://cdn.test/shirt.jpg', 'https://cdn.test/back.jpg']);
        expect(item.collections).toEqual([{ id: 'pcat_shirts', slug: 'shirts', title: 'Shirts' }]);
        expect(item.attributes).toEqual({ Size: ['S', 'M'], Color: ['Blue'], Type: ['Apparel'], Tags: ['organic'], Collection: ['Summer'], Material: ['Cotton'] });
        expect(item.extra?.medusaId).toBe('prod_01');
    });

    test('without taxes computed, the plain amount; excluded picks the net one', () => {
        expect(priceOf({ calculated_amount: 10, original_amount: 10, currency_code: 'usd' }, 'included')).toEqual({ amount: 10, currency: 'USD', compareAt: undefined });
        expect(priceOf(SHIRT.variants![0].calculated_price, 'excluded')).toEqual({ amount: 20, currency: 'EUR', compareAt: 25 });
        expect(priceOf(null, 'included')).toBeUndefined();
        expect(priceOf({ calculated_amount: null }, 'included')).toBeUndefined();
    });

    test('stock: unmanaged is always available, backorders say so, zero is out', () => {
        expect(stockOf({ id: 'v', manage_inventory: false, inventory_quantity: 0 }, true)).toEqual({ availability: 'InStock' });
        expect(stockOf({ id: 'v', manage_inventory: true, inventory_quantity: 0, allow_backorder: true }, true)).toEqual({ availability: 'BackOrder', quantity: 0 });
        expect(stockOf({ id: 'v', manage_inventory: true, inventory_quantity: -2 }, true)).toEqual({ availability: 'OutOfStock', quantity: 0 });
        expect(stockOf({ id: 'v', manage_inventory: true, inventory_quantity: 0 }, false)).toEqual({ availability: 'InStock' });
    });

    test('one variant: no variant list, its SKU on the item; quantity unknown when a variant is not tracked', () => {
        const single = toItem({ ...SHIRT, variants: [SHIRT.variants![1]] }, { taxes: 'included', stock: true });
        expect(single.variants).toBeUndefined();
        expect(single.sku).toBe('SH-M');
        const mixed = toItem({ ...SHIRT, variants: [SHIRT.variants![1], { ...SHIRT.variants![0], manage_inventory: false }] }, { taxes: 'included', stock: true });
        expect(mixed.quantity).toBeUndefined();
    });
});

describe('catalog source', () => {
    const categories = {
        product_categories: [
            {
                id: 'pcat_clothes',
                name: 'Clothes',
                handle: 'clothes',
                category_children: [{ id: 'pcat_shirts', name: 'Shirts', handle: 'shirts', category_children: [{ id: 'pcat_polo', name: 'Polo', handle: 'polo' }] }]
            }
        ],
        count: 1
    };

    function source(extra: Partial<Parameters<typeof medusaCatalogSource>[0]> = {}, handler?: (call: Call) => { status?: number; body?: unknown }) {
        const medusa = server(
            handler ??
                ((call) => {
                    if (call.url.pathname === '/store/product-categories') return { body: categories };
                    return { body: { products: [SHIRT], count: 41, offset: 0, limit: 24 } };
                })
        );
        const client = createMedusaClient({ url: 'https://api.test', publishableKey: 'pk_1', fetch: medusa.fetch });
        return { medusa, catalog: medusaCatalogSource({ client, regionId: 'reg_eu', countryCode: 'ES', ...extra }) };
    }

    test('getItem asks by handle in the region, with prices, stock and categories', async () => {
        const { medusa, catalog } = source({ salesChannelId: 'sc_web' });
        const item = await catalog.getItem('blue-shirt');
        expect(item?.title).toBe('Blue shirt');
        const params = medusa.calls[0].url.searchParams;
        expect(params.get('handle')).toBe('blue-shirt');
        expect(params.get('region_id')).toBe('reg_eu');
        expect(params.get('country_code')).toBe('es');
        expect(params.get('sales_channel_id')).toBe('sc_web');
        expect(params.get('fields')).toBe('*variants.calculated_price,+variants.inventory_quantity,+variants.manage_inventory,+variants.allow_backorder,*categories');
    });

    test('getItem: another handle in the answer, or none, is null', async () => {
        const { catalog } = source({}, () => ({ body: { products: [], count: 0 } }));
        expect(await catalog.getItem('missing')).toBeNull();
        const other = source({}, () => ({ body: { products: [SHIRT], count: 1 } }));
        expect(await other.catalog.getItem('red-shirt')).toBeNull();
    });

    test('a category lists its descendants too; pages become offsets; name sorts by title', async () => {
        const { medusa, catalog } = source();
        const page = await catalog.list({ collection: 'clothes', page: 3, pageSize: 10, sort: 'name', search: 'shirt' });
        expect(page).toMatchObject({ total: 41, page: 3, pageSize: 10 });
        const [categoryCall, productCall] = medusa.calls;
        expect(categoryCall.url.searchParams.get('handle')).toBe('clothes');
        expect(categoryCall.url.searchParams.get('include_descendants_tree')).toBe('true');
        const params = productCall.url.searchParams;
        expect([params.get('category_id[0]'), params.get('category_id[1]'), params.get('category_id[2]')]).toEqual(['pcat_clothes', 'pcat_shirts', 'pcat_polo']);
        expect(params.get('offset')).toBe('20');
        expect(params.get('limit')).toBe('10');
        expect(params.get('order')).toBe('title');
        expect(params.get('q')).toBe('shirt');
    });

    test('an unknown category is an empty page, without asking for products', async () => {
        const { medusa, catalog } = source({}, () => ({ body: { product_categories: [], count: 0 } }));
        expect(await catalog.list({ collection: 'nope' })).toEqual({ items: [], total: 0, page: 1, pageSize: 24 });
        expect(medusa.calls).toHaveLength(1);
    });

    test('what the Store API cannot answer is left out, with one warning each', async () => {
        const warnings: string[] = [];
        const { medusa, catalog } = source({ warn: (message) => warnings.push(message) });
        const query = { priceMin: 5, filters: { Size: ['M'] }, inStock: true, sort: 'price-asc' as const };
        await catalog.list(query);
        await catalog.list(query);
        expect(warnings).toHaveLength(4);
        const params = medusa.calls[0].url.searchParams;
        expect(params.has('order')).toBe(false);
        expect([...params.keys()].some((key) => /price|filter|stock/i.test(key))).toBe(false);
        expect((catalog as unknown as { unsupported: string[] }).unsupported).toContain('sort:price-desc');
    });

    test('collections page through categories; one by handle or id, 404 is null', async () => {
        let served = 0;
        const { catalog } = source({ batchSize: 2 }, (call) => {
            if (call.url.pathname === '/store/product-categories/pcat_gone') return { status: 404, body: { type: 'not_found', message: 'gone' } };
            if (call.url.pathname === '/store/product-categories/pcat_shirts') return { body: { product_category: { id: 'pcat_shirts', name: 'Shirts', handle: 'shirts', parent_category_id: 'pcat_clothes' } } };
            if (call.url.searchParams.get('handle')) return { body: { product_categories: [{ id: 'pcat_shirts', name: 'Shirts', handle: 'shirts' }] } };
            const rows = [
                { id: 'a', name: 'A', handle: 'a' },
                { id: 'b', name: 'B', handle: 'b', parent_category_id: 'a' },
                { id: 'c', name: 'C', handle: 'c' }
            ];
            const offset = Number(call.url.searchParams.get('offset'));
            served++;
            return { body: { product_categories: rows.slice(offset, offset + 2), count: 3 } };
        });
        expect((await catalog.listCollections!()).map((row) => [row.slug, row.parentId])).toEqual([
            ['a', undefined],
            ['b', 'a'],
            ['c', undefined]
        ]);
        expect(served).toBe(2);
        expect((await catalog.getCollection!('shirts'))?.id).toBe('pcat_shirts');
        expect((await catalog.getCollection!('pcat_shirts'))?.parentId).toBe('pcat_clothes');
        expect(await catalog.getCollection!('pcat_gone')).toBeNull();
    });

    test('the sitemap reads handles only, as many as asked, without the region', async () => {
        const { medusa, catalog } = source({}, () => ({ body: { products: [{ handle: 'blue-shirt', updated_at: '2026-12-01T10:00:00.000Z' }], count: 1 } }));
        const page = await catalog.listSummaries!({ page: 2, pageSize: 1000 });
        expect(page).toEqual({ items: [{ slug: 'blue-shirt', updatedAt: '2026-12-01T10:00:00.000Z' }], total: 1 });
        const params = medusa.calls[0].url.searchParams;
        expect(params.get('fields')).toBe('id,handle,updated_at');
        expect(params.get('limit')).toBe('1000');
        expect(params.get('offset')).toBe('1000');
        expect(params.has('region_id')).toBe(false);
    });
});

describe('purge', () => {
    function cache() {
        const dropped: string[][] = [];
        return { dropped, cache: { invalidateByTags: async (tags: string[]) => void dropped.push(tags) } as never };
    }

    test('the route accepts a notice signed by the subscriber, and nothing unsigned', async () => {
        const { dropped, cache: manager } = cache();
        const route = medusaPurgeRoute({ cache: manager, secret: 's3cret' });
        const body = JSON.stringify({ source: 'medusa', ids: ['blue-shirt'] });

        const unsigned = await route({ request: new Request('https://site.test/api/medusa/purge', { method: 'POST', body }) });
        expect(unsigned.status).toBe(401);

        const signed = await route({ request: new Request('https://site.test/api/medusa/purge', { method: 'POST', body, headers: { 'x-inti-signature': sign(body, 's3cret') } }) });
        expect(signed.status).toBe(200);
        expect(dropped).toEqual([['catalog:medusa:lists', 'catalog:medusa:item:blue-shirt']]);
    });

    test("the subscriber's signature is the core's", async () => {
        expect(sign('{"all":true}', 'k')).toBe(await signCatalogPurge('{"all":true}', 'k'));
    });

    test('handles through variants, stock levels and orders; doubt purges everything', async () => {
        const graph = async ({ entity }: { entity: string }) => {
            if (entity === 'order') return { data: [{ items: [{ variant: { product: { handle: 'a' } } }, { variant: { product: { handle: 'b' } } }, { variant: null }] }] };
            if (entity === 'inventory_level') return { data: [{ inventory_item: { variants: [{ product: { handle: 'a' } }, { product: { handle: 'a' } }] } }] };
            if (entity === 'product') return { data: [] };
            throw new Error('unknown');
        };
        expect(await noticeFor('order.placed', 'order_1', graph)).toEqual({ source: 'medusa', ids: ['a', 'b'] });
        expect(await noticeFor('inventory-level.updated', 'ilev_1', graph)).toEqual({ source: 'medusa', ids: ['a'] });
        expect(await noticeFor('product.updated', 'prod_gone', graph)).toEqual({ source: 'medusa', all: true });
        expect(await noticeFor('product-variant.updated', 'variant_1', graph)).toEqual({ source: 'medusa', all: true });
        expect(await noticeFor('product.deleted', 'prod_1', graph)).toEqual({ source: 'medusa', all: true });
        expect(await noticeFor('price-list.updated', 'plist_1', graph)).toEqual({ source: 'medusa', all: true });
        expect(collect({ a: [{ b: 'x' }, { b: '' }, { b: 3 }] }, ['a', 'b'])).toEqual(['x']);
    });
});
