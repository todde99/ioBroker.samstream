import crypto from 'node:crypto';
import WebSocket from 'ws';
import {
    SamstreamAuthError,
    SamstreamConnectionError,
    SamstreamError,
    SamstreamTimeoutError,
    WS_PORT_SECURE,
} from './constants.js';

const SETTINGS_ENDPOINT = 'com.samsung.tv.mobilebff';
const SETTINGS_EVENT = '/sec/tv/appdata/mobilebff';
const PREFIX = 's/setting.layer.';
const SOURCE_PREFIX = 's/source.layer.';
const CMD_SOURCES = 'get.extsources';
const CMD_LAUNCH_SOURCE = 'launch.extsource';
const CMD_READ = 'get.settings.data';
const CMD_UPDATE = 'event.setting.update';
const STATUS_OK = '100';
const PRIVATE_TILES = new Set(['network', 'bt_devices', 'more', 'support', 'multiview']);
const ON_OFF_ICON = /_(on|off)(?:\.[a-z]+)?$/i;

const READY_TIMEOUT_MS = 10_000;
const REPLY_TIMEOUT_MS = 10_000;
const QUIET_MS = 2_500;
const COLLECT_LIMIT_MS = 15_000;

export interface TvSetting {
    key: string;
    value: string | null;
    label: string | null;
    choices: string[];
    dimmed: boolean;
    placeholder: boolean;
}

export interface TvSource {
    sourceId: string;
    name: string;
    current: boolean;
    powered: boolean;
}

function extractToken(element: Record<string, unknown>): string | null {
    const itemId = element.id;
    if (typeof itemId === 'string' && itemId.includes('@')) {
        const idx = itemId.lastIndexOf('@');
        const token = itemId.slice(idx + 1);
        if (token) {
            return token;
        }
    }
    const icon = element.icon;
    if (typeof icon === 'string') {
        const match = ON_OFF_ICON.exec(icon);
        if (match) {
            return match[1].toLowerCase();
        }
    }
    return null;
}

function parseTile(tile: unknown): TvSetting | null {
    if (!tile || typeof tile !== 'object') {
        return null;
    }
    const obj = tile as Record<string, unknown>;
    const tileId = obj.id;
    if (typeof tileId !== 'string' || !tileId.startsWith(PREFIX)) {
        return null;
    }
    const key = tileId.slice(PREFIX.length);
    if (!key || PRIVATE_TILES.has(key)) {
        return null;
    }
    const elements = obj.elements;
    if (!Array.isArray(elements) || elements.length === 0 || !elements.every((e) => e && typeof e === 'object')) {
        return null;
    }
    const idxRaw = obj.current_element_index ?? 0;
    const index = typeof idxRaw === 'number' ? idxRaw : Number.parseInt(String(idxRaw), 10);
    if (!Number.isInteger(index) || index < 0 || index >= elements.length) {
        return null;
    }
    const opts = elements as Record<string, unknown>[];
    const current = opts[index];
    const subTitle = current.subTitle;
    return {
        key,
        value: extractToken(current),
        label: typeof subTitle === 'string' && subTitle ? subTitle : null,
        choices: opts.map(extractToken).filter((t): t is string => t !== null),
        dimmed: current.dim === 'true',
        placeholder: opts.length === 1 && current.dim === 'true',
    };
}

function parseTiles(tiles: unknown): Record<string, TvSetting> {
    const out: Record<string, TvSetting> = {};
    if (!Array.isArray(tiles)) {
        return out;
    }
    for (const tile of tiles) {
        const setting = parseTile(tile);
        if (setting) {
            out[setting.key] = setting;
        }
    }
    return out;
}

function mergeSettings(into: Record<string, TvSetting>, incoming: Record<string, TvSetting>): void {
    for (const [key, setting] of Object.entries(incoming)) {
        const old = into[key];
        if (setting.placeholder && old && !old.placeholder) {
            continue;
        }
        into[key] = setting;
    }
}

function parseSources(response: unknown): TvSource[] {
    if (!Array.isArray(response)) {
        return [];
    }
    const out: TvSource[] = [];
    for (const item of response) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        const obj = item as Record<string, unknown>;
        const sourceId = obj.sourceId;
        const title = obj.title;
        if (
            typeof sourceId === 'string' &&
            sourceId.startsWith(SOURCE_PREFIX) &&
            typeof title === 'string' &&
            title
        ) {
            out.push({
                sourceId,
                name: title,
                current: obj.currentSource === 'true',
                powered: obj.powerState === '1',
            });
        }
    }
    return out;
}

/** Reader/commander for the TV's `com.samsung.tv.mobilebff` WebSocket channel. */
export class SettingsChannel {
    private readonly host: string;
    private readonly token?: string;
    private readonly name: string;
    private readonly onToken?: (token: string) => void;

    constructor(
        host: string,
        options: {
            token?: string;
            name: string;
            onToken?: (token: string) => void;
        },
    ) {
        this.host = host;
        this.token = options.token;
        this.name = options.name;
        this.onToken = options.onToken;
    }

    private get url(): string {
        const b64Name = encodeURIComponent(Buffer.from(this.name, 'utf-8').toString('base64'));
        let url = `wss://${this.host}:${WS_PORT_SECURE}/api/v2/channels/${SETTINGS_ENDPOINT}?name=${b64Name}`;
        if (this.token) {
            url += `&token=${this.token}`;
        }
        return url;
    }

    async read(): Promise<Record<string, TvSetting>> {
        const ws = await this.openChannel();
        try {
            const seqId = `samstream.${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
            this.emitCommand(ws, CMD_READ, seqId, {});
            const settings = await this.waitReply(ws, seqId);
            const updates = await this.collectUpdates(ws);
            mergeSettings(settings, updates);
            return settings;
        } finally {
            ws.close();
        }
    }

    async command(commandId: string, params: Record<string, unknown> = {}): Promise<unknown> {
        const ws = await this.openChannel();
        try {
            const seqId = `samstream.${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
            this.emitCommand(ws, commandId, seqId, params);
            return await new Promise<unknown>((resolve, reject) => {
                const timer = setTimeout(() => {
                    cleanup();
                    reject(new SamstreamTimeoutError(`No answer to ${commandId} from ${this.host}`));
                }, REPLY_TIMEOUT_MS);

                const onMessage = (raw: WebSocket.RawData): void => {
                    try {
                        const frame = this.parseFrame(raw);
                        if (!frame) {
                            return;
                        }
                        const msg = this.decodeMessage(frame);
                        if (!msg || msg.seqId !== seqId) {
                            return;
                        }
                        cleanup();
                        if (msg.statusCode !== STATUS_OK) {
                            reject(new SamstreamError(`${this.host} refused ${commandId} (${String(msg.statusCode)})`));
                            return;
                        }
                        resolve(msg.response);
                    } catch (err) {
                        cleanup();
                        reject(err);
                    }
                };
                const onClose = (): void => {
                    cleanup();
                    reject(new SamstreamConnectionError(`The settings channel to ${this.host} closed`));
                };
                const onError = (err: Error): void => {
                    cleanup();
                    reject(new SamstreamConnectionError(`The settings channel to ${this.host} errored: ${err.message}`));
                };
                const cleanup = (): void => {
                    clearTimeout(timer);
                    ws.off('message', onMessage);
                    ws.off('close', onClose);
                    ws.off('error', onError);
                };
                ws.on('message', onMessage);
                ws.on('close', onClose);
                ws.on('error', onError);
            });
        } finally {
            ws.close();
        }
    }

    async readSources(): Promise<TvSource[]> {
        return parseSources(await this.command(CMD_SOURCES));
    }

    async launchSource(sourceId: string): Promise<void> {
        await this.command(CMD_LAUNCH_SOURCE, { requestId: sourceId });
    }

    private emitCommand(ws: WebSocket, id: string, seqId: string, params: Record<string, unknown>): void {
        ws.send(
            JSON.stringify({
                method: 'ms.channel.emit',
                params: {
                    event: SETTINGS_EVENT,
                    to: 'host',
                    data: JSON.stringify({
                        version: '0.2',
                        id,
                        seqId,
                        lastUpdated: '',
                        params,
                        timeout: REPLY_TIMEOUT_MS,
                    }),
                },
            }),
        );
    }

    private openChannel(): Promise<WebSocket> {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(this.url, { rejectUnauthorized: false });
            let connected = false;
            const timer = setTimeout(() => {
                cleanup();
                ws.close();
                reject(new SamstreamTimeoutError(`The settings channel on ${this.host} never became ready`));
            }, READY_TIMEOUT_MS);

            const onMessage = (raw: WebSocket.RawData): void => {
                try {
                    const frame = this.parseFrame(raw);
                    if (!frame) {
                        return;
                    }
                    if (frame.event === 'ms.channel.connect') {
                        connected = true;
                        const data = frame.data;
                        if (data && typeof data === 'object') {
                            const tok = (data as Record<string, unknown>).token;
                            if (typeof tok === 'string' && tok && this.onToken) {
                                this.onToken(tok);
                            }
                        }
                    } else if (frame.event === 'ms.channel.ready' && connected) {
                        cleanup();
                        resolve(ws);
                    }
                } catch (err) {
                    cleanup();
                    ws.close();
                    reject(err);
                }
            };

            const onError = (err: Error): void => {
                cleanup();
                reject(new SamstreamConnectionError(`Cannot open the settings channel on ${this.host}:${WS_PORT_SECURE}: ${err.message}`));
            };

            const onClose = (): void => {
                cleanup();
                reject(new SamstreamConnectionError(`The settings channel to ${this.host} closed`));
            };

            const cleanup = (): void => {
                clearTimeout(timer);
                ws.off('message', onMessage);
                ws.off('error', onError);
                ws.off('close', onClose);
            };

            ws.on('message', onMessage);
            ws.on('error', onError);
            ws.on('close', onClose);
        });
    }

    private parseFrame(raw: WebSocket.RawData): Record<string, unknown> | null {
        const text = raw.toString('utf-8');
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            return null;
        }
        if (!parsed || typeof parsed !== 'object') {
            return null;
        }
        const frame = parsed as Record<string, unknown>;
        if (frame.event === 'ms.channel.unauthorized') {
            throw new SamstreamAuthError(`${this.host} refused the settings channel (pairing revoked)`);
        }
        return frame;
    }

    private decodeMessage(frame: Record<string, unknown>): Record<string, unknown> | null {
        if (frame.event !== SETTINGS_EVENT) {
            return null;
        }
        let data = frame.data;
        if (typeof data === 'string') {
            try {
                data = JSON.parse(data);
            } catch {
                return null;
            }
        }
        return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    }

    private waitReply(ws: WebSocket, seqId: string): Promise<Record<string, TvSetting>> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                cleanup();
                reject(new SamstreamTimeoutError(`No settings from ${this.host}`));
            }, REPLY_TIMEOUT_MS);

            const onMessage = (raw: WebSocket.RawData): void => {
                try {
                    const frame = this.parseFrame(raw);
                    if (!frame) {
                        return;
                    }
                    const msg = this.decodeMessage(frame);
                    if (!msg || msg.seqId !== seqId) {
                        return;
                    }
                    cleanup();
                    if (msg.statusCode !== STATUS_OK) {
                        reject(new SamstreamError(`${this.host} refused to list its settings (${String(msg.statusCode)})`));
                        return;
                    }
                    resolve(parseTiles(msg.response));
                } catch (err) {
                    cleanup();
                    reject(err);
                }
            };

            const onClose = (): void => {
                cleanup();
                reject(new SamstreamConnectionError(`The settings channel to ${this.host} closed`));
            };

            const onError = (err: Error): void => {
                cleanup();
                reject(new SamstreamConnectionError(`The settings channel to ${this.host} errored: ${err.message}`));
            };

            const cleanup = (): void => {
                clearTimeout(timer);
                ws.off('message', onMessage);
                ws.off('close', onClose);
                ws.off('error', onError);
            };

            ws.on('message', onMessage);
            ws.on('close', onClose);
            ws.on('error', onError);
        });
    }

    private collectUpdates(ws: WebSocket): Promise<Record<string, TvSetting>> {
        return new Promise((resolve) => {
            const updates: Record<string, TvSetting> = {};
            const totalTimer = setTimeout(finish, COLLECT_LIMIT_MS);
            let quietTimer = setTimeout(finish, QUIET_MS);

            function finish(): void {
                clearTimeout(totalTimer);
                clearTimeout(quietTimer);
                ws.off('message', onMessage);
                ws.off('close', finish);
                ws.off('error', finish);
                resolve(updates);
            }

            const onMessage = (raw: WebSocket.RawData): void => {
                let frame: Record<string, unknown> | null;
                try {
                    frame = this.parseFrame(raw);
                } catch {
                    finish();
                    return;
                }
                if (!frame) {
                    return;
                }
                const msg = this.decodeMessage(frame);
                if (!msg || msg.id !== CMD_UPDATE) {
                    return;
                }
                clearTimeout(quietTimer);
                quietTimer = setTimeout(finish, QUIET_MS);
                const resp = msg.response;
                if (resp && typeof resp === 'object') {
                    mergeSettings(updates, parseTiles((resp as Record<string, unknown>).updateElement));
                }
            };

            ws.on('message', onMessage);
            ws.on('close', finish);
            ws.on('error', finish);
        });
    }
}
