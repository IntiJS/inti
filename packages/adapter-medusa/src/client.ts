/**
 * Talking to Medusa: the Store API, read with a publishable key.
 *
 * - **No secret on the site.** The Store API is public by design: a publishable key
 *   (`x-publishable-api-key`) only names the sales channels the site sells in. Nothing here can
 *   write or read what a shopper could not.
 * - **Locale** through `x-medusa-locale`, so Medusa's translation module answers in the site's
 *   language.
 * - Requests go through the core's HTTP client: a time limit, typed errors, retries for reads
 *   and ETags. Medusa's own error (`{ type, message }`) becomes the message.
 */

import { createHttpClient, type HttpClient } from '@intijs/core/http';

export interface MedusaClientOptions {
    /** Origin of the Medusa server, e.g. https://shop-api.example.com */
    url: string;
    /** Publishable API key (`pk_…`). It names the sales channels the site sells in */
    publishableKey: string;
    /** Locale for translated fields: `es-ES`. Sent as `x-medusa-locale` */
    locale?: string;
    /** Milliseconds per request. Default 10000 */
    timeoutMs?: number;
    fetch?: typeof fetch;
}

export type MedusaQuery = Record<string, string | number | boolean | undefined | null>;

export interface MedusaClient {
    /** `GET /store/<path>` with the query, as Medusa answers it */
    get<T = unknown>(path: string, query?: MedusaQuery, options?: { resource?: string }): Promise<T>;
}

/** Medusa's error body, when there is one: `{ type, message }` */
function medusaMessage(error: unknown): string | undefined {
    const body = (error as { body?: string })?.body;
    if (!body) return undefined;
    try {
        const parsed = JSON.parse(body);
        return typeof parsed?.message === 'string' ? parsed.message : undefined;
    } catch {
        return undefined;
    }
}

export function createMedusaClient(options: MedusaClientOptions): MedusaClient {
    if (!options.url) throw new Error('[medusa] `url` is required: the origin of the Medusa server.');
    if (!options.publishableKey) throw new Error('[medusa] `publishableKey` is required: Medusa refuses Store API requests without one.');

    const http: HttpClient = createHttpClient({
        name: 'medusa',
        baseUrl: options.url.replace(/\/+$/, ''),
        timeoutMs: options.timeoutMs ?? 10_000,
        headers: {
            'x-publishable-api-key': options.publishableKey,
            ...(options.locale ? { 'x-medusa-locale': options.locale } : {})
        },
        fetch: options.fetch
    });

    return {
        async get<T>(path: string, query: MedusaQuery = {}, call: { resource?: string } = {}): Promise<T> {
            try {
                return await http.get<T>(`/store/${path.replace(/^\/+/, '')}`, { query, resource: call.resource });
            } catch (error) {
                const message = medusaMessage(error);
                if (message && error instanceof Error && !error.message.includes(message)) {
                    error.message = `${error.message.split(' — ')[0]} — ${message}`;
                }
                throw error;
            }
        }
    };
}
