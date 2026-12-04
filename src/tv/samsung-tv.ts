import WebSocket from 'ws';
import {
    DEFAULT_CLIENT_NAME,
    REST_PORT,
    SamstreamAuthError,
    SamstreamConnectionError,
    SamstreamError,
    SamstreamTimeoutError,
    WS_PORT_SECURE,
} from './constants.js';
import { SettingsChannel, type TvSetting, type TvSource } from './settings.js';
import { RenderingControl } from './upnp.js';
import { DEFAULT_WOL_TARGET, normalizeMac, sendMagicPacket } from './wol.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const PAIRING_TIMEOUT_MS = 60_000;
const KEY_DELAY_MS = 300;
const REST_CONCURRENCY = 3;
const REST_RETRY_DELAY_MS = 300;
const SLOW_SWEEP_MS = 5_000;
const FULL_SWEEP_WAIT_MS = 30_000;
const FULL_OFF_HOLD_MS = 3_000;

const MODEL_YEAR_RE = /^(\d{2})_/;

export interface AppStatus {
    appId: string;
    name: string;
    running: boolean;
    visible: boolean;
    version: string | null;
}

export interface DeviceInfo {
    uuid: string;
    name: string;
    modelName: string | null;
    modelCode: string | null;
    year: number | null;
    os: string | null;
    firmware: string | null;
    mac: string | null;
    ip: string | null;
    networkType: string | null;
    powerOn: boolean | null;
    developerMode: boolean;
    developerIp: string | null;
    tokenAuth: boolean;
    resolution: string | null;
    frameTv: boolean;
}

function flag(val: unknown): boolean {
    const s = String(val).toLowerCase();
    return s === 'true' || s === '1';
}

function cleanText(val: unknown): string | null {
    if (val === null || val === undefined || val === '' || val === 'Unknown') {
        return null;
    }
    return String(val)
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Client for one Samsung Tizen TV (REST, WebSocket remote, UPnP, Settings, WoL). */
export class SamsungTV {
    readonly host: string;
    readonly rendering: RenderingControl;
    private _token?: string;
    private readonly name: string;
    private readonly timeoutMs: number;
    private readonly onToken?: (token: string) => void;

    private remoteWs: WebSocket | null = null;
    private remoteQueue: Promise<void> = Promise.resolve();
    private settingsQueue: Promise<unknown> = Promise.resolve();
    private activeRest = 0;
    private restWaiters: Array<() => void> = [];

    private runningApps = new Set<string>();
    private sweptAt: number | null = null;
    private sweepSlow = false;
    private sweeping = false;

    constructor(
        host: string,
        options: {
            token?: string;
            name?: string;
            timeoutMs?: number;
            onToken?: (token: string) => void;
        } = {},
    ) {
        this.host = host;
        this._token = options.token || undefined;
        this.name = options.name || DEFAULT_CLIENT_NAME;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        this.onToken = options.onToken;
        this.rendering = new RenderingControl(host);
    }

    get token(): string | undefined {
        return this._token;
    }

    private keepToken(token: unknown): void {
        if (typeof token !== 'string' || !token || token === this._token) {
            return;
        }
        this._token = token;
        if (this.onToken) {
            this.onToken(token);
        }
    }

    private async withRestSlot<T>(fn: () => Promise<T>): Promise<T> {
        while (this.activeRest >= REST_CONCURRENCY) {
            await new Promise<void>((resolve) => this.restWaiters.push(resolve));
        }
        this.activeRest++;
        try {
            return await fn();
        } finally {
            this.activeRest--;
            const next = this.restWaiters.shift();
            if (next) {
                next();
            }
        }
    }

    private async restRequest(method: string, path: string): Promise<unknown> {
        const url = `http://${this.host}:${REST_PORT}${path}`;
        let resp: Response;
        try {
            resp = await fetch(url, {
                method,
                signal: AbortSignal.timeout(this.timeoutMs),
            });
        } catch (err) {
            throw new SamstreamConnectionError(`Cannot reach ${this.host}:${REST_PORT} (${String(err)})`);
        }
        const text = await resp.text();
        if (!text) {
            throw new SamstreamError(`Empty REST response from ${this.host}${path}`);
        }
        try {
            return JSON.parse(text) as unknown;
        } catch {
            if (text.trim() === 'true') {
                return true;
            }
            if (text.trim() === 'false') {
                return false;
            }
            throw new SamstreamError(`Invalid JSON from ${this.host}${path}`);
        }
    }

    async deviceInfo(): Promise<DeviceInfo> {
        const data = (await this.restRequest('GET', '/api/v2/')) as Record<string, unknown>;
        const device = (data.device && typeof data.device === 'object' ? data.device : {}) as Record<string, unknown>;
        const rawUuid = String(device.udn ?? device.id ?? data.id ?? '');
        const modelCode = cleanText(device.model);
        const yearMatch = modelCode ? MODEL_YEAR_RE.exec(modelCode) : null;
        const macRaw = cleanText(device.wifiMac);
        let mac: string | null = null;
        if (macRaw) {
            try {
                mac = normalizeMac(macRaw);
            } catch {
                mac = null;
            }
        }
        const powerState = device.PowerState;
        return {
            uuid: rawUuid.replace(/^uuid:/, ''),
            name: cleanText(device.name ?? data.name) ?? 'Samsung TV',
            modelName: cleanText(device.modelName),
            modelCode,
            year: yearMatch ? 2000 + Number.parseInt(yearMatch[1], 10) : null,
            os: cleanText(device.OS),
            firmware: cleanText(device.firmwareVersion),
            mac,
            ip: cleanText(device.ip),
            networkType: cleanText(device.networkType),
            powerOn: powerState === undefined || powerState === null ? null : powerState === 'on',
            developerMode: flag(device.developerMode),
            developerIp: cleanText(device.developerIP),
            tokenAuth: flag(device.TokenAuthSupport),
            resolution: cleanText(device.resolution),
            frameTv: flag(device.FrameTVSupport),
        };
    }

    async isOn(): Promise<boolean> {
        try {
            const info = await this.deviceInfo();
            return info.powerOn !== false;
        } catch {
            return false;
        }
    }

    async appStatus(appId: string): Promise<AppStatus | null> {
        return this.withRestSlot(async () => {
            let data: unknown;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    data = await this.restRequest('GET', `/api/v2/applications/${encodeURIComponent(appId)}`);
                    break;
                } catch (err) {
                    if (err instanceof SamstreamConnectionError || attempt === 1) {
                        throw err;
                    }
                    await sleep(REST_RETRY_DELAY_MS);
                }
            }
            if (!data || typeof data !== 'object' || !('id' in data)) {
                this.runningApps.delete(appId);
                return null;
            }
            const obj = data as Record<string, unknown>;
            const status: AppStatus = {
                appId,
                name: cleanText(obj.name) ?? appId,
                running: obj.running === true,
                visible: obj.visible === true,
                version: cleanText(obj.version),
            };
            if (status.running) {
                this.runningApps.add(appId);
            } else {
                this.runningApps.delete(appId);
            }
            return status;
        });
    }

    async installedApps(appIds: Iterable<string>): Promise<AppStatus[]> {
        const unique = Array.from(new Set(appIds));
        const settled = await Promise.allSettled(unique.map((id) => this.appStatus(id)));
        const successes = settled.filter((r): r is PromiseFulfilledResult<AppStatus | null> => r.status === 'fulfilled');
        if (unique.length > 0 && successes.length === 0) {
            throw new SamstreamConnectionError(`Cannot read apps from ${this.host}`);
        }
        return successes.map((r) => r.value).filter((v): v is AppStatus => v !== null);
    }

    async foregroundApp(
        appIds: Iterable<string>,
        options: { first?: Iterable<string>; budgetMs?: number } = {},
    ): Promise<AppStatus | null> {
        const wanted = Array.from(new Set(appIds));
        const wantedSet = new Set(wanted);
        const priority = Array.from(new Set(options.first ?? [])).filter((id) => wantedSet.has(id));
        const asked = new Set(priority);
        const running = wanted.filter((id) => this.runningApps.has(id) && !asked.has(id));
        running.forEach((id) => asked.add(id));
        const rest = wanted.filter((id) => !asked.has(id));

        const now = Date.now();
        const shouldSweep =
            rest.length > 0 &&
            !this.sweeping &&
            (!this.sweepSlow || this.sweptAt === null || now - this.sweptAt >= FULL_SWEEP_WAIT_MS);

        const deadline = options.budgetMs !== undefined ? now + options.budgetMs : Number.POSITIVE_INFINITY;
        let answered = 0;
        let failed = 0;
        let lastErr: unknown;

        const probe = async (ids: string[]): Promise<AppStatus | null> => {
            for (let i = 0; i < ids.length; i += REST_CONCURRENCY) {
                if (Date.now() >= deadline) {
                    return null;
                }
                const batch = ids.slice(i, i + REST_CONCURRENCY);
                const settled = await Promise.allSettled(batch.map((id) => this.appStatus(id)));
                for (const res of settled) {
                    if (res.status === 'rejected') {
                        failed++;
                        lastErr = res.reason;
                    } else {
                        answered++;
                        if (res.value && res.value.visible) {
                            return res.value;
                        }
                    }
                }
            }
            return null;
        };

        for (const group of [priority, running]) {
            const found = await probe(group);
            if (found) {
                return found;
            }
        }
        if (shouldSweep && Date.now() < deadline) {
            this.sweeping = true;
            const started = Date.now();
            try {
                const found = await probe(rest);
                if (found) {
                    return found;
                }
            } finally {
                this.sweeping = false;
                const finished = Date.now();
                this.sweptAt = finished;
                this.sweepSlow = finished - started > SLOW_SWEEP_MS;
            }
        }
        if (failed > 0 && answered === 0) {
            throw lastErr instanceof Error ? lastErr : new SamstreamConnectionError(`Cannot read apps from ${this.host}`);
        }
        return null;
    }

    async launchApp(appId: string, metaTag?: string): Promise<void> {
        if (metaTag !== undefined) {
            await this.sendRawCommands([
                {
                    method: 'ms.channel.emit',
                    params: {
                        event: 'ed.apps.launch',
                        to: 'host',
                        data: {
                            action_type: 'DEEP_LINK',
                            appId,
                            metaTag,
                        },
                    },
                },
            ]);
            return;
        }
        let started: unknown = null;
        try {
            started = await this.restRequest('POST', `/api/v2/applications/${encodeURIComponent(appId)}`);
        } catch (err) {
            if (err instanceof SamstreamConnectionError) {
                throw err;
            }
        }
        if (started !== true) {
            await this.sendRawCommands([
                {
                    method: 'ms.channel.emit',
                    params: {
                        event: 'ed.apps.launch',
                        to: 'host',
                        data: {
                            action_type: 'NATIVE_LAUNCH',
                            appId,
                        },
                    },
                },
            ]);
        }
    }

    async closeApp(appId: string): Promise<void> {
        await this.restRequest('DELETE', `/api/v2/applications/${encodeURIComponent(appId)}`);
    }

    private remoteUrl(): string {
        const b64Name = encodeURIComponent(Buffer.from(this.name, 'utf-8').toString('base64'));
        let url = `wss://${this.host}:${WS_PORT_SECURE}/api/v2/channels/samsung.remote.control?name=${b64Name}`;
        if (this._token) {
            url += `&token=${this._token}`;
        }
        return url;
    }

    private openRemote(timeoutMs: number): Promise<WebSocket> {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(this.remoteUrl(), { rejectUnauthorized: false });
            const timer = setTimeout(() => {
                cleanup();
                ws.close();
                reject(new SamstreamTimeoutError(`No answer from ${this.host} within ${Math.round(timeoutMs / 1000)}s`));
            }, timeoutMs);

            const onMessage = (raw: WebSocket.RawData): void => {
                let frame: Record<string, unknown>;
                try {
                    frame = JSON.parse(raw.toString('utf-8')) as Record<string, unknown>;
                } catch {
                    return;
                }
                if (frame.event === 'ms.channel.unauthorized') {
                    cleanup();
                    ws.close();
                    reject(new SamstreamAuthError('The TV denied access'));
                    return;
                }
                if (frame.event === 'ms.channel.connect') {
                    cleanup();
                    const data = frame.data as Record<string, unknown> | undefined;
                    this.keepToken(data?.token);
                    resolve(ws);
                }
            };

            const onError = (err: Error): void => {
                cleanup();
                reject(new SamstreamConnectionError(`Cannot open remote channel on ${this.host}:${WS_PORT_SECURE}: ${err.message}`));
            };

            const onClose = (): void => {
                cleanup();
                reject(new SamstreamConnectionError(`Remote channel on ${this.host} closed during connect`));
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

    async pair(acceptWithinMs: number = PAIRING_TIMEOUT_MS): Promise<string | undefined> {
        const ws = await this.openRemote(acceptWithinMs);
        ws.close();
        return this._token;
    }

    async sendKeys(keys: string[], options: { repeats?: number; delayMs?: number; holdMs?: number } = {}): Promise<void> {
        const repeats = options.repeats ?? 1;
        const delayMs = options.delayMs ?? KEY_DELAY_MS;
        const holdMs = options.holdMs ?? 0;
        const commands: Array<Record<string, unknown> | { sleepMs: number }> = [];
        for (let r = 0; r < repeats; r++) {
            for (const key of keys) {
                if (holdMs > 0) {
                    commands.push({
                        method: 'ms.remote.control',
                        params: { Cmd: 'Press', DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' },
                    });
                    commands.push({ sleepMs: holdMs });
                    commands.push({
                        method: 'ms.remote.control',
                        params: { Cmd: 'Release', DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' },
                    });
                } else {
                    commands.push({
                        method: 'ms.remote.control',
                        params: { Cmd: 'Click', DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' },
                    });
                }
            }
        }
        await this.sendRawCommands(commands, delayMs);
    }

    async sendText(text: string, done = true): Promise<void> {
        const encoded = Buffer.from(text, 'utf-8').toString('base64');
        const commands: Array<Record<string, unknown>> = [
            {
                method: 'ms.remote.control',
                params: { Cmd: encoded, DataOfCmd: 'base64', TypeOfRemote: 'SendInputString' },
            },
        ];
        if (done) {
            commands.push({
                method: 'ms.remote.control',
                params: { TypeOfRemote: 'SendInputEnd' },
            });
        }
        await this.sendRawCommands(commands, 0);
    }

    async movePointer(dx: number, dy: number): Promise<void> {
        await this.sendRawCommands(
            [
                {
                    method: 'ms.remote.control',
                    params: {
                        Cmd: 'Move',
                        Position: { x: Math.round(dx), y: Math.round(dy), Time: '0' },
                        TypeOfRemote: 'ProcessMouseDevice',
                    },
                },
            ],
            0,
        );
    }

    async scroll(direction: 'up' | 'down', steps = 1): Promise<void> {
        const wheel = direction === 'up' ? 'MOUSE_WHEEL_FORWARD' : 'MOUSE_WHEEL_BACKWARD';
        const commands = Array.from({ length: Math.max(1, steps) }, () => ({
            method: 'ms.remote.control',
            params: { Cmd: 'Click', DataOfCmd: wheel, Option: false, TypeOfRemote: 'ProcessMouseDevice' },
        }));
        await this.sendRawCommands(commands, 50);
    }

    async click(button: 'left' | 'right' = 'left'): Promise<void> {
        const cmd = button === 'left' ? 'LeftClick' : 'RightClick';
        await this.sendRawCommands(
            [
                {
                    method: 'ms.remote.control',
                    params: { Cmd: cmd, TypeOfRemote: 'ProcessMouseDevice' },
                },
            ],
            0,
        );
    }

    private async sendRawCommands(
        commands: Array<Record<string, unknown> | { sleepMs: number }>,
        delayMs = KEY_DELAY_MS,
    ): Promise<void> {
        const run = this.remoteQueue.then(async () => {
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    if (!this.remoteWs || this.remoteWs.readyState !== WebSocket.OPEN) {
                        this.dropRemote();
                        this.remoteWs = await this.openRemote(this.timeoutMs);
                        this.remoteWs.on('error', () => {
                            this.dropRemote();
                        });
                        this.remoteWs.on('close', () => {
                            this.remoteWs = null;
                        });
                    }
                    const ws = this.remoteWs;
                    for (let i = 0; i < commands.length; i++) {
                        const item = commands[i];
                        if ('sleepMs' in item && typeof item.sleepMs === 'number') {
                            await sleep(item.sleepMs);
                            continue;
                        }
                        await new Promise<void>((resolve, reject) => {
                            ws.send(JSON.stringify(item), (err) => {
                                if (err) {
                                    reject(err);
                                } else {
                                    resolve();
                                }
                            });
                        });
                        if (delayMs > 0 && i < commands.length - 1) {
                            await sleep(delayMs);
                        }
                    }
                    return;
                } catch (err) {
                    this.dropRemote();
                    if (err instanceof SamstreamAuthError) {
                        throw err;
                    }
                    if (attempt === 1) {
                        throw err instanceof SamstreamError
                            ? err
                            : new SamstreamConnectionError(`Cannot send commands to ${this.host}: ${String(err)}`);
                    }
                }
            }
        });
        this.remoteQueue = run.catch(() => undefined);
        return run;
    }

    private dropRemote(): void {
        if (this.remoteWs) {
            try {
                this.remoteWs.close();
            } catch {
                // ignore
            }
            this.remoteWs = null;
        }
    }

    async powerOff(full = false): Promise<void> {
        if (full) {
            await this.sendKeys(['KEY_POWER'], { holdMs: FULL_OFF_HOLD_MS });
        } else {
            await this.sendKeys(['KEY_POWER']);
        }
    }

    async powerOn(mac?: string, wolTarget: string = DEFAULT_WOL_TARGET): Promise<void> {
        let info: DeviceInfo | null = null;
        try {
            info = await this.deviceInfo();
        } catch {
            info = null;
        }
        if (info !== null) {
            if (info.powerOn !== false) {
                return;
            }
            await this.sendKeys(['KEY_POWER']);
            if (mac) {
                await sendMagicPacket(mac, wolTarget);
            }
            return;
        }
        if (!mac) {
            throw new SamstreamError('The TV is off and its MAC address is unknown, cannot wake it');
        }
        await sendMagicPacket(mac, wolTarget);
    }

    async wakeOnLan(mac: string, wolTarget: string = DEFAULT_WOL_TARGET): Promise<void> {
        await sendMagicPacket(mac, wolTarget);
    }

    private settingsChannel(): SettingsChannel {
        return new SettingsChannel(this.host, {
            token: this._token,
            name: this.name,
            onToken: (tok) => this.keepToken(tok),
        });
    }

    private runSettings<T>(fn: () => Promise<T>): Promise<T> {
        const next = this.settingsQueue.then(fn, fn);
        this.settingsQueue = next.catch(() => undefined);
        return next;
    }

    readSettings(): Promise<Record<string, TvSetting>> {
        return this.runSettings(() => this.settingsChannel().read());
    }

    readSources(): Promise<TvSource[]> {
        return this.runSettings(() => this.settingsChannel().readSources());
    }

    launchSource(sourceId: string): Promise<void> {
        return this.runSettings(() => this.settingsChannel().launchSource(sourceId));
    }

    close(): void {
        this.dropRemote();
    }
}
