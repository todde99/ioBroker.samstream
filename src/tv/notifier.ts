import crypto from 'node:crypto';
import { SamstreamError } from './constants.js';

export const NOTIFIER_PORT = 8181;
const MAX_IMAGE_URL = 2048;
const TIMEOUT_MS = 5000;
const HEALTH_TIMEOUT_MS = 3000;

export interface NotifyOptions {
    icon?: string;
    image?: string;
    port?: number;
}

export function validateImageUrl(value?: string): string {
    if (!value) {
        return '';
    }
    const text = value.trim();
    if (!text) {
        return '';
    }
    if (text.length > MAX_IMAGE_URL) {
        throw new SamstreamError(`image address is longer than ${MAX_IMAGE_URL} characters`);
    }
    if (/[\s\x00-\x1f\x7f]/.test(text)) {
        throw new SamstreamError('image address must not contain spaces or control characters');
    }
    let parsed: URL;
    try {
        parsed = new URL(text);
    } catch {
        throw new SamstreamError('image is not a valid URL');
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
        throw new SamstreamError('image must be an http:// or https:// address');
    }
    return text;
}

function hmacSignature(secret: string, parts: string[]): string {
    const message = parts.join('\n');
    return crypto.createHmac('sha256', Buffer.from(secret, 'utf-8')).update(message, 'utf-8').digest('hex');
}

export function buildSignedNotifyUrl(
    host: string,
    secret: string,
    title: string,
    content: string,
    options: NotifyOptions = {},
): string {
    const icon = (options.icon ?? '').trim();
    const image = validateImageUrl(options.image);
    const port = options.port ?? NOTIFIER_PORT;
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomBytes(8).toString('hex');
    const sig = hmacSignature(secret, [ts, nonce, title, content, icon, image]);

    const url = new URL(`http://${host}:${port}/notify`);
    url.searchParams.set('title', title);
    url.searchParams.set('content', content);
    url.searchParams.set('icon', icon);
    url.searchParams.set('image', image);
    url.searchParams.set('ts', ts);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('sig', sig);
    return url.toString();
}

export async function checkNotifierAlive(host: string, port: number = NOTIFIER_PORT): Promise<boolean> {
    try {
        const resp = await fetch(`http://${host}:${port}/health`, {
            method: 'GET',
            signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
        });
        return resp.status === 200;
    } catch {
        return false;
    }
}

export async function postNativeNotification(
    host: string,
    secret: string,
    title: string,
    content: string,
    options: NotifyOptions = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
    if (!secret) {
        return { ok: false, error: 'Kein Notifier-Secret (tv_secret / shared.key) konfiguriert.' };
    }
    try {
        const url = buildSignedNotifyUrl(host, secret, title, content, options);
        const resp = await fetch(url, {
            method: 'GET',
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (resp.status === 200) {
            return { ok: true, status: 200 };
        }
        return { ok: false, status: resp.status, error: `Notifier on ${host} refused the post: HTTP ${resp.status}` };
    } catch (err) {
        return { ok: false, error: `Could not reach notifier on ${host}:${options.port ?? NOTIFIER_PORT}: ${String(err)}` };
    }
}
