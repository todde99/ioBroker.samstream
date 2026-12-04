import crypto from 'node:crypto';
import tls from 'node:tls';
import { OcfError, OcfNotConnectedError } from '../tv/constants.js';
import * as cbor from './cbor.js';
import {
    ABORT,
    CBOR_FORMAT,
    CHANGED,
    codeText,
    CoapError,
    type CoapMessage,
    type CoapOption,
    CONTENT,
    CONTENT_FORMAT,
    CSM,
    CSM_MAX_MESSAGE_SIZE,
    encodeMessage,
    FrameReader,
    GET,
    isRequest,
    isSuccess,
    messageHas,
    messagePath,
    OBSERVE,
    pathOptions,
    PING,
    PONG,
    POST,
    RELEASE,
    uintBytes,
    UNAUTHORIZED,
    VALID,
} from './coap-tcp.js';
import {
    applyOcfResource,
    createInitialOcfState,
    OCF_RES,
    type OcfTvState,
    STATE_RESOURCES,
} from './state.js';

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

export type CloudListener = (device: CloudDevice) => void;

function decodePayload(payload: Buffer): unknown {
    if (payload.length === 0) {
        return null;
    }
    try {
        return cbor.loads(payload);
    } catch {
        return null;
    }
}

function fieldStr(body: unknown, key: string): string {
    if (!body || typeof body !== 'object') {
        return '';
    }
    const v = (body as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : '';
}

export class CloudDevice {
    deviceId: string | null;
    private readonly token: string;
    private readonly notify: CloudListener;
    state: OcfTvState = createInitialOcfState();
    host: string | null = null;
    lastSeen: number | null = null;

    private session: OcfSession | null = null;
    private connectedWaiters: Array<() => void> = [];
    private lastRead = 0;

    constructor(token: string, notify: CloudListener, deviceId: string | null = null) {
        this.token = token;
        this.notify = notify;
        this.deviceId = deviceId;
    }

    get connected(): boolean {
        return this.session !== null;
    }

    drop(): void {
        this.session?.close();
    }

    tokenMatches(candidate: string): boolean {
        const a = Buffer.from(candidate, 'utf-8');
        const b = Buffer.from(this.token, 'utf-8');
        if (a.length !== b.length) {
            return false;
        }
        return crypto.timingSafeEqual(a, b);
    }

    attach(session: OcfSession): void {
        if (this.session && this.session !== session) {
            this.session.close();
        }
        this.session = session;
        this.host = session.peer;
        this.lastSeen = Date.now();
        while (this.connectedWaiters.length > 0) {
            this.connectedWaiters.shift()!();
        }
        this.notify(this);
    }

    detach(session: OcfSession): void {
        if (this.session === session) {
            this.session = null;
            this.notify(this);
        }
    }

    updateResource(href: string, body: unknown): void {
        this.lastSeen = Date.now();
        const { next, changed } = applyOcfResource(this.state, href, body);
        if (changed) {
            this.state = next;
            this.notify(this);
        }
    }

    async waitToRead(): Promise<void> {
        const wait = this.lastRead + READ_INTERVAL_MS - Date.now();
        if (wait > 0) {
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
        this.lastRead = Date.now();
    }

    private waitConnected(timeoutMs: number): Promise<OcfSession> {
        if (this.session) {
            return Promise.resolve(this.session);
        }
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const idx = this.connectedWaiters.indexOf(onConn);
                if (idx >= 0) {
                    this.connectedWaiters.splice(idx, 1);
                }
                reject(new OcfNotConnectedError(`${this.deviceId ?? 'TV'} not connected`));
            }, timeoutMs);
            const onConn = (): void => {
                clearTimeout(timer);
                if (this.session) {
                    resolve(this.session);
                } else {
                    reject(new OcfNotConnectedError(`${this.deviceId ?? 'TV'} not connected`));
                }
            };
            this.connectedWaiters.push(onConn);
        });
    }

    async request(code: number, href: string, body: unknown = null, timeoutMs = REQUEST_TIMEOUT_MS): Promise<[number, unknown]> {
        const session = await this.waitConnected(timeoutMs);
        const reply = await session.request(code, href, body, timeoutMs);
        return [reply.code, decodePayload(reply.payload)];
    }

    async get(href: string): Promise<unknown> {
        const [code, body] = await this.request(GET, href);
        if (!isSuccess(code)) {
            throw new OcfError(`${href} answered ${codeText(code)}`);
        }
        this.updateResource(href, body);
        return body;
    }

    async post(href: string, body: Record<string, unknown>): Promise<number> {
        const [code] = await this.request(POST, href, body);
        return code;
    }

    setPower(on: boolean): Promise<number> {
        return this.post(OCF_RES.SWITCH, { value: on });
    }

    setVolume(level: number): Promise<number> {
        return this.post(OCF_RES.AUDIO, { volume: Math.max(0, Math.min(100, Math.round(level))) });
    }

    setMute(muted: boolean): Promise<number> {
        return this.post(OCF_RES.AUDIO, { mute: muted });
    }

    selectInput(sourceId: string): Promise<number> {
        return this.post(OCF_RES.INPUT_SOURCE, { 'x.com.samsung.tv.currentMode': sourceId });
    }

    setPictureMode(modeId: string): Promise<number> {
        return this.post(OCF_RES.PICTURE_MODE, { 'x.com.samsung.tv.currentMode': modeId });
    }

    setSoundMode(modeId: string): Promise<number> {
        return this.post(OCF_RES.SOUND_MODE, { 'x.com.samsung.tv.currentMode': modeId });
    }

    setSoundOutput(outputId: string): Promise<number> {
        return this.post(OCF_RES.MEDIA_OUTPUT, { curMediaOutput: outputId });
    }

    sendKey(key: string): Promise<number> {
        return this.post(OCF_RES.VIRTUAL_REMOTE, { 'x.com.samsung.control.remote': key });
    }

    launchApp(appId: string): Promise<number> {
        return this.post(OCF_RES.LAUNCH_APP, { 'x.com.samsung.launchapp.appId': appId });
    }

    artModeOn(): Promise<number> {
        return this.post(OCF_RES.SWITCH_ART, { 'x.com.samsung.tv.requestor': 'samstream' });
    }

    async restartAgent(): Promise<void> {
        try {
            await this.post(OCF_RES.DEVICE_COMMAND, { 'x.com.samsung.devicelog.command': 'restartThing' });
        } catch (err) {
            if (!(err instanceof OcfNotConnectedError)) {
                throw err;
            }
        }
    }
}

class OcfSession {
    private readonly cloud: OcfCloud;
    private readonly socket: tls.TLSSocket;
    readonly peer: string;
    private readonly frames = new FrameReader();
    private readonly pending = new Map<string, { resolve: (m: CoapMessage) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
    private readonly observed = new Map<string, string>();
    private readonly unpushed = new Set<string>();
    private readonly reads = new Map<string, Buffer>();
    private observeSeq = 1;
    private device: CloudDevice | null = null;
    private authTimer: NodeJS.Timeout;
    private idleTimer: NodeJS.Timeout;
    private refreshTimer: NodeJS.Timeout | null = null;
    private closed = false;

    constructor(cloud: OcfCloud, socket: tls.TLSSocket) {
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
            code: CSM,
            token: Buffer.alloc(0),
            options: [[CSM_MAX_MESSAGE_SIZE, uintBytes(CSM_SIZE)]],
            payload: Buffer.alloc(0),
        });

        socket.on('data', (chunk: Buffer) => {
            this.resetIdle();
            try {
                for (const msg of this.frames.feed(chunk)) {
                    this.dispatch(msg);
                }
            } catch (err) {
                if (err instanceof CoapError) {
                    this.close();
                }
            }
        });

        socket.on('close', () => this.cleanup());
        socket.on('error', () => this.cleanup());
    }

    private resetIdle(): void {
        clearTimeout(this.idleTimer);
        if (!this.closed) {
            this.idleTimer = setTimeout(() => this.sendPing(), IDLE_PING_MS);
        }
    }

    private sendPing(): void {
        if (!this.closed) {
            this.send({ code: PING, token: crypto.randomBytes(2), options: [], payload: Buffer.alloc(0) });
            this.resetIdle();
        }
    }

    close(): void {
        if (!this.closed) {
            this.closed = true;
            this.socket.destroy();
            this.cleanup();
        }
    }

    private cleanup(): void {
        this.closed = true;
        clearTimeout(this.authTimer);
        clearTimeout(this.idleTimer);
        if (this.refreshTimer) {
            clearInterval(this.refreshTimer);
            this.refreshTimer = null;
        }
        for (const p of this.pending.values()) {
            clearTimeout(p.timer);
            p.reject(new OcfNotConnectedError(this.peer));
        }
        this.pending.clear();
        if (this.device) {
            this.device.detach(this);
        }
        this.cloud.removeSession(this);
    }

    private send(msg: CoapMessage): void {
        if (!this.closed && !this.socket.destroyed) {
            this.socket.write(encodeMessage(msg));
        }
    }

    private reply(request: CoapMessage, code: number, body: unknown = null, observe = false): void {
        const options: CoapOption[] = [];
        if (observe) {
            options.push([OBSERVE, uintBytes(this.observeSeq++)]);
        }
        let payload: Buffer = Buffer.alloc(0);
        if (body !== null && body !== undefined) {
            options.push([CONTENT_FORMAT, Buffer.from([CBOR_FORMAT])]);
            payload = cbor.dumps(body);
        }
        this.send({ code, token: request.token, options, payload });
    }

    request(code: number, href: string, body: unknown = null, timeoutMs = REQUEST_TIMEOUT_MS): Promise<CoapMessage> {
        if (this.pending.size >= MAX_PENDING) {
            return Promise.reject(new OcfError('too many requests in flight'));
        }
        const token = crypto.randomBytes(4);
        const tokenHex = token.toString('hex');
        const options = pathOptions(href);
        let payload: Buffer = Buffer.alloc(0);
        if (body !== null && body !== undefined) {
            options.push([CONTENT_FORMAT, Buffer.from([CBOR_FORMAT])]);
            payload = cbor.dumps(body);
        }
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(tokenHex);
                reject(new OcfNotConnectedError(`no answer for ${href}`));
            }, timeoutMs);
            this.pending.set(tokenHex, { resolve, reject, timer });
            this.send({ code, token, options, payload });
        });
    }

    private observeState(): void {
        for (const href of STATE_RESOURCES) {
            const token = crypto.randomBytes(4);
            this.observed.set(token.toString('hex'), href);
            const options: CoapOption[] = [[OBSERVE, Buffer.alloc(0)], ...pathOptions(href)];
            this.send({ code: GET, token, options, payload: Buffer.alloc(0) });
        }
    }

    private readAgain(href: string): void {
        let token = this.reads.get(href);
        if (!token) {
            token = crypto.randomBytes(4);
            this.reads.set(href, token);
            this.observed.set(token.toString('hex'), href);
        }
        this.send({ code: GET, token, options: pathOptions(href), payload: Buffer.alloc(0) });
    }

    private startKeeper(device: CloudDevice): void {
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
                for (const href of STATE_RESOURCES) {
                    if (href === OCF_RES.CONTENT_INFO || this.unpushed.has(href)) {
                        this.readAgain(href);
                    }
                }
            }, REFRESH_INTERVAL_MS);
        });
    }

    private authorise(request: CoapMessage, body: unknown, tokenKey: string): boolean {
        const device = this.cloud.match(fieldStr(body, 'di'), fieldStr(body, tokenKey));
        if (!device) {
            this.reply(request, UNAUTHORIZED);
            this.close();
            return false;
        }
        this.device = device;
        clearTimeout(this.authTimer);
        return true;
    }

    private onRequest(request: CoapMessage): void {
        const path = messagePath(request);
        const body = decodePayload(request.payload);
        if (path === SIGN_UP || path === SIGN_IN || path === TOKEN_REFRESH) {
            this.onAccount(request, path, body);
            return;
        }
        if (!this.device) {
            this.reply(request, UNAUTHORIZED);
            return;
        }
        if (request.code === GET) {
            this.reply(request, CONTENT, {}, messageHas(request, OBSERVE));
        } else if (path === KEEP_ALIVE) {
            this.reply(request, VALID);
        } else if (path === PUBLISH) {
            this.reply(request, CHANGED, body && typeof body === 'object' ? body : {});
        } else {
            this.reply(request, CHANGED, {});
        }
    }

    private onAccount(request: CoapMessage, path: string, body: unknown): void {
        if (path === SIGN_UP) {
            if (this.authorise(request, body, 'accesstoken')) {
                this.reply(request, CHANGED, this.cloud.signUpReply(body));
            }
        } else if (path === SIGN_IN) {
            if (this.authorise(request, body, 'accesstoken') && this.device) {
                this.reply(request, CHANGED, { expiresin: TOKEN_EXPIRY });
                this.device.attach(this);
                this.startKeeper(this.device);
            }
        } else if (this.authorise(request, body, 'refreshtoken')) {
            const token = fieldStr(body, 'refreshtoken');
            this.reply(request, CHANGED, {
                accesstoken: token,
                refreshtoken: token,
                tokentype: 'bearer',
                expiresin: TOKEN_EXPIRY,
            });
        }
    }

    private onResponse(msg: CoapMessage): void {
        const tokenHex = msg.token.toString('hex');
        const pending = this.pending.get(tokenHex);
        if (pending) {
            this.pending.delete(tokenHex);
            clearTimeout(pending.timer);
            pending.resolve(msg);
            return;
        }
        const href = this.observed.get(tokenHex);
        if (href && this.device && isSuccess(msg.code)) {
            if (!messageHas(msg, OBSERVE)) {
                this.unpushed.add(href);
            }
            this.device.updateResource(href, decodePayload(msg.payload));
        }
    }

    private dispatch(msg: CoapMessage): void {
        if (msg.code === PING) {
            this.send({ code: PONG, token: msg.token, options: [], payload: Buffer.alloc(0) });
        } else if (msg.code === CSM || msg.code === PONG) {
            // no-op
        } else if (msg.code === RELEASE || msg.code === ABORT) {
            this.close();
        } else if (isRequest(msg.code)) {
            this.onRequest(msg);
        } else if (msg.code >= 0x40) {
            this.onResponse(msg);
        }
    }
}

/** Local OCF Cloud TLS server (CoAP over TCP). */
export class OcfCloud {
    readonly cloudUuid: string;
    readonly cis: string;
    private readonly caDer: Buffer;
    private readonly chainPem: string;
    private readonly keyPem: string;
    private readonly listener?: CloudListener;
    readonly devices = new Map<string, CloudDevice>();
    private readonly sessions = new Set<OcfSession>();
    private server: tls.Server | null = null;

    constructor(options: {
        chainPem: string;
        keyPem: string;
        cloudUuid: string;
        caDer: Buffer;
        cis: string;
        listener?: CloudListener;
    }) {
        this.chainPem = options.chainPem;
        this.keyPem = options.keyPem;
        this.cloudUuid = options.cloudUuid;
        this.caDer = options.caDer;
        this.cis = options.cis;
        this.listener = options.listener;
    }

    allow(key: string, token: string, deviceId: string | null = null): CloudDevice {
        if (!token) {
            throw new Error('an access token is required');
        }
        this.forget(key);
        const device = new CloudDevice(token, (d) => this.listener?.(d), deviceId);
        this.devices.set(key, device);
        return device;
    }

    match(deviceId: string, token: string): CloudDevice | null {
        if (!deviceId) {
            return null;
        }
        let found: CloudDevice | null = null;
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

    forget(key: string): void {
        const device = this.devices.get(key);
        if (device) {
            this.devices.delete(key);
            device.drop();
        }
    }

    signUpReply(body: unknown): Record<string, unknown> {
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

    removeSession(session: OcfSession): void {
        this.sessions.delete(session);
    }

    async start(port: number, host = '0.0.0.0'): Promise<void> {
        if (this.server) {
            return;
        }
        const server = tls.createServer(
            {
                cert: this.chainPem,
                key: this.keyPem,
                minVersion: 'TLSv1.2',
            },
            (socket) => {
                if (this.sessions.size >= MAX_CONNECTIONS) {
                    socket.destroy();
                    return;
                }
                const session = new OcfSession(this, socket);
                this.sessions.add(session);
            },
        );
        await new Promise<void>((resolve, reject) => {
            const onStartupError = (err: Error): void => reject(err);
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

    async stop(): Promise<void> {
        for (const session of Array.from(this.sessions)) {
            session.close();
        }
        this.sessions.clear();
        if (this.server) {
            const srv = this.server;
            this.server = null;
            await new Promise<void>((resolve) => srv.close(() => resolve()));
        }
    }
}
