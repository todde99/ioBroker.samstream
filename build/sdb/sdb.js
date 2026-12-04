"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SdbClient = exports.SdbConnectionError = exports.SdbError = exports.NOTIFIER_APP_ID = exports.SAMSTREAM_APP_ID = exports.SDB_PORT = void 0;
exports.generateSdbKey = generateSdbKey;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_net_1 = __importDefault(require("node:net"));
const constants_js_1 = require("../tv/constants.js");
exports.SDB_PORT = 26101;
exports.SAMSTREAM_APP_ID = 'SmStrm0001.Samstream';
exports.NOTIFIER_APP_ID = 'org.samstream.notifier';
function cmdCode(name) {
    return Buffer.from(name, 'ascii').readUInt32LE(0);
}
const CNXN = cmdCode('CNXN');
const AUTH = cmdCode('AUTH');
const OPEN = cmdCode('OPEN');
const OKAY = cmdCode('OKAY');
const WRTE = cmdCode('WRTE');
const CLSE = cmdCode('CLSE');
const AUTH_TOKEN = 1;
const AUTH_SIGNATURE = 2;
const AUTH_RSAPUBLICKEY = 3;
const CLIENT_VERSION = 0x01000000;
const CLIENT_MAX_DATA = 256 * 1024;
const SYNC_DATA_MAX = 64 * 1024;
const BANNER = Buffer.from('host::samstream', 'ascii');
const KEY_COMMENT = ' samstream@iobroker';
const RSA_BITS = 2048;
const RSA_WORDS = RSA_BITS / 32;
const CONNECT_ATTEMPTS = 3;
const CONNECT_RETRY_DELAY_MS = 400;
const DUID_ATTEMPTS = 3;
const DEVICE_PROFILE_FILE = 'device-profile.xml';
const DEVELOPER_HOME = '/home/developer';
const DEFAULT_TOOL_PATH = '/home/owner/share/tmp/sdk_tools';
class SdbError extends constants_js_1.SamstreamError {
    constructor(message) {
        super(message);
        this.name = 'SdbError';
    }
}
exports.SdbError = SdbError;
class SdbConnectionError extends constants_js_1.SamstreamConnectionError {
    constructor(message) {
        super(message);
        this.name = 'SdbConnectionError';
    }
}
exports.SdbConnectionError = SdbConnectionError;
function generateSdbKey() {
    const { privateKey } = node_crypto_1.default.generateKeyPairSync('rsa', {
        modulusLength: RSA_BITS,
        publicExponent: 65537,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    return privateKey;
}
function modPow(base, exp, mod) {
    let result = 1n;
    let b = base % mod;
    let e = exp;
    while (e > 0n) {
        if (e & 1n) {
            result = (result * b) % mod;
        }
        e >>= 1n;
        b = (b * b) % mod;
    }
    return result;
}
function modInverse(a, m) {
    let m0 = m;
    let x0 = 0n;
    let x1 = 1n;
    let aa = ((a % m) + m) % m;
    while (aa > 1n) {
        const q = aa / m0;
        let t = m0;
        m0 = aa % m0;
        aa = t;
        t = x0;
        x0 = x1 - q * x0;
        x1 = t;
    }
    return x1 < 0n ? x1 + m : x1;
}
function bigIntToLeBytes(val, length) {
    const out = Buffer.alloc(length, 0);
    let v = val;
    for (let i = 0; i < length; i++) {
        out[i] = Number(v & 0xffn);
        v >>= 8n;
    }
    return out;
}
function androidPublicKey(privateKeyPem) {
    const jwk = node_crypto_1.default.createPublicKey(privateKeyPem).export({ format: 'jwk' });
    const nBuf = Buffer.from(jwk.n, 'base64url');
    const eBuf = Buffer.from(jwk.e, 'base64url');
    const modulus = BigInt('0x' + nBuf.toString('hex'));
    const exponent = Number(BigInt('0x' + eBuf.toString('hex')));
    const word = 1n << 32n;
    const n0inv = (word - modInverse(modulus % word, word)) % word;
    const rr = modPow(1n << BigInt(RSA_BITS), 2n, modulus);
    const head = Buffer.allocUnsafe(8);
    head.writeUInt32LE(RSA_WORDS, 0);
    head.writeUInt32LE(Number(n0inv), 4);
    const nLe = bigIntToLeBytes(modulus, RSA_BITS / 8);
    const rrLe = bigIntToLeBytes(rr, RSA_BITS / 8);
    const tail = Buffer.allocUnsafe(4);
    tail.writeUInt32LE(exponent, 0);
    return Buffer.concat([head, nLe, rrLe, tail]);
}
function parseTizenVersion(value) {
    const m = /^\s*(\d+)\.(\d+)/.exec(value);
    return m ? [Number.parseInt(m[1], 10), Number.parseInt(m[2], 10)] : null;
}
function needsDeviceProfile(version) {
    return version !== null && (version[0] < 4 || (version[0] === 4 && version[1] <= 0));
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
class SdbStream {
    localId;
    service;
    remoteId = 0;
    closed = false;
    chunks = [];
    waiters = [];
    openWaiter = null;
    ackWaiter = null;
    constructor(localId, service) {
        this.localId = localId;
        this.service = service;
    }
    waitOpen(timeoutMs) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.openWaiter = null;
                reject(new SdbError(`TV did not open sdb service ${this.service}`));
            }, timeoutMs);
            this.openWaiter = {
                resolve: () => {
                    clearTimeout(timer);
                    this.openWaiter = null;
                    resolve();
                },
                reject: (err) => {
                    clearTimeout(timer);
                    this.openWaiter = null;
                    reject(err);
                },
            };
        });
    }
    notifyOpened(remoteId) {
        this.remoteId = remoteId;
        this.openWaiter?.resolve();
    }
    waitAck(timeoutMs) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.ackWaiter = null;
                reject(new SdbError(`Timeout waiting for sdb OKAY on ${this.service}`));
            }, timeoutMs);
            this.ackWaiter = {
                resolve: () => {
                    clearTimeout(timer);
                    this.ackWaiter = null;
                    resolve();
                },
                reject: (err) => {
                    clearTimeout(timer);
                    this.ackWaiter = null;
                    reject(err);
                },
            };
        });
    }
    notifyAck() {
        this.ackWaiter?.resolve();
    }
    pushData(data) {
        if (this.waiters.length > 0) {
            this.waiters.shift().resolve(data);
        }
        else {
            this.chunks.push(data);
        }
    }
    markClosed() {
        if (!this.closed) {
            this.closed = true;
            while (this.waiters.length > 0) {
                this.waiters.shift().resolve(null);
            }
            this.openWaiter?.reject(new SdbError(`TV refused sdb service ${this.service}`));
            this.ackWaiter?.reject(new SdbError(`sdb stream ${this.service} closed`));
        }
    }
    nextChunk() {
        if (this.chunks.length > 0) {
            return Promise.resolve(this.chunks.shift());
        }
        if (this.closed) {
            return Promise.resolve(null);
        }
        return new Promise((resolve) => {
            this.waiters.push({ resolve });
        });
    }
    async readAll(timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        const out = [];
        while (true) {
            const left = deadline - Date.now();
            if (left <= 0) {
                throw new SdbError(`Timeout reading sdb stream ${this.service}`);
            }
            let timer;
            const chunk = await Promise.race([
                this.nextChunk(),
                new Promise((resolve) => {
                    timer = setTimeout(() => resolve('TIMEOUT'), left);
                }),
            ]).finally(() => {
                if (timer) {
                    clearTimeout(timer);
                }
            });
            if (chunk === 'TIMEOUT') {
                throw new SdbError(`Timeout reading sdb stream ${this.service}`);
            }
            if (chunk === null) {
                return Buffer.concat(out);
            }
            out.push(chunk);
        }
    }
    async readExactly(size, timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        let buf = Buffer.alloc(0);
        while (buf.length < size) {
            const left = deadline - Date.now();
            if (left <= 0) {
                throw new SdbError(`Timeout reading ${size} bytes from sdb`);
            }
            let timer;
            const chunk = await Promise.race([
                this.nextChunk(),
                new Promise((resolve) => {
                    timer = setTimeout(() => resolve('TIMEOUT'), left);
                }),
            ]).finally(() => {
                if (timer) {
                    clearTimeout(timer);
                }
            });
            if (chunk === 'TIMEOUT') {
                throw new SdbError(`Timeout reading ${size} bytes from sdb`);
            }
            if (chunk === null) {
                throw new SdbError(`sdb stream ${this.service} closed early`);
            }
            buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        }
        if (buf.length > size) {
            this.chunks.unshift(buf.subarray(size));
        }
        return buf.subarray(0, size);
    }
}
/** Pure-Node.js async client for Samsung's Smart Development Bridge (TCP 26101). */
class SdbClient {
    host;
    port;
    keyPem;
    timeoutMs;
    socket = null;
    rxBuffer = Buffer.alloc(0);
    maxData = 4096;
    streams = new Map();
    nextId = 1;
    handshakeWaiter = null;
    handshakeDone = false;
    constructor(host, keyPem, port = exports.SDB_PORT, timeoutMs = 10_000) {
        this.host = host;
        this.keyPem = keyPem;
        this.port = port;
        this.timeoutMs = timeoutMs;
    }
    async connect() {
        let lastErr;
        for (let attempt = 0; attempt < CONNECT_ATTEMPTS; attempt++) {
            try {
                await this.connectOnce();
                return;
            }
            catch (err) {
                lastErr = err;
                this.close();
                if (attempt < CONNECT_ATTEMPTS - 1) {
                    await sleep(CONNECT_RETRY_DELAY_MS);
                }
            }
        }
        throw new SdbConnectionError(`Cannot open sdb on ${this.host}:${this.port}. Is Developer Mode on with this host's IP? (${String(lastErr)})`);
    }
    close() {
        this.handshakeDone = false;
        this.handshakeWaiter?.reject(new SdbError('sdb closed'));
        this.handshakeWaiter = null;
        for (const stream of this.streams.values()) {
            stream.markClosed();
        }
        this.streams.clear();
        if (this.socket) {
            this.socket.destroy();
            this.socket = null;
        }
    }
    async connectOnce() {
        const sock = new node_net_1.default.Socket();
        this.rxBuffer = Buffer.alloc(0);
        this.handshakeDone = false;
        sock.on('data', (chunk) => {
            this.rxBuffer = this.rxBuffer.length === 0 ? chunk : Buffer.concat([this.rxBuffer, chunk]);
            this.drainFrames();
        });
        sock.on('close', () => {
            for (const stream of this.streams.values()) {
                stream.markClosed();
            }
            this.handshakeWaiter?.reject(new SdbConnectionError('sdb socket closed'));
        });
        sock.on('error', (err) => {
            this.handshakeWaiter?.reject(err);
        });
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                sock.destroy();
                reject(new SdbConnectionError('sdb connect timeout'));
            }, this.timeoutMs);
            sock.once('error', (err) => {
                clearTimeout(timer);
                reject(err);
            });
            sock.connect(this.port, this.host, () => {
                clearTimeout(timer);
                resolve();
            });
        });
        this.socket = sock;
        await this.sendFrame(CNXN, CLIENT_VERSION, CLIENT_MAX_DATA, BANNER);
        let signed = false;
        while (true) {
            const frame = await this.nextHandshakeFrame();
            if (frame.command === CNXN) {
                this.maxData = Math.min(CLIENT_MAX_DATA, frame.arg1 || this.maxData);
                this.handshakeDone = true;
                break;
            }
            if (frame.command !== AUTH) {
                throw new SdbError(`Unexpected sdb frame 0x${frame.command.toString(16)} during handshake`);
            }
            if (frame.arg0 === AUTH_TOKEN && !signed) {
                const sig = node_crypto_1.default.sign('sha1', frame.payload, {
                    key: this.keyPem,
                    padding: node_crypto_1.default.constants.RSA_PKCS1_PADDING,
                });
                await this.sendFrame(AUTH, AUTH_SIGNATURE, 0, sig);
                signed = true;
            }
            else {
                const blob = androidPublicKey(this.keyPem).toString('base64');
                const payload = Buffer.from(`${blob}${KEY_COMMENT}\0`, 'ascii');
                await this.sendFrame(AUTH, AUTH_RSAPUBLICKEY, 0, payload);
            }
        }
    }
    drainFrames() {
        while (this.rxBuffer.length >= 24) {
            const command = this.rxBuffer.readUInt32LE(0);
            const arg0 = this.rxBuffer.readUInt32LE(4);
            const arg1 = this.rxBuffer.readUInt32LE(8);
            const length = this.rxBuffer.readUInt32LE(12);
            const magic = this.rxBuffer.readUInt32LE(20);
            if (magic !== ((command ^ 0xffffffff) >>> 0)) {
                this.close();
                return;
            }
            if (this.rxBuffer.length < 24 + length) {
                return;
            }
            const payload = Buffer.from(this.rxBuffer.subarray(24, 24 + length));
            this.rxBuffer = Buffer.from(this.rxBuffer.subarray(24 + length));
            const frame = { command, arg0, arg1, payload };
            if (!this.handshakeDone) {
                if (this.handshakeWaiter) {
                    const w = this.handshakeWaiter;
                    this.handshakeWaiter = null;
                    w.resolve(frame);
                }
                continue;
            }
            const stream = this.streams.get(arg1);
            if (!stream) {
                continue;
            }
            if (command === OKAY) {
                if (!stream.remoteId) {
                    stream.notifyOpened(arg0);
                }
                else {
                    stream.notifyAck();
                }
            }
            else if (command === WRTE) {
                stream.pushData(payload);
                void this.sendFrame(OKAY, stream.localId, stream.remoteId);
            }
            else if (command === CLSE) {
                stream.markClosed();
            }
        }
    }
    nextHandshakeFrame() {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.handshakeWaiter = null;
                reject(new SdbConnectionError('sdb handshake timeout'));
            }, this.timeoutMs);
            this.handshakeWaiter = {
                resolve: (f) => {
                    clearTimeout(timer);
                    resolve(f);
                },
                reject: (e) => {
                    clearTimeout(timer);
                    reject(e);
                },
            };
        });
    }
    sendFrame(command, arg0, arg1, payload = Buffer.alloc(0)) {
        if (!this.socket || this.socket.destroyed) {
            return Promise.reject(new SdbError('sdb is not connected'));
        }
        let checksum = 0;
        for (let i = 0; i < payload.length; i++) {
            checksum = (checksum + payload[i]) >>> 0;
        }
        const header = Buffer.allocUnsafe(24);
        header.writeUInt32LE(command >>> 0, 0);
        header.writeUInt32LE(arg0 >>> 0, 4);
        header.writeUInt32LE(arg1 >>> 0, 8);
        header.writeUInt32LE(payload.length >>> 0, 12);
        header.writeUInt32LE(checksum >>> 0, 16);
        header.writeUInt32LE((command ^ 0xffffffff) >>> 0, 20);
        const packet = payload.length > 0 ? Buffer.concat([header, payload]) : header;
        const sock = this.socket;
        return new Promise((resolve, reject) => {
            sock.write(packet, (err) => {
                if (err) {
                    reject(err);
                }
                else {
                    resolve();
                }
            });
        });
    }
    async openStream(service) {
        if (!this.socket || !this.handshakeDone) {
            await this.connect();
        }
        const stream = new SdbStream(this.nextId++, service);
        this.streams.set(stream.localId, stream);
        const wait = stream.waitOpen(this.timeoutMs);
        await this.sendFrame(OPEN, stream.localId, 0, Buffer.from(`${service}\0`, 'utf-8'));
        try {
            await wait;
        }
        catch (err) {
            this.streams.delete(stream.localId);
            throw err;
        }
        return stream;
    }
    async closeStream(stream) {
        this.streams.delete(stream.localId);
        if (!stream.closed && stream.remoteId && this.socket && !this.socket.destroyed) {
            try {
                await this.sendFrame(CLSE, stream.localId, stream.remoteId);
            }
            catch {
                // ignore
            }
        }
        stream.markClosed();
    }
    async writeStream(stream, data) {
        for (let offset = 0; offset < data.length; offset += this.maxData) {
            if (stream.closed) {
                throw new SdbError(`sdb stream ${stream.service} closed while writing`);
            }
            const chunk = data.subarray(offset, offset + this.maxData);
            const wait = stream.waitAck(this.timeoutMs);
            await this.sendFrame(WRTE, stream.localId, stream.remoteId, chunk);
            await wait;
        }
    }
    async syncSend(stream, tag, payload) {
        const hdr = Buffer.allocUnsafe(8);
        hdr.write(tag, 0, 4, 'ascii');
        hdr.writeUInt32LE(payload.length, 4);
        await this.writeStream(stream, Buffer.concat([hdr, payload]));
    }
    async shell(command) {
        const stream = await this.openStream(`shell:${command}`);
        try {
            const out = await stream.readAll(this.timeoutMs * 6);
            return out.toString('utf-8');
        }
        finally {
            await this.closeStream(stream);
        }
    }
    async capability() {
        const stream = await this.openStream('capability:');
        let data;
        try {
            data = await stream.readAll(this.timeoutMs);
        }
        finally {
            await this.closeStream(stream);
        }
        if (data.length >= 2 && data.readUInt16LE(0) === data.length - 2) {
            data = data.subarray(2);
        }
        const facts = {};
        for (const line of data.toString('utf-8').split(/[\n\x00]/)) {
            const idx = line.indexOf(':');
            if (idx > 0) {
                const k = line.slice(0, idx).trim();
                const v = line.slice(idx + 1).trim();
                if (k) {
                    facts[k] = v;
                }
            }
        }
        return facts;
    }
    async duid() {
        let reply = '';
        for (let i = 0; i < DUID_ATTEMPTS; i++) {
            reply = (await this.shell('0 getduid')).trim();
            if (/^[A-Za-z0-9._-]{8,}$/.test(reply)) {
                return reply;
            }
        }
        throw new SdbError(`No DUID from ${this.host} (got ${reply})`);
    }
    async push(data, remotePath) {
        const stream = await this.openStream('sync:');
        try {
            await this.syncSend(stream, 'SEND', Buffer.from(remotePath, 'utf-8'));
            for (let offset = 0; offset < data.length; offset += SYNC_DATA_MAX) {
                await this.syncSend(stream, 'DATA', data.subarray(offset, offset + SYNC_DATA_MAX));
            }
            const doneTime = Buffer.allocUnsafe(4);
            doneTime.writeUInt32LE(Math.floor(Date.now() / 1000), 0);
            await this.syncSend(stream, 'DONE', doneTime);
            const hdr = await stream.readExactly(8, this.timeoutMs * 3);
            const status = hdr.subarray(0, 4).toString('ascii');
            const len = hdr.readUInt32LE(4);
            if (status !== 'OKAY') {
                const reason = (await stream.readExactly(len, this.timeoutMs)).toString('utf-8');
                throw new SdbError(`sdb push to ${remotePath} failed: ${reason}`);
            }
        }
        finally {
            await this.closeStream(stream);
        }
    }
    async install(pkgBytes, appId, deviceProfile, ext = '.wgt') {
        const facts = await this.capability();
        const toolPath = facts.sdk_toolpath || DEFAULT_TOOL_PATH;
        const version = parseTizenVersion(facts.platform_version || '');
        if (deviceProfile && needsDeviceProfile(version)) {
            const folder = version && version[0] >= 3 ? toolPath : DEVELOPER_HOME;
            await this.push(deviceProfile, `${folder}/${DEVICE_PROFILE_FILE}`);
        }
        const remotePath = `${toolPath}/samstream-install${ext}`;
        await this.push(pkgBytes, remotePath);
        const output = await this.shell(`0 vd_appinstall ${appId} ${remotePath}`);
        const lines = output
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
        for (let i = 0; i < lines.length; i++) {
            const m = /install failed\[([^\]]*)\][^\n]*?(?:reason:\s*(.*))?$/.exec(lines[i]);
            if (m) {
                const reason = (m[2] || m[1]).trim();
                const rest = lines[i + 1] ?? '';
                throw new SdbError(`Install of ${appId} failed: ${reason} ${rest}`.trim());
            }
        }
        if (!lines.some((l) => l.includes('install completed'))) {
            throw new SdbError(`Install of ${appId} did not report completion: ${lines.slice(-3).join(' | ')}`);
        }
        return { appId, lines };
    }
    async uninstall(appId) {
        return this.shell(`0 vd_appuninstall ${appId}`);
    }
}
exports.SdbClient = SdbClient;
