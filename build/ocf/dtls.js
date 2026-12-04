"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DtlsTimeoutError = exports.DtlsPskClient = void 0;
exports.prf = prf;
exports.deriveOwnerPsk = deriveOwnerPsk;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_dgram_1 = __importDefault(require("node:dgram"));
const constants_js_1 = require("../tv/constants.js");
const CHANGE_CIPHER_SPEC = 20;
const ALERT = 21;
const HANDSHAKE = 22;
const APPLICATION_DATA = 23;
const HELLO_VERIFY_REQUEST = 3;
const SERVER_HELLO = 2;
const SERVER_KEY_EXCHANGE = 12;
const SERVER_HELLO_DONE = 14;
const CLIENT_HELLO = 1;
const CLIENT_KEY_EXCHANGE = 16;
const FINISHED = 20;
const DTLS_1_2 = Buffer.from([0xfe, 0xfd]);
const CIPHER_ECDHE_PSK = 0xc037;
const RENEGOTIATION_SCSV = 0x00ff;
const SECP256R1 = 0x0017;
const NAMED_CURVE = 3;
const UNCOMPRESSED_POINT = 0x04;
const EXT_SUPPORTED_GROUPS = 10;
const EXT_EC_POINT_FORMATS = 11;
const MAC_KEY_LEN = 32;
const ENC_KEY_LEN = 16;
const BLOCK = 16;
const MAC_LEN = 32;
const EXPLICIT_IV = 16;
const MASTER_SECRET_LEN = 48;
const VERIFY_DATA_LEN = 12;
const RECORD_HEADER = 13;
const HANDSHAKE_HEADER = 12;
const KEY_BLOCK_LEN = 96;
const READ_TIMEOUT_MS = 2000;
const HANDSHAKE_RETRIES = 6;
const OWNER_PSK_LABEL = Buffer.from('oic.sec.doxm.rdp', 'ascii');
const ZERO_UUID = Buffer.alloc(16, 0);
function hmacSha256(key, data) {
    return node_crypto_1.default.createHmac('sha256', key).update(data).digest();
}
function prf(secret, label, seed, length) {
    const fullSeed = Buffer.concat([label, seed]);
    const chunks = [];
    let total = 0;
    let block = fullSeed;
    while (total < length) {
        block = hmacSha256(secret, block);
        const out = hmacSha256(secret, Buffer.concat([block, fullSeed]));
        chunks.push(out);
        total += out.length;
    }
    return Buffer.concat(chunks).subarray(0, length);
}
function deriveOwnerPsk(masterSecret, clientRandom, serverRandom, obtUuid, serverUuid) {
    const keyBlock = prf(masterSecret, Buffer.from('key expansion', 'ascii'), Buffer.concat([serverRandom, clientRandom]), KEY_BLOCK_LEN);
    return prf(keyBlock, OWNER_PSK_LABEL, Buffer.concat([obtUuid, serverUuid]), 16);
}
function vec8(data) {
    return Buffer.concat([Buffer.from([data.length]), data]);
}
function vec16(data) {
    const len = Buffer.allocUnsafe(2);
    len.writeUInt16BE(data.length, 0);
    return Buffer.concat([len, data]);
}
function uint16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v, 0);
    return b;
}
function uint24(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v, 0);
    return b.subarray(1);
}
function seqBytes(epoch, seq) {
    const b = Buffer.allocUnsafe(8);
    b.writeUInt16BE(epoch, 0);
    b.writeUIntBE(seq, 2, 6);
    return b;
}
class DtlsTimeoutError extends Error {
}
exports.DtlsTimeoutError = DtlsTimeoutError;
/** Async DTLS 1.2 ECDHE-PSK (0xC037) client over UDP. */
class DtlsPskClient {
    ip;
    port;
    identity;
    psk;
    obtUuid;
    serverUuid;
    sock = null;
    datagramQueue = [];
    waiters = [];
    records = [];
    clientRandom = Buffer.alloc(0);
    serverRandom = Buffer.alloc(0);
    serverPoint = Buffer.alloc(0);
    masterSecret = Buffer.alloc(0);
    handshakeSeq = 0;
    transcript = [];
    flight = Buffer.alloc(0);
    sendEpoch = 0;
    sendSeq = [0, 0];
    clientMac = Buffer.alloc(0);
    serverMac = Buffer.alloc(0);
    clientKey = Buffer.alloc(0);
    serverKey = Buffer.alloc(0);
    constructor(ip, port, identity, psk, options = {}) {
        this.ip = ip;
        this.port = port;
        this.identity = identity;
        this.psk = psk;
        this.obtUuid = options.obtUuid ?? ZERO_UUID;
        this.serverUuid = options.serverUuid ?? ZERO_UUID;
    }
    async connect() {
        const sock = node_dgram_1.default.createSocket('udp4');
        sock.on('message', (msg, rinfo) => {
            this.datagramQueue.push({ data: Buffer.from(msg), address: rinfo.address, port: rinfo.port });
            const w = this.waiters.shift();
            if (w) {
                w.resolve();
            }
        });
        sock.on('error', (err) => {
            while (this.waiters.length > 0) {
                this.waiters.shift().reject(err);
            }
        });
        await new Promise((resolve, reject) => {
            sock.once('error', reject);
            sock.bind(0, () => {
                sock.off('error', reject);
                resolve();
            });
        });
        this.sock = sock;
    }
    close() {
        if (this.sock) {
            try {
                this.sock.close();
            }
            catch {
                // ignore
            }
            this.sock = null;
        }
        while (this.waiters.length > 0) {
            this.waiters.shift().reject(new constants_js_1.OcfHandshakeError('socket closed'));
        }
    }
    async handshake() {
        if (!this.sock) {
            await this.connect();
        }
        this.clientRandom = node_crypto_1.default.randomBytes(32);
        const cookie = await this.exchangeHello();
        await this.sendSecondHello(cookie);
        const serverPoint = await this.readServerFlight();
        return this.finish(serverPoint);
    }
    async exchangeHello() {
        const flight = this.record(HANDSHAKE, this.clientHello(Buffer.alloc(0)));
        for (let i = 0; i < HANDSHAKE_RETRIES; i++) {
            await this.sendRaw(flight);
            const body = await this.awaitHandshake(HELLO_VERIFY_REQUEST);
            if (body) {
                const cookieLen = body[2];
                return body.subarray(3, 3 + cookieLen);
            }
        }
        throw new constants_js_1.OcfHandshakeError('no HelloVerifyRequest from the TV');
    }
    async sendSecondHello(cookie) {
        this.flight = this.record(HANDSHAKE, this.clientHello(cookie));
        await this.sendRaw(this.flight);
    }
    async readServerFlight() {
        for (let attempt = 0; attempt < HANDSHAKE_RETRIES; attempt++) {
            if ((await this.drainServerHello()) && this.serverPoint.length > 0) {
                return this.serverPoint;
            }
            if (attempt + 1 < HANDSHAKE_RETRIES) {
                await this.sendRaw(this.flight);
            }
        }
        throw new constants_js_1.OcfHandshakeError('incomplete ServerHello flight from the TV');
    }
    async drainServerHello() {
        try {
            while (true) {
                const [contentType, fragment] = await this.nextRecord(READ_TIMEOUT_MS);
                if (contentType === ALERT) {
                    throw new constants_js_1.OcfHandshakeError('TV sent DTLS alert during handshake');
                }
                if (contentType !== HANDSHAKE) {
                    continue;
                }
                for (const [msgType, raw, body] of this.handshakeMessages(fragment)) {
                    this.consumeHello(msgType, raw, body);
                    if (msgType === SERVER_HELLO_DONE) {
                        return true;
                    }
                }
            }
        }
        catch (err) {
            if (err instanceof DtlsTimeoutError) {
                return false;
            }
            throw err;
        }
    }
    consumeHello(msgType, raw, body) {
        if (msgType === SERVER_HELLO || msgType === SERVER_KEY_EXCHANGE || msgType === SERVER_HELLO_DONE) {
            this.transcript.push(raw);
        }
        if (msgType === SERVER_HELLO) {
            this.serverRandom = body.subarray(2, 34);
        }
        else if (msgType === SERVER_KEY_EXCHANGE) {
            this.serverPoint = this.extractServerEcdhPoint(body);
        }
    }
    extractServerEcdhPoint(body) {
        let pos = 2 + body.readUInt16BE(0);
        if (body[pos] !== NAMED_CURVE || body.readUInt16BE(pos + 1) !== SECP256R1) {
            throw new constants_js_1.OcfHandshakeError('TV offered an unexpected ECDHE curve');
        }
        pos += 3;
        const pointLen = body[pos];
        const point = body.subarray(pos + 1, pos + 1 + pointLen);
        if (point.length === 0 || point[0] !== UNCOMPRESSED_POINT) {
            throw new constants_js_1.OcfHandshakeError('TV sent a non-uncompressed EC point');
        }
        return point;
    }
    async finish(serverPoint) {
        const ecdh = node_crypto_1.default.createECDH('prime256v1');
        ecdh.generateKeys();
        const ourPoint = ecdh.getPublicKey();
        const shared = ecdh.computeSecret(serverPoint);
        const premaster = Buffer.concat([vec16(shared), vec16(this.psk)]);
        this.masterSecret = prf(premaster, Buffer.from('master secret', 'ascii'), Buffer.concat([this.clientRandom, this.serverRandom]), MASTER_SECRET_LEN);
        this.deriveKeys();
        const ckeBody = Buffer.concat([vec16(this.identity), vec8(ourPoint)]);
        const cke = this.handshakeMsg(CLIENT_KEY_EXCHANGE, ckeBody);
        this.transcript.push(cke);
        const finished = this.handshakeMsg(FINISHED, this.verifyData(Buffer.from('client finished', 'ascii')));
        const r1 = this.record(HANDSHAKE, cke);
        const r2 = this.record(CHANGE_CIPHER_SPEC, Buffer.from([0x01]));
        this.sendEpoch = 1;
        const r3 = this.record(HANDSHAKE, finished);
        this.transcript.push(finished);
        this.flight = Buffer.concat([r1, r2, r3]);
        await this.sendRaw(this.flight);
        await this.awaitServerFinished();
        return deriveOwnerPsk(this.masterSecret, this.clientRandom, this.serverRandom, this.obtUuid, this.serverUuid);
    }
    async awaitServerFinished() {
        const expected = this.verifyData(Buffer.from('server finished', 'ascii'));
        for (let attempt = 0; attempt < HANDSHAKE_RETRIES; attempt++) {
            try {
                while (true) {
                    const [contentType, fragment] = await this.nextRecord(READ_TIMEOUT_MS);
                    if (contentType === ALERT) {
                        throw new constants_js_1.OcfHandshakeError('TV sent DTLS alert waiting for Finished');
                    }
                    if (contentType !== HANDSHAKE) {
                        continue;
                    }
                    for (const [msgType, , body] of this.handshakeMessages(fragment)) {
                        if (msgType === FINISHED) {
                            if (!body.equals(expected)) {
                                throw new constants_js_1.OcfHandshakeError('server Finished mismatch');
                            }
                            return;
                        }
                    }
                }
            }
            catch (err) {
                if (err instanceof DtlsTimeoutError) {
                    if (attempt + 1 < HANDSHAKE_RETRIES) {
                        await this.sendRaw(this.flight);
                    }
                    continue;
                }
                throw err;
            }
        }
        throw new constants_js_1.OcfHandshakeError('no server Finished from the TV');
    }
    clientHello(cookie) {
        const ciphers = Buffer.concat([uint16(CIPHER_ECDHE_PSK), uint16(RENEGOTIATION_SCSV)]);
        const body = Buffer.concat([
            DTLS_1_2,
            this.clientRandom,
            vec8(Buffer.alloc(0)),
            vec8(cookie),
            vec16(ciphers),
            vec8(Buffer.from([0x00])),
            vec16(this.extensions()),
        ]);
        const seq = cookie.length > 0 ? 1 : 0;
        const msg = this.framedHandshake(CLIENT_HELLO, body, seq);
        if (cookie.length > 0) {
            this.transcript.push(msg);
        }
        this.handshakeSeq = seq + 1;
        return msg;
    }
    extensions() {
        const groups = vec16(uint16(SECP256R1));
        const formats = vec8(Buffer.from([0x00]));
        return Buffer.concat([
            uint16(EXT_SUPPORTED_GROUPS),
            vec16(groups),
            uint16(EXT_EC_POINT_FORMATS),
            vec16(formats),
        ]);
    }
    handshakeMsg(msgType, body) {
        const msg = this.framedHandshake(msgType, body, this.handshakeSeq);
        this.handshakeSeq += 1;
        return msg;
    }
    framedHandshake(msgType, body, seq) {
        return Buffer.concat([
            Buffer.from([msgType]),
            uint24(body.length),
            uint16(seq),
            uint24(0),
            uint24(body.length),
            body,
        ]);
    }
    verifyData(label) {
        const digest = node_crypto_1.default.createHash('sha256').update(Buffer.concat(this.transcript)).digest();
        return prf(this.masterSecret, label, digest, VERIFY_DATA_LEN);
    }
    deriveKeys() {
        const block = prf(this.masterSecret, Buffer.from('key expansion', 'ascii'), Buffer.concat([this.serverRandom, this.clientRandom]), KEY_BLOCK_LEN);
        let pos = 0;
        this.clientMac = block.subarray(pos, (pos += MAC_KEY_LEN));
        this.serverMac = block.subarray(pos, (pos += MAC_KEY_LEN));
        this.clientKey = block.subarray(pos, (pos += ENC_KEY_LEN));
        this.serverKey = block.subarray(pos, pos + ENC_KEY_LEN);
    }
    record(contentType, fragment) {
        const epoch = this.sendEpoch;
        const seq = this.sendSeq[epoch];
        this.sendSeq[epoch] += 1;
        let payload = fragment;
        if (epoch >= 1 && contentType !== CHANGE_CIPHER_SPEC) {
            payload = this.encrypt(contentType, epoch, seq, fragment);
        }
        const header = Buffer.concat([
            Buffer.from([contentType]),
            DTLS_1_2,
            seqBytes(epoch, seq),
            uint16(payload.length),
        ]);
        return Buffer.concat([header, payload]);
    }
    computeMac(key, contentType, epoch, seq, content) {
        return hmacSha256(key, Buffer.concat([seqBytes(epoch, seq), Buffer.from([contentType]), DTLS_1_2, uint16(content.length), content]));
    }
    encrypt(contentType, epoch, seq, content) {
        const mac = this.computeMac(this.clientMac, contentType, epoch, seq, content);
        const plainNoPad = Buffer.concat([content, mac]);
        const pad = (BLOCK - ((plainNoPad.length + 1) % BLOCK)) % BLOCK;
        const padding = Buffer.alloc(pad + 1, pad);
        const plain = Buffer.concat([plainNoPad, padding]);
        const iv = node_crypto_1.default.randomBytes(EXPLICIT_IV);
        const cipher = node_crypto_1.default.createCipheriv('aes-128-cbc', this.clientKey, iv);
        cipher.setAutoPadding(false);
        return Buffer.concat([iv, cipher.update(plain), cipher.final()]);
    }
    decrypt(contentType, epoch, seq, fragment) {
        if (fragment.length < EXPLICIT_IV + BLOCK || (fragment.length - EXPLICIT_IV) % BLOCK !== 0) {
            throw new constants_js_1.OcfHandshakeError('invalid DTLS ciphertext length from the TV');
        }
        const iv = fragment.subarray(0, EXPLICIT_IV);
        const ciphertext = fragment.subarray(EXPLICIT_IV);
        const decipher = node_crypto_1.default.createDecipheriv('aes-128-cbc', this.serverKey, iv);
        decipher.setAutoPadding(false);
        const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        const pad = plain[plain.length - 1];
        const contentEnd = plain.length - (pad + 1) - MAC_LEN;
        if (contentEnd < 0) {
            throw new constants_js_1.OcfHandshakeError('bad record padding from the TV');
        }
        const content = plain.subarray(0, contentEnd);
        const mac = plain.subarray(contentEnd, contentEnd + MAC_LEN);
        const expected = this.computeMac(this.serverMac, contentType, epoch, seq, content);
        if (!mac.equals(expected)) {
            throw new constants_js_1.OcfHandshakeError('bad record MAC from the TV');
        }
        return content;
    }
    sendRaw(data) {
        if (!this.sock) {
            return Promise.reject(new constants_js_1.OcfHandshakeError('socket is not open'));
        }
        const sock = this.sock;
        return new Promise((resolve, reject) => {
            sock.send(data, 0, data.length, this.port, this.ip, (err) => {
                if (err) {
                    reject(err);
                }
                else {
                    resolve();
                }
            });
        });
    }
    async nextDatagram(timeoutMs) {
        if (this.datagramQueue.length > 0) {
            return this.datagramQueue.shift();
        }
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const idx = this.waiters.indexOf(waiter);
                if (idx >= 0) {
                    this.waiters.splice(idx, 1);
                }
                reject(new DtlsTimeoutError('DTLS read timeout'));
            }, timeoutMs);
            const waiter = {
                resolve: () => {
                    clearTimeout(timer);
                    resolve();
                },
                reject: (err) => {
                    clearTimeout(timer);
                    reject(err);
                },
            };
            this.waiters.push(waiter);
        });
        return this.datagramQueue.shift();
    }
    async nextRecord(timeoutMs) {
        while (this.records.length === 0) {
            const { data, address, port } = await this.nextDatagram(timeoutMs);
            if (address !== this.ip) {
                continue;
            }
            if (port !== this.port) {
                this.port = port;
            }
            let pos = 0;
            while (pos + RECORD_HEADER <= data.length) {
                const contentType = data[pos];
                const epoch = data.readUInt16BE(pos + 3);
                const seq = data.readUIntBE(pos + 5, 6);
                const length = data.readUInt16BE(pos + 11);
                let fragment = data.subarray(pos + RECORD_HEADER, pos + RECORD_HEADER + length);
                pos += RECORD_HEADER + length;
                if (epoch >= 1 && contentType !== CHANGE_CIPHER_SPEC && contentType !== ALERT) {
                    fragment = this.decrypt(contentType, epoch, seq, fragment);
                }
                this.records.push([contentType, fragment]);
            }
        }
        return this.records.shift();
    }
    async awaitHandshake(msgType) {
        try {
            while (true) {
                const [contentType, fragment] = await this.nextRecord(READ_TIMEOUT_MS);
                if (contentType === ALERT) {
                    throw new constants_js_1.OcfHandshakeError('TV sent DTLS alert during handshake');
                }
                if (contentType !== HANDSHAKE) {
                    continue;
                }
                for (const [found, , body] of this.handshakeMessages(fragment)) {
                    if (found === msgType) {
                        return body;
                    }
                }
            }
        }
        catch (err) {
            if (err instanceof DtlsTimeoutError) {
                return null;
            }
            throw err;
        }
    }
    handshakeMessages(fragment) {
        const out = [];
        let pos = 0;
        while (pos + HANDSHAKE_HEADER <= fragment.length) {
            const msgType = fragment[pos];
            const length = fragment.readUIntBE(pos + 1, 3);
            const fragOff = fragment.readUIntBE(pos + 6, 3);
            const fragLen = fragment.readUIntBE(pos + 9, 3);
            const start = pos + HANDSHAKE_HEADER;
            const body = fragment.subarray(start, start + fragLen);
            const raw = fragment.subarray(pos, start + fragLen);
            pos += HANDSHAKE_HEADER + fragLen;
            if (fragOff !== 0 || fragLen !== length) {
                throw new constants_js_1.OcfHandshakeError('fragmented handshake not supported');
            }
            out.push([msgType, raw, body]);
        }
        return out;
    }
    async send(datagram) {
        await this.sendRaw(this.record(APPLICATION_DATA, datagram));
    }
    async recv(timeoutMs = 1500) {
        while (true) {
            const [contentType, fragment] = await this.nextRecord(timeoutMs);
            if (contentType === APPLICATION_DATA) {
                return fragment;
            }
            if (contentType === ALERT) {
                throw new constants_js_1.OcfHandshakeError('TV closed the DTLS session');
            }
        }
    }
}
exports.DtlsPskClient = DtlsPskClient;
