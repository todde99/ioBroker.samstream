"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SamsungTV = void 0;
const ws_1 = __importDefault(require("ws"));
const constants_js_1 = require("./constants.js");
const settings_js_1 = require("./settings.js");
const upnp_js_1 = require("./upnp.js");
const wol_js_1 = require("./wol.js");
const DEFAULT_TIMEOUT_MS = 10_000;
const PAIRING_TIMEOUT_MS = 60_000;
const KEY_DELAY_MS = 300;
const REST_CONCURRENCY = 3;
const REST_RETRY_DELAY_MS = 300;
const SLOW_SWEEP_MS = 5_000;
const FULL_SWEEP_WAIT_MS = 30_000;
const FULL_OFF_HOLD_MS = 3_000;
const MODEL_YEAR_RE = /^(\d{2})_/;
function flag(val) {
    const s = String(val).toLowerCase();
    return s === 'true' || s === '1';
}
function cleanText(val) {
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
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
/** Client for one Samsung Tizen TV (REST, WebSocket remote, UPnP, Settings, WoL). */
class SamsungTV {
    host;
    rendering;
    _token;
    name;
    timeoutMs;
    onToken;
    remoteWs = null;
    remoteQueue = Promise.resolve();
    settingsQueue = Promise.resolve();
    activeRest = 0;
    restWaiters = [];
    runningApps = new Set();
    sweptAt = null;
    sweepSlow = false;
    sweeping = false;
    constructor(host, options = {}) {
        this.host = host;
        this._token = options.token || undefined;
        this.name = options.name || constants_js_1.DEFAULT_CLIENT_NAME;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        this.onToken = options.onToken;
        this.rendering = new upnp_js_1.RenderingControl(host);
    }
    get token() {
        return this._token;
    }
    keepToken(token) {
        if (typeof token !== 'string' || !token || token === this._token) {
            return;
        }
        this._token = token;
        if (this.onToken) {
            this.onToken(token);
        }
    }
    async withRestSlot(fn) {
        while (this.activeRest >= REST_CONCURRENCY) {
            await new Promise((resolve) => this.restWaiters.push(resolve));
        }
        this.activeRest++;
        try {
            return await fn();
        }
        finally {
            this.activeRest--;
            const next = this.restWaiters.shift();
            if (next) {
                next();
            }
        }
    }
    async restRequest(method, path) {
        const url = `http://${this.host}:${constants_js_1.REST_PORT}${path}`;
        let resp;
        try {
            resp = await fetch(url, {
                method,
                signal: AbortSignal.timeout(this.timeoutMs),
            });
        }
        catch (err) {
            throw new constants_js_1.SamstreamConnectionError(`Cannot reach ${this.host}:${constants_js_1.REST_PORT} (${String(err)})`);
        }
        const text = await resp.text();
        if (!text) {
            throw new constants_js_1.SamstreamError(`Empty REST response from ${this.host}${path}`);
        }
        try {
            return JSON.parse(text);
        }
        catch {
            if (text.trim() === 'true') {
                return true;
            }
            if (text.trim() === 'false') {
                return false;
            }
            throw new constants_js_1.SamstreamError(`Invalid JSON from ${this.host}${path}`);
        }
    }
    async deviceInfo() {
        const data = (await this.restRequest('GET', '/api/v2/'));
        const device = (data.device && typeof data.device === 'object' ? data.device : {});
        const rawUuid = String(device.udn ?? device.id ?? data.id ?? '');
        const modelCode = cleanText(device.model);
        const yearMatch = modelCode ? MODEL_YEAR_RE.exec(modelCode) : null;
        const macRaw = cleanText(device.wifiMac);
        let mac = null;
        if (macRaw) {
            try {
                mac = (0, wol_js_1.normalizeMac)(macRaw);
            }
            catch {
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
    async isOn() {
        try {
            const info = await this.deviceInfo();
            return info.powerOn !== false;
        }
        catch {
            return false;
        }
    }
    async appStatus(appId) {
        return this.withRestSlot(async () => {
            let data;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    data = await this.restRequest('GET', `/api/v2/applications/${encodeURIComponent(appId)}`);
                    break;
                }
                catch (err) {
                    if (err instanceof constants_js_1.SamstreamConnectionError || attempt === 1) {
                        throw err;
                    }
                    await sleep(REST_RETRY_DELAY_MS);
                }
            }
            if (!data || typeof data !== 'object' || !('id' in data)) {
                this.runningApps.delete(appId);
                return null;
            }
            const obj = data;
            const status = {
                appId,
                name: cleanText(obj.name) ?? appId,
                running: obj.running === true,
                visible: obj.visible === true,
                version: cleanText(obj.version),
            };
            if (status.running) {
                this.runningApps.add(appId);
            }
            else {
                this.runningApps.delete(appId);
            }
            return status;
        });
    }
    async installedApps(appIds) {
        const unique = Array.from(new Set(appIds));
        const settled = await Promise.allSettled(unique.map((id) => this.appStatus(id)));
        const successes = settled.filter((r) => r.status === 'fulfilled');
        if (unique.length > 0 && successes.length === 0) {
            throw new constants_js_1.SamstreamConnectionError(`Cannot read apps from ${this.host}`);
        }
        return successes.map((r) => r.value).filter((v) => v !== null);
    }
    async foregroundApp(appIds, options = {}) {
        const wanted = Array.from(new Set(appIds));
        const wantedSet = new Set(wanted);
        const priority = Array.from(new Set(options.first ?? [])).filter((id) => wantedSet.has(id));
        const asked = new Set(priority);
        const running = wanted.filter((id) => this.runningApps.has(id) && !asked.has(id));
        running.forEach((id) => asked.add(id));
        const rest = wanted.filter((id) => !asked.has(id));
        const now = Date.now();
        const shouldSweep = rest.length > 0 &&
            !this.sweeping &&
            (!this.sweepSlow || this.sweptAt === null || now - this.sweptAt >= FULL_SWEEP_WAIT_MS);
        const deadline = options.budgetMs !== undefined ? now + options.budgetMs : Number.POSITIVE_INFINITY;
        let answered = 0;
        let failed = 0;
        let lastErr;
        const probe = async (ids) => {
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
                    }
                    else {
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
            }
            finally {
                this.sweeping = false;
                const finished = Date.now();
                this.sweptAt = finished;
                this.sweepSlow = finished - started > SLOW_SWEEP_MS;
            }
        }
        if (failed > 0 && answered === 0) {
            throw lastErr instanceof Error ? lastErr : new constants_js_1.SamstreamConnectionError(`Cannot read apps from ${this.host}`);
        }
        return null;
    }
    async launchApp(appId, metaTag) {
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
        let started = null;
        try {
            started = await this.restRequest('POST', `/api/v2/applications/${encodeURIComponent(appId)}`);
        }
        catch (err) {
            if (err instanceof constants_js_1.SamstreamConnectionError) {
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
    async closeApp(appId) {
        await this.restRequest('DELETE', `/api/v2/applications/${encodeURIComponent(appId)}`);
    }
    remoteUrl() {
        const b64Name = encodeURIComponent(Buffer.from(this.name, 'utf-8').toString('base64'));
        let url = `wss://${this.host}:${constants_js_1.WS_PORT_SECURE}/api/v2/channels/samsung.remote.control?name=${b64Name}`;
        if (this._token) {
            url += `&token=${this._token}`;
        }
        return url;
    }
    openRemote(timeoutMs) {
        return new Promise((resolve, reject) => {
            const ws = new ws_1.default(this.remoteUrl(), { rejectUnauthorized: false });
            const timer = setTimeout(() => {
                cleanup();
                ws.close();
                reject(new constants_js_1.SamstreamTimeoutError(`No answer from ${this.host} within ${Math.round(timeoutMs / 1000)}s`));
            }, timeoutMs);
            const onMessage = (raw) => {
                let frame;
                try {
                    frame = JSON.parse(raw.toString('utf-8'));
                }
                catch {
                    return;
                }
                if (frame.event === 'ms.channel.unauthorized') {
                    cleanup();
                    ws.close();
                    reject(new constants_js_1.SamstreamAuthError('The TV denied access'));
                    return;
                }
                if (frame.event === 'ms.channel.connect') {
                    cleanup();
                    const data = frame.data;
                    this.keepToken(data?.token);
                    resolve(ws);
                }
            };
            const onError = (err) => {
                cleanup();
                reject(new constants_js_1.SamstreamConnectionError(`Cannot open remote channel on ${this.host}:${constants_js_1.WS_PORT_SECURE}: ${err.message}`));
            };
            const onClose = () => {
                cleanup();
                reject(new constants_js_1.SamstreamConnectionError(`Remote channel on ${this.host} closed during connect`));
            };
            const cleanup = () => {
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
    async pair(acceptWithinMs = PAIRING_TIMEOUT_MS) {
        const ws = await this.openRemote(acceptWithinMs);
        ws.close();
        return this._token;
    }
    async sendKeys(keys, options = {}) {
        const repeats = options.repeats ?? 1;
        const delayMs = options.delayMs ?? KEY_DELAY_MS;
        const holdMs = options.holdMs ?? 0;
        const commands = [];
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
                }
                else {
                    commands.push({
                        method: 'ms.remote.control',
                        params: { Cmd: 'Click', DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' },
                    });
                }
            }
        }
        await this.sendRawCommands(commands, delayMs);
    }
    async sendText(text, done = true) {
        const encoded = Buffer.from(text, 'utf-8').toString('base64');
        const commands = [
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
    async movePointer(dx, dy) {
        await this.sendRawCommands([
            {
                method: 'ms.remote.control',
                params: {
                    Cmd: 'Move',
                    Position: { x: Math.round(dx), y: Math.round(dy), Time: '0' },
                    TypeOfRemote: 'ProcessMouseDevice',
                },
            },
        ], 0);
    }
    async scroll(direction, steps = 1) {
        const wheel = direction === 'up' ? 'MOUSE_WHEEL_FORWARD' : 'MOUSE_WHEEL_BACKWARD';
        const commands = Array.from({ length: Math.max(1, steps) }, () => ({
            method: 'ms.remote.control',
            params: { Cmd: 'Click', DataOfCmd: wheel, Option: false, TypeOfRemote: 'ProcessMouseDevice' },
        }));
        await this.sendRawCommands(commands, 50);
    }
    async click(button = 'left') {
        const cmd = button === 'left' ? 'LeftClick' : 'RightClick';
        await this.sendRawCommands([
            {
                method: 'ms.remote.control',
                params: { Cmd: cmd, TypeOfRemote: 'ProcessMouseDevice' },
            },
        ], 0);
    }
    async sendRawCommands(commands, delayMs = KEY_DELAY_MS) {
        const run = this.remoteQueue.then(async () => {
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    if (!this.remoteWs || this.remoteWs.readyState !== ws_1.default.OPEN) {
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
                        await new Promise((resolve, reject) => {
                            ws.send(JSON.stringify(item), (err) => {
                                if (err) {
                                    reject(err);
                                }
                                else {
                                    resolve();
                                }
                            });
                        });
                        if (delayMs > 0 && i < commands.length - 1) {
                            await sleep(delayMs);
                        }
                    }
                    return;
                }
                catch (err) {
                    this.dropRemote();
                    if (err instanceof constants_js_1.SamstreamAuthError) {
                        throw err;
                    }
                    if (attempt === 1) {
                        throw err instanceof constants_js_1.SamstreamError
                            ? err
                            : new constants_js_1.SamstreamConnectionError(`Cannot send commands to ${this.host}: ${String(err)}`);
                    }
                }
            }
        });
        this.remoteQueue = run.catch(() => undefined);
        return run;
    }
    dropRemote() {
        if (this.remoteWs) {
            try {
                this.remoteWs.close();
            }
            catch {
                // ignore
            }
            this.remoteWs = null;
        }
    }
    async powerOff(full = false) {
        if (full) {
            await this.sendKeys(['KEY_POWER'], { holdMs: FULL_OFF_HOLD_MS });
        }
        else {
            await this.sendKeys(['KEY_POWER']);
        }
    }
    async powerOn(mac, wolTarget = wol_js_1.DEFAULT_WOL_TARGET) {
        let info = null;
        try {
            info = await this.deviceInfo();
        }
        catch {
            info = null;
        }
        if (info !== null) {
            if (info.powerOn !== false) {
                return;
            }
            await this.sendKeys(['KEY_POWER']);
            if (mac) {
                await (0, wol_js_1.sendMagicPacket)(mac, wolTarget);
            }
            return;
        }
        if (!mac) {
            throw new constants_js_1.SamstreamError('The TV is off and its MAC address is unknown, cannot wake it');
        }
        await (0, wol_js_1.sendMagicPacket)(mac, wolTarget);
    }
    async wakeOnLan(mac, wolTarget = wol_js_1.DEFAULT_WOL_TARGET) {
        await (0, wol_js_1.sendMagicPacket)(mac, wolTarget);
    }
    settingsChannel() {
        return new settings_js_1.SettingsChannel(this.host, {
            token: this._token,
            name: this.name,
            onToken: (tok) => this.keepToken(tok),
        });
    }
    runSettings(fn) {
        const next = this.settingsQueue.then(fn, fn);
        this.settingsQueue = next.catch(() => undefined);
        return next;
    }
    readSettings() {
        return this.runSettings(() => this.settingsChannel().read());
    }
    readSources() {
        return this.runSettings(() => this.settingsChannel().readSources());
    }
    launchSource(sourceId) {
        return this.runSettings(() => this.settingsChannel().launchSource(sourceId));
    }
    close() {
        this.dropRemote();
    }
}
exports.SamsungTV = SamsungTV;
