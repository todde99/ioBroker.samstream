"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OcfCloud = exports.CloudDevice = void 0;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_tls_1 = __importDefault(require("node:tls"));
const constants_js_1 = require("../tv/constants.js");
const cbor = __importStar(require("./cbor.js"));
const coap_tcp_js_1 = require("./coap-tcp.js");
const state_js_1 = require("./state.js");
const SIGN_UP = '/oic/account';
const SIGN_IN = '/oic/account/session';
const TOKEN_REFRESH = '/oic/account/tokenrefresh';
const PUBLISH = '/oic/rd';
const KEEP_ALIVE = '/oic/ping';
const AUTH_DEADLINE_MS = 15_000;
const IDLE_PING_MS = 20_000;
const READ_INTERVAL_MS = 5_000;
const REFRESH_INTERVAL_MS = 20_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_CONNECTIONS = 8;
const MAX_PENDING = 64;
const CSM_SIZE = 1 << 16;
const TOKEN_EXPIRY = 365 * 24 * 3600;
function decodePayload(payload) {
    if (payload.length === 0) {
        return null;
    }
    try {
        return cbor.loads(payload);
    }
    catch {
        return null;
    }
}
function fieldStr(body, key) {
    if (!body || typeof body !== 'object') {
        return '';
    }
    const v = body[key];
    return typeof v === 'string' ? v : '';
}
class CloudDevice {
    deviceId;
    token;
    notify;
    state = (0, state_js_1.createInitialOcfState)();
    host = null;
    lastSeen = null;
    session = null;
    connectedWaiters = [];
    lastRead = 0;
    constructor(token, notify, deviceId = null) {
        this.token = token;
        this.notify = notify;
        this.deviceId = deviceId;
    }
    get connected() {
        return this.session !== null;
    }
    drop() {
        this.session?.close();
    }
    tokenMatches(candidate) {
        const a = Buffer.from(candidate, 'utf-8');
        const b = Buffer.from(this.token, 'utf-8');
        if (a.length !== b.length) {
            return false;
        }
        return node_crypto_1.default.timingSafeEqual(a, b);
    }
    attach(session) {
        if (this.session && this.session !== session) {
            this.session.close();
        }
        this.session = session;
        this.host = session.peer;
        this.lastSeen = Date.now();
        while (this.connectedWaiters.length > 0) {
            this.connectedWaiters.shift()();
        }
        this.notify(this);
    }
    detach(session) {
        if (this.session === session) {
            this.session = null;
            this.notify(this);
        }
    }
    updateResource(href, body) {
        this.lastSeen = Date.now();
        const { next, changed } = (0, state_js_1.applyOcfResource)(this.state, href, body);
        if (changed) {
            this.state = next;
            this.notify(this);
        }
    }
    async waitToRead() {
        const wait = this.lastRead + READ_INTERVAL_MS - Date.now();
        if (wait > 0) {
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
        this.lastRead = Date.now();
    }
    waitConnected(timeoutMs) {
        if (this.session) {
            return Promise.resolve(this.session);
        }
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const idx = this.connectedWaiters.indexOf(onConn);
                if (idx >= 0) {
                    this.connectedWaiters.splice(idx, 1);
                }
                reject(new constants_js_1.OcfNotConnectedError(`${this.deviceId ?? 'TV'} not connected`));
            }, timeoutMs);
            const onConn = () => {
                clearTimeout(timer);
                if (this.session) {
                    resolve(this.session);
                }
                else {
                    reject(new constants_js_1.OcfNotConnectedError(`${this.deviceId ?? 'TV'} not connected`));
                }
            };
            this.connectedWaiters.push(onConn);
        });
    }
    async request(code, href, body = null, timeoutMs = REQUEST_TIMEOUT_MS) {
        const session = await this.waitConnected(timeoutMs);
        const reply = await session.request(code, href, body, timeoutMs);
        return [reply.code, decodePayload(reply.payload)];
    }
    async get(href) {
        const [code, body] = await this.request(coap_tcp_js_1.GET, href);
        if (!(0, coap_tcp_js_1.isSuccess)(code)) {
            throw new constants_js_1.OcfError(`${href} answered ${(0, coap_tcp_js_1.codeText)(code)}`);
        }
        this.updateResource(href, body);
        return body;
    }
    async post(href, body) {
        const [code] = await this.request(coap_tcp_js_1.POST, href, body);
        return code;
    }
    setPower(on) {
        return this.post(state_js_1.OCF_RES.SWITCH, { value: on });
    }
    setVolume(level) {
        return this.post(state_js_1.OCF_RES.AUDIO, { volume: Math.max(0, Math.min(100, Math.round(level))) });
    }
    setMute(muted) {
        return this.post(state_js_1.OCF_RES.AUDIO, { mute: muted });
    }
    selectInput(sourceId) {
        return this.post(state_js_1.OCF_RES.INPUT_SOURCE, { 'x.com.samsung.tv.currentMode': sourceId });
    }
    setPictureMode(modeId) {
        return this.post(state_js_1.OCF_RES.PICTURE_MODE, { 'x.com.samsung.tv.currentMode': modeId });
    }
    setSoundMode(modeId) {
        return this.post(state_js_1.OCF_RES.SOUND_MODE, { 'x.com.samsung.tv.currentMode': modeId });
    }
    setSoundOutput(outputId) {
        return this.post(state_js_1.OCF_RES.MEDIA_OUTPUT, { curMediaOutput: outputId });
    }
    sendKey(key) {
        return this.post(state_js_1.OCF_RES.VIRTUAL_REMOTE, { 'x.com.samsung.control.remote': key });
    }
    launchApp(appId) {
        return this.post(state_js_1.OCF_RES.LAUNCH_APP, { 'x.com.samsung.launchapp.appId': appId });
    }
    artModeOn() {
        return this.post(state_js_1.OCF_RES.SWITCH_ART, { 'x.com.samsung.tv.requestor': 'samstream' });
    }
    async restartAgent() {
        try {
            await this.post(state_js_1.OCF_RES.DEVICE_COMMAND, { 'x.com.samsung.devicelog.command': 'restartThing' });
        }
        catch (err) {
            if (!(err instanceof constants_js_1.OcfNotConnectedError)) {
                throw err;
            }
        }
    }
}
exports.CloudDevice = CloudDevice;
class OcfSession {
    cloud;
    socket;
    peer;
    frames = new coap_tcp_js_1.FrameReader();
    pending = new Map();
    observed = new Map();
    unpushed = new Set();
    reads = new Map();
    observeSeq = 1;
    device = null;
    authTimer;
    idleTimer;
    refreshTimer = null;
    closed = false;
    constructor(cloud, socket) {
        this.cloud = cloud;
        this.socket = socket;
        this.peer = socket.remoteAddress ?? '?';
        this.authTimer = setTimeout(() => {
            if (!this.device) {
                this.close();
            }
        }, AUTH_DEADLINE_MS);
        this.idleTimer = setTimeout(() => this.sendPing(), IDLE_PING_MS);
        this.send({
            code: coap_tcp_js_1.CSM,
            token: Buffer.alloc(0),
            options: [[coap_tcp_js_1.CSM_MAX_MESSAGE_SIZE, (0, coap_tcp_js_1.uintBytes)(CSM_SIZE)]],
            payload: Buffer.alloc(0),
        });
        socket.on('data', (chunk) => {
            this.resetIdle();
            try {
                for (const msg of this.frames.feed(chunk)) {
                    this.dispatch(msg);
                }
            }
            catch (err) {
                if (err instanceof coap_tcp_js_1.CoapError) {
                    this.close();
                }
            }
        });
        socket.on('close', () => this.cleanup());
        socket.on('error', () => this.cleanup());
    }
    resetIdle() {
        clearTimeout(this.idleTimer);
        if (!this.closed) {
            this.idleTimer = setTimeout(() => this.sendPing(), IDLE_PING_MS);
        }
    }
    sendPing() {
        if (!this.closed) {
            this.send({ code: coap_tcp_js_1.PING, token: node_crypto_1.default.randomBytes(2), options: [], payload: Buffer.alloc(0) });
            this.resetIdle();
        }
    }
    close() {
        if (!this.closed) {
            this.closed = true;
            this.socket.destroy();
            this.cleanup();
        }
    }
    cleanup() {
        this.closed = true;
        clearTimeout(this.authTimer);
        clearTimeout(this.idleTimer);
        if (this.refreshTimer) {
            clearInterval(this.refreshTimer);
            this.refreshTimer = null;
        }
        for (const p of this.pending.values()) {
            clearTimeout(p.timer);
            p.reject(new constants_js_1.OcfNotConnectedError(this.peer));
        }
        this.pending.clear();
        if (this.device) {
            this.device.detach(this);
        }
        this.cloud.removeSession(this);
    }
    send(msg) {
        if (!this.closed && !this.socket.destroyed) {
            this.socket.write((0, coap_tcp_js_1.encodeMessage)(msg));
        }
    }
    reply(request, code, body = null, observe = false) {
        const options = [];
        if (observe) {
            options.push([coap_tcp_js_1.OBSERVE, (0, coap_tcp_js_1.uintBytes)(this.observeSeq++)]);
        }
        let payload = Buffer.alloc(0);
        if (body !== null && body !== undefined) {
            options.push([coap_tcp_js_1.CONTENT_FORMAT, Buffer.from([coap_tcp_js_1.CBOR_FORMAT])]);
            payload = cbor.dumps(body);
        }
        this.send({ code, token: request.token, options, payload });
    }
    request(code, href, body = null, timeoutMs = REQUEST_TIMEOUT_MS) {
        if (this.pending.size >= MAX_PENDING) {
            return Promise.reject(new constants_js_1.OcfError('too many requests in flight'));
        }
        const token = node_crypto_1.default.randomBytes(4);
        const tokenHex = token.toString('hex');
        const options = (0, coap_tcp_js_1.pathOptions)(href);
        let payload = Buffer.alloc(0);
        if (body !== null && body !== undefined) {
            options.push([coap_tcp_js_1.CONTENT_FORMAT, Buffer.from([coap_tcp_js_1.CBOR_FORMAT])]);
            payload = cbor.dumps(body);
        }
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(tokenHex);
                reject(new constants_js_1.OcfNotConnectedError(`no answer for ${href}`));
            }, timeoutMs);
            this.pending.set(tokenHex, { resolve, reject, timer });
            this.send({ code, token, options, payload });
        });
    }
    observeState() {
        for (const href of state_js_1.STATE_RESOURCES) {
            const token = node_crypto_1.default.randomBytes(4);
            this.observed.set(token.toString('hex'), href);
            const options = [[coap_tcp_js_1.OBSERVE, Buffer.alloc(0)], ...(0, coap_tcp_js_1.pathOptions)(href)];
            this.send({ code: coap_tcp_js_1.GET, token, options, payload: Buffer.alloc(0) });
        }
    }
    readAgain(href) {
        let token = this.reads.get(href);
        if (!token) {
            token = node_crypto_1.default.randomBytes(4);
            this.reads.set(href, token);
            this.observed.set(token.toString('hex'), href);
        }
        this.send({ code: coap_tcp_js_1.GET, token, options: (0, coap_tcp_js_1.pathOptions)(href), payload: Buffer.alloc(0) });
    }
    startKeeper(device) {
        if (this.refreshTimer) {
            clearInterval(this.refreshTimer);
            this.refreshTimer = null;
        }
        void device.waitToRead().then(() => {
            if (this.closed) {
                return;
            }
            this.observeState();
            this.refreshTimer = setInterval(() => {
                if (this.closed) {
                    return;
                }
                for (const href of state_js_1.STATE_RESOURCES) {
                    if (href === state_js_1.OCF_RES.CONTENT_INFO || this.unpushed.has(href)) {
                        this.readAgain(href);
                    }
                }
            }, REFRESH_INTERVAL_MS);
        });
    }
    authorise(request, body, tokenKey) {
        const device = this.cloud.match(fieldStr(body, 'di'), fieldStr(body, tokenKey));
        if (!device) {
            this.reply(request, coap_tcp_js_1.UNAUTHORIZED);
            this.close();
            return false;
        }
        this.device = device;
        clearTimeout(this.authTimer);
        return true;
    }
    onRequest(request) {
        const path = (0, coap_tcp_js_1.messagePath)(request);
        const body = decodePayload(request.payload);
        if (path === SIGN_UP || path === SIGN_IN || path === TOKEN_REFRESH) {
            this.onAccount(request, path, body);
            return;
        }
        if (!this.device) {
            this.reply(request, coap_tcp_js_1.UNAUTHORIZED);
            return;
        }
        if (request.code === coap_tcp_js_1.GET) {
            this.reply(request, coap_tcp_js_1.CONTENT, {}, (0, coap_tcp_js_1.messageHas)(request, coap_tcp_js_1.OBSERVE));
        }
        else if (path === KEEP_ALIVE) {
            this.reply(request, coap_tcp_js_1.VALID);
        }
        else if (path === PUBLISH) {
            this.reply(request, coap_tcp_js_1.CHANGED, body && typeof body === 'object' ? body : {});
        }
        else {
            this.reply(request, coap_tcp_js_1.CHANGED, {});
        }
    }
    onAccount(request, path, body) {
        if (path === SIGN_UP) {
            if (this.authorise(request, body, 'accesstoken')) {
                this.reply(request, coap_tcp_js_1.CHANGED, this.cloud.signUpReply(body));
            }
        }
        else if (path === SIGN_IN) {
            if (this.authorise(request, body, 'accesstoken') && this.device) {
                this.reply(request, coap_tcp_js_1.CHANGED, { expiresin: TOKEN_EXPIRY });
                this.device.attach(this);
                this.startKeeper(this.device);
            }
        }
        else if (this.authorise(request, body, 'refreshtoken')) {
            const token = fieldStr(body, 'refreshtoken');
            this.reply(request, coap_tcp_js_1.CHANGED, {
                accesstoken: token,
                refreshtoken: token,
                tokentype: 'bearer',
                expiresin: TOKEN_EXPIRY,
            });
        }
    }
    onResponse(msg) {
        const tokenHex = msg.token.toString('hex');
        const pending = this.pending.get(tokenHex);
        if (pending) {
            this.pending.delete(tokenHex);
            clearTimeout(pending.timer);
            pending.resolve(msg);
            return;
        }
        const href = this.observed.get(tokenHex);
        if (href && this.device && (0, coap_tcp_js_1.isSuccess)(msg.code)) {
            if (!(0, coap_tcp_js_1.messageHas)(msg, coap_tcp_js_1.OBSERVE)) {
                this.unpushed.add(href);
            }
            this.device.updateResource(href, decodePayload(msg.payload));
        }
    }
    dispatch(msg) {
        if (msg.code === coap_tcp_js_1.PING) {
            this.send({ code: coap_tcp_js_1.PONG, token: msg.token, options: [], payload: Buffer.alloc(0) });
        }
        else if (msg.code === coap_tcp_js_1.CSM || msg.code === coap_tcp_js_1.PONG) {
            // no-op
        }
        else if (msg.code === coap_tcp_js_1.RELEASE || msg.code === coap_tcp_js_1.ABORT) {
            this.close();
        }
        else if ((0, coap_tcp_js_1.isRequest)(msg.code)) {
            this.onRequest(msg);
        }
        else if (msg.code >= 0x40) {
            this.onResponse(msg);
        }
    }
}
/** Local OCF Cloud TLS server (CoAP over TCP). */
class OcfCloud {
    cloudUuid;
    cis;
    caDer;
    chainPem;
    keyPem;
    listener;
    devices = new Map();
    sessions = new Set();
    server = null;
    constructor(options) {
        this.chainPem = options.chainPem;
        this.keyPem = options.keyPem;
        this.cloudUuid = options.cloudUuid;
        this.caDer = options.caDer;
        this.cis = options.cis;
        this.listener = options.listener;
    }
    allow(key, token, deviceId = null) {
        if (!token) {
            throw new Error('an access token is required');
        }
        this.forget(key);
        const device = new CloudDevice(token, (d) => this.listener?.(d), deviceId);
        this.devices.set(key, device);
        return device;
    }
    match(deviceId, token) {
        if (!deviceId) {
            return null;
        }
        let found = null;
        for (const device of this.devices.values()) {
            if (device.tokenMatches(token)) {
                found = device;
            }
        }
        if (!found) {
            return null;
        }
        if (found.deviceId === null) {
            for (const other of this.devices.values()) {
                if (other.deviceId === deviceId) {
                    return null;
                }
            }
            found.deviceId = deviceId;
        }
        return found.deviceId === deviceId ? found : null;
    }
    forget(key) {
        const device = this.devices.get(key);
        if (device) {
            this.devices.delete(key);
            device.drop();
        }
    }
    signUpReply(body) {
        const token = fieldStr(body, 'accesstoken');
        return {
            accesstoken: token,
            refreshtoken: token,
            tokentype: 'bearer',
            expiresin: TOKEN_EXPIRY,
            uid: fieldStr(body, 'uid') || 'samstream',
            redirecturi: this.cis,
            certificate: this.caDer,
            sid: this.cloudUuid,
        };
    }
    removeSession(session) {
        this.sessions.delete(session);
    }
    async start(port, host = '0.0.0.0') {
        if (this.server) {
            return;
        }
        const server = node_tls_1.default.createServer({
            cert: this.chainPem,
            key: this.keyPem,
            minVersion: 'TLSv1.2',
        }, (socket) => {
            if (this.sessions.size >= MAX_CONNECTIONS) {
                socket.destroy();
                return;
            }
            const session = new OcfSession(this, socket);
            this.sessions.add(session);
        });
        await new Promise((resolve, reject) => {
            const onStartupError = (err) => reject(err);
            server.once('error', onStartupError);
            server.listen(port, host, () => {
                server.off('error', onStartupError);
                server.on('error', () => {
                    // Prevent unhandled TLS server error from crashing the adapter
                });
                resolve();
            });
        });
        this.server = server;
    }
    async stop() {
        for (const session of Array.from(this.sessions)) {
            session.close();
        }
        this.sessions.clear();
        if (this.server) {
            const srv = this.server;
            this.server = null;
            await new Promise((resolve) => srv.close(() => resolve()));
        }
    }
}
exports.OcfCloud = OcfCloud;
