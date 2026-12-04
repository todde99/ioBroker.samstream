"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SettingsChannel = void 0;
const node_crypto_1 = __importDefault(require("node:crypto"));
const ws_1 = __importDefault(require("ws"));
const constants_js_1 = require("./constants.js");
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
function extractToken(element) {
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
function parseTile(tile) {
    if (!tile || typeof tile !== 'object') {
        return null;
    }
    const obj = tile;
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
    const opts = elements;
    const current = opts[index];
    const subTitle = current.subTitle;
    return {
        key,
        value: extractToken(current),
        label: typeof subTitle === 'string' && subTitle ? subTitle : null,
        choices: opts.map(extractToken).filter((t) => t !== null),
        dimmed: current.dim === 'true',
        placeholder: opts.length === 1 && current.dim === 'true',
    };
}
function parseTiles(tiles) {
    const out = {};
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
function mergeSettings(into, incoming) {
    for (const [key, setting] of Object.entries(incoming)) {
        const old = into[key];
        if (setting.placeholder && old && !old.placeholder) {
            continue;
        }
        into[key] = setting;
    }
}
function parseSources(response) {
    if (!Array.isArray(response)) {
        return [];
    }
    const out = [];
    for (const item of response) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        const obj = item;
        const sourceId = obj.sourceId;
        const title = obj.title;
        if (typeof sourceId === 'string' &&
            sourceId.startsWith(SOURCE_PREFIX) &&
            typeof title === 'string' &&
            title) {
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
class SettingsChannel {
    host;
    token;
    name;
    onToken;
    constructor(host, options) {
        this.host = host;
        this.token = options.token;
        this.name = options.name;
        this.onToken = options.onToken;
    }
    get url() {
        const b64Name = encodeURIComponent(Buffer.from(this.name, 'utf-8').toString('base64'));
        let url = `wss://${this.host}:${constants_js_1.WS_PORT_SECURE}/api/v2/channels/${SETTINGS_ENDPOINT}?name=${b64Name}`;
        if (this.token) {
            url += `&token=${this.token}`;
        }
        return url;
    }
    async read() {
        const ws = await this.openChannel();
        try {
            const seqId = `samstream.${node_crypto_1.default.randomUUID().replace(/-/g, '').slice(0, 12)}`;
            this.emitCommand(ws, CMD_READ, seqId, {});
            const settings = await this.waitReply(ws, seqId);
            const updates = await this.collectUpdates(ws);
            mergeSettings(settings, updates);
            return settings;
        }
        finally {
            ws.close();
        }
    }
    async command(commandId, params = {}) {
        const ws = await this.openChannel();
        try {
            const seqId = `samstream.${node_crypto_1.default.randomUUID().replace(/-/g, '').slice(0, 12)}`;
            this.emitCommand(ws, commandId, seqId, params);
            return await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    cleanup();
                    reject(new constants_js_1.SamstreamTimeoutError(`No answer to ${commandId} from ${this.host}`));
                }, REPLY_TIMEOUT_MS);
                const onMessage = (raw) => {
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
                            reject(new constants_js_1.SamstreamError(`${this.host} refused ${commandId} (${String(msg.statusCode)})`));
                            return;
                        }
                        resolve(msg.response);
                    }
                    catch (err) {
                        cleanup();
                        reject(err);
                    }
                };
                const onClose = () => {
                    cleanup();
                    reject(new constants_js_1.SamstreamConnectionError(`The settings channel to ${this.host} closed`));
                };
                const onError = (err) => {
                    cleanup();
                    reject(new constants_js_1.SamstreamConnectionError(`The settings channel to ${this.host} errored: ${err.message}`));
                };
                const cleanup = () => {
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
        finally {
            ws.close();
        }
    }
    async readSources() {
        return parseSources(await this.command(CMD_SOURCES));
    }
    async launchSource(sourceId) {
        await this.command(CMD_LAUNCH_SOURCE, { requestId: sourceId });
    }
    emitCommand(ws, id, seqId, params) {
        ws.send(JSON.stringify({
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
        }));
    }
    openChannel() {
        return new Promise((resolve, reject) => {
            const ws = new ws_1.default(this.url, { rejectUnauthorized: false });
            let connected = false;
            const timer = setTimeout(() => {
                cleanup();
                ws.close();
                reject(new constants_js_1.SamstreamTimeoutError(`The settings channel on ${this.host} never became ready`));
            }, READY_TIMEOUT_MS);
            const onMessage = (raw) => {
                try {
                    const frame = this.parseFrame(raw);
                    if (!frame) {
                        return;
                    }
                    if (frame.event === 'ms.channel.connect') {
                        connected = true;
                        const data = frame.data;
                        if (data && typeof data === 'object') {
                            const tok = data.token;
                            if (typeof tok === 'string' && tok && this.onToken) {
                                this.onToken(tok);
                            }
                        }
                    }
                    else if (frame.event === 'ms.channel.ready' && connected) {
                        cleanup();
                        resolve(ws);
                    }
                }
                catch (err) {
                    cleanup();
                    ws.close();
                    reject(err);
                }
            };
            const onError = (err) => {
                cleanup();
                reject(new constants_js_1.SamstreamConnectionError(`Cannot open the settings channel on ${this.host}:${constants_js_1.WS_PORT_SECURE}: ${err.message}`));
            };
            const onClose = () => {
                cleanup();
                reject(new constants_js_1.SamstreamConnectionError(`The settings channel to ${this.host} closed`));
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
    parseFrame(raw) {
        const text = raw.toString('utf-8');
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            return null;
        }
        if (!parsed || typeof parsed !== 'object') {
            return null;
        }
        const frame = parsed;
        if (frame.event === 'ms.channel.unauthorized') {
            throw new constants_js_1.SamstreamAuthError(`${this.host} refused the settings channel (pairing revoked)`);
        }
        return frame;
    }
    decodeMessage(frame) {
        if (frame.event !== SETTINGS_EVENT) {
            return null;
        }
        let data = frame.data;
        if (typeof data === 'string') {
            try {
                data = JSON.parse(data);
            }
            catch {
                return null;
            }
        }
        return data && typeof data === 'object' ? data : null;
    }
    waitReply(ws, seqId) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                cleanup();
                reject(new constants_js_1.SamstreamTimeoutError(`No settings from ${this.host}`));
            }, REPLY_TIMEOUT_MS);
            const onMessage = (raw) => {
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
                        reject(new constants_js_1.SamstreamError(`${this.host} refused to list its settings (${String(msg.statusCode)})`));
                        return;
                    }
                    resolve(parseTiles(msg.response));
                }
                catch (err) {
                    cleanup();
                    reject(err);
                }
            };
            const onClose = () => {
                cleanup();
                reject(new constants_js_1.SamstreamConnectionError(`The settings channel to ${this.host} closed`));
            };
            const onError = (err) => {
                cleanup();
                reject(new constants_js_1.SamstreamConnectionError(`The settings channel to ${this.host} errored: ${err.message}`));
            };
            const cleanup = () => {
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
    collectUpdates(ws) {
        return new Promise((resolve) => {
            const updates = {};
            const totalTimer = setTimeout(finish, COLLECT_LIMIT_MS);
            let quietTimer = setTimeout(finish, QUIET_MS);
            function finish() {
                clearTimeout(totalTimer);
                clearTimeout(quietTimer);
                ws.off('message', onMessage);
                ws.off('close', finish);
                ws.off('error', finish);
                resolve(updates);
            }
            const onMessage = (raw) => {
                let frame;
                try {
                    frame = this.parseFrame(raw);
                }
                catch {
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
                    mergeSettings(updates, parseTiles(resp.updateElement));
                }
            };
            ws.on('message', onMessage);
            ws.on('close', finish);
            ws.on('error', finish);
        });
    }
}
exports.SettingsChannel = SettingsChannel;
