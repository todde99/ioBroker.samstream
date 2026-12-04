import crypto from 'node:crypto';
import dgram from 'node:dgram';
import os from 'node:os';
import { OcfOnboardError, OcfTvOwnedError } from '../tv/constants.js';
import * as cbor from './cbor.js';
import {
    codeText,
    type CoapOption,
    encodeBody,
    GET,
    isSuccess,
    parseBody,
    POST,
    URI_PATH,
    URI_QUERY,
} from './coap-tcp.js';
import { DtlsPskClient, DtlsTimeoutError } from './dtls.js';

const CON = 0;
const ACK = 2;
const EMPTY = 0x00;
const CONTENT_FORMAT = 12;
const BLOCK2 = 23;
const APP_CBOR = 60;
const OXM_CBOR = 10000;
const CBOR_UINT16 = 0x19;

const PLAIN_PORT = 5683;
const MCAST = '224.0.1.187';
const PBKDF2_ITERS = 1000;
const OWNER_SESSION_SETTLE_MS = 2000;
const PIN_IDENTITY = Buffer.from('oic.sec.doxm.rdp', 'ascii');

const DOXM = '/oic/sec/doxm';
const PSTAT = '/oic/sec/pstat';
const CRED = '/oic/sec/cred';
const ACL = '/oic/sec/acl';
const RES = '/oic/res';
const PROVISIONING = '/sec/provisioninginfo';
const CLOUD_CONF = '/CoapCloudConfResURI';

const CLOUD_TARGETS = [
    '/sec/tv/contentinfo',
    '/sec/tv/inputsource',
    '/sec/tv/audio',
    '/sec/tv/switch/binary',
    '/sec/tv/channel',
    '/sec/tv/mode/picture',
    '/sec/tv/mode/sound',
    '/sec/tv/inputsourcelist',
    '/sec/tv/deviceinfo',
    '/sec/tv/mediaInput',
    '/sec/tv/thingstatus',
    '/sec/tv/contentinfo/thumbnail',
];
const PROV_PREFIX = 'x.com.samsung.provisioning.';
const PERM_CRUDN = 31;

export interface OnboardResult {
    deviceUuid: string;
    obtUuid: string;
    ownerPskHex: string;
    securePort: number;
}

function uuid16(uuidStr: string): Buffer {
    return Buffer.from(uuidStr.replace(/-/g, ''), 'hex');
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildCoap(
    code: number,
    token: Buffer,
    messageId: Buffer,
    msgType: number,
    href: string,
    payload: Buffer | null,
    query: string | null = null,
    block2: [number, number] | null = null,
    cfmt: number = APP_CBOR,
): Buffer {
    const options: CoapOption[] = [];
    for (const seg of href.replace(/^\/+|\/+$/g, '').split('/')) {
        if (seg) {
            options.push([URI_PATH, Buffer.from(seg, 'utf-8')]);
        }
    }
    if (payload !== null) {
        if (cfmt > 0xff) {
            const b = Buffer.allocUnsafe(2);
            b.writeUInt16BE(cfmt, 0);
            options.push([CONTENT_FORMAT, b]);
        } else {
            options.push([CONTENT_FORMAT, Buffer.from([cfmt])]);
        }
    }
    if (query) {
        for (const item of query.split('&')) {
            if (item) {
                options.push([URI_QUERY, Buffer.from(item, 'utf-8')]);
            }
        }
    }
    if (block2 !== null) {
        const [num, szx] = block2;
        const block = (num << 4) | szx;
        if (block > 0xff) {
            const b = Buffer.allocUnsafe(2);
            b.writeUInt16BE(block, 0);
            options.push([BLOCK2, b]);
        } else {
            options.push([BLOCK2, Buffer.from([block])]);
        }
    }
    const head = Buffer.from([(1 << 6) | ((msgType & 3) << 4) | (token.length & 0xf), code]);
    return Buffer.concat([head, messageId, token, encodeBody(options, payload ?? Buffer.alloc(0))]);
}

interface UdpReply {
    msgType: number;
    code: number;
    messageId: Buffer;
    token: Buffer;
    options: CoapOption[];
    payload: Buffer;
}

function parseCoap(data: Buffer): UdpReply {
    const tkl = data[0] & 0xf;
    const msgType = (data[0] >> 4) & 3;
    const [options, payload] = parseBody(data.subarray(4 + tkl));
    return {
        msgType,
        code: data[1],
        messageId: data.subarray(2, 4),
        token: data.subarray(4, 4 + tkl),
        options,
        payload,
    };
}

class SecureCoap {
    private readonly session: DtlsPskClient;
    private readonly timeoutMs: number;

    constructor(session: DtlsPskClient, timeoutMs = 6000) {
        this.session = session;
        this.timeoutMs = timeoutMs;
    }

    private async collect(packet: Buffer, token: Buffer): Promise<UdpReply | null> {
        await this.session.send(packet);
        const deadline = Date.now() + this.timeoutMs;
        while (Date.now() < deadline) {
            let datagram: Buffer;
            try {
                datagram = await this.session.recv(1500);
            } catch (err) {
                if (err instanceof DtlsTimeoutError) {
                    await this.session.send(packet);
                    continue;
                }
                throw err;
            }
            const reply = parseCoap(datagram);
            if (reply.code === EMPTY || !reply.token.equals(token)) {
                continue;
            }
            if (reply.msgType === CON) {
                await this.session.send(Buffer.concat([Buffer.from([0x60, 0x00]), reply.messageId]));
            }
            return reply;
        }
        return null;
    }

    async request(code: number, href: string, payload: Buffer | null = null, query: string | null = null): Promise<[string | null, unknown]> {
        const token = crypto.randomBytes(4);
        const chunks: Buffer[] = [];
        let num = 0;
        const szx = 6;
        let lastCode: number | null = null;
        while (true) {
            const packet = buildCoap(
                code,
                token,
                crypto.randomBytes(2),
                CON,
                href,
                payload,
                query,
                num > 0 ? [num, szx] : null,
            );
            const reply = await this.collect(packet, token);
            if (!reply) {
                if (chunks.length > 0) {
                    throw new OcfOnboardError(`timeout on ${href}`);
                }
                return [null, null];
            }
            lastCode = reply.code;
            chunks.push(reply.payload);
            const block2 = reply.options.filter(([n]) => n === BLOCK2).map(([, v]) => v);
            if (block2.length === 0) {
                break;
            }
            const val = block2[0].length === 0 ? 0 : block2[0].readUIntBE(0, block2[0].length);
            if (((val >> 3) & 1) === 0) {
                break;
            }
            num = (val >> 4) + 1;
        }
        const full = Buffer.concat(chunks);
        const data = full.length > 0 ? cbor.loads(full) : null;
        return [lastCode !== null ? codeText(lastCode) : null, data];
    }

    async get(href: string, query: string | null = null): Promise<unknown> {
        const [, data] = await this.request(GET, href, null, query);
        return data;
    }

    async post(href: string, body: unknown, query: string | null = null): Promise<string | null> {
        const [code] = await this.request(POST, href, cbor.dumps(body), query);
        return code;
    }
}

async function plainRequest(
    ip: string,
    href: string,
    code: number,
    payload: Buffer | null = null,
    timeoutMs = 4000,
): Promise<UdpReply | null> {
    const packet = buildCoap(code, Buffer.alloc(0), crypto.randomBytes(2), CON, href, payload, null, null, OXM_CBOR);
    const sock = dgram.createSocket('udp4');
    try {
        return await new Promise<UdpReply | null>((resolve) => {
            const timer = setTimeout(() => {
                resolve(null);
            }, timeoutMs);

            sock.on('message', (msg) => {
                let reply: UdpReply;
                try {
                    reply = parseCoap(Buffer.from(msg));
                } catch {
                    return;
                }
                if (reply.code === EMPTY) {
                    return; // Wait for the separate CoAP response
                }
                if (reply.msgType === CON) {
                    const ack = Buffer.concat([Buffer.from([0x60, 0x00]), reply.messageId]);
                    sock.send(ack, 0, ack.length, PLAIN_PORT, ip, () => undefined);
                }
                clearTimeout(timer);
                resolve(reply);
            });
            sock.on('error', () => {
                clearTimeout(timer);
                resolve(null);
            });
            sock.send(packet, 0, packet.length, PLAIN_PORT, ip, (err) => {
                if (err) {
                    clearTimeout(timer);
                    resolve(null);
                }
            });
        });
    } finally {
        sock.close();
    }
}

function scanSecurePort(buffer: Buffer): number | null {
    const needle = Buffer.from('\x64port', 'latin1');
    let pos = 0;
    while (true) {
        const found = buffer.indexOf(needle, pos);
        if (found < 0) {
            return null;
        }
        const start = found + 5;
        if (start + 2 < buffer.length && buffer[start] === CBOR_UINT16) {
            return buffer.readUInt16BE(start + 1);
        }
        pos = found + 1;
    }
}

async function discoverMulticast(ip: string): Promise<number | null> {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const packet = buildCoap(GET, crypto.randomBytes(4), crypto.randomBytes(2), 1, RES, null);
    try {
        await new Promise<void>((resolve, reject) => {
            sock.once('error', reject);
            sock.bind(0, () => {
                sock.off('error', reject);
                resolve();
            });
        });
        for (let i = 0; i < 4; i++) {
            const port = await new Promise<number | null>((resolve) => {
                const timer = setTimeout(() => {
                    sock.off('message', onMsg);
                    resolve(null);
                }, 3000);
                const onMsg = (msg: Buffer, rinfo: dgram.RemoteInfo): void => {
                    if (rinfo.address === ip) {
                        const p = scanSecurePort(msg);
                        if (p !== null) {
                            clearTimeout(timer);
                            sock.off('message', onMsg);
                            resolve(p);
                        }
                    }
                };
                sock.on('message', onMsg);
                sock.send(packet, 0, packet.length, PLAIN_PORT, MCAST, () => undefined);
            });
            if (port !== null) {
                return port;
            }
        }
        return null;
    } finally {
        sock.close();
    }
}

/** Discover the TV's OCF secure DTLS port and device UUID over plain CoAP. */
export async function discover(ip: string): Promise<{ securePort: number; deviceUuid: string }> {
    let port: number | null = null;
    for (let i = 0; i < 3; i++) {
        const res = await plainRequest(ip, RES, GET);
        port = res ? scanSecurePort(res.payload) : null;
        if (port !== null) {
            break;
        }
    }
    if (port === null) {
        port = await discoverMulticast(ip);
    }
    if (port === null) {
        throw new OcfOnboardError(`could not find ${ip}'s secure port; is the TV on and reachable?`);
    }
    const doxm = await plainRequest(ip, DOXM, GET);
    const body = doxm && doxm.payload.length > 0 ? cbor.loads(doxm.payload) : null;
    const deviceUuid = body && typeof body === 'object' ? (body as Record<string, unknown>).deviceuuid : null;
    if (typeof deviceUuid !== 'string' || !deviceUuid) {
        throw new OcfOnboardError(`could not read ${ip}'s device UUID`);
    }
    return { securePort: port, deviceUuid };
}

/** Ask the TV to display its Random-PIN (plain CoAP `oxmsel=1`). */
export async function triggerPin(ip: string): Promise<void> {
    const payload = cbor.dumps({ oxmsel: 1 });
    let lastCode: number | null = null;
    for (let i = 0; i < 3; i++) {
        const reply = await plainRequest(ip, DOXM, POST, payload);
        if (reply) {
            if (isSuccess(reply.code)) {
                return;
            }
            lastCode = reply.code;
        }
    }
    const doxm = await plainRequest(ip, DOXM, GET);
    const body = doxm && doxm.payload.length > 0 ? cbor.loads(doxm.payload) : null;
    if (body && typeof body === 'object' && (body as Record<string, unknown>).owned === true) {
        throw new OcfTvOwnedError('the TV already has an owner (SmartThings); remove it there first');
    }
    const detail = lastCode !== null ? ` (CoAP ${codeText(lastCode)})` : ' (no reply)';
    throw new OcfOnboardError(`the TV did not accept the PIN request${detail}; wake it and try again`);
}

async function openSecure(
    ip: string,
    port: number,
    identity: Buffer,
    psk: Buffer,
    obt?: Buffer,
    server?: Buffer,
): Promise<{ session: DtlsPskClient; coap: SecureCoap; ownerPsk: Buffer }> {
    const session = new DtlsPskClient(ip, port, identity, psk, { obtUuid: obt, serverUuid: server });
    await session.connect();
    const ownerPsk = await session.handshake();
    return { session, coap: new SecureCoap(session), ownerPsk };
}

/** Own the TV with `pin` and point it at our local OCF cloud `cis`. */
export async function onboardTv(
    ip: string,
    pin: string,
    options: {
        obtUuid: string;
        caDer: Buffer;
        cloudUuid: string;
        cis: string;
        accessToken: string;
        deviceUuid?: string;
        securePort?: number;
    },
): Promise<OnboardResult> {
    let securePort = options.securePort;
    let deviceUuid = options.deviceUuid;
    if (!securePort || !deviceUuid) {
        const found = await discover(ip);
        securePort = securePort ?? found.securePort;
        deviceUuid = deviceUuid ?? found.deviceUuid;
    }

    const pinPsk = crypto.pbkdf2Sync(Buffer.from(pin, 'ascii'), uuid16(deviceUuid), PBKDF2_ITERS, 16, 'sha256');
    const pinConn = await openSecure(ip, securePort, PIN_IDENTITY, pinPsk, uuid16(options.obtUuid), uuid16(deviceUuid));
    let ownerPsk: Buffer;
    try {
        const steps: Array<[string, unknown]> = [
            [PSTAT, { om: 4 }],
            [DOXM, { devowneruuid: options.obtUuid }],
            [DOXM, { rowneruuid: options.obtUuid }],
            [PSTAT, { rowneruuid: options.obtUuid }],
            [
                CRED,
                {
                    creds: [
                        {
                            credtype: 1,
                            subjectuuid: options.obtUuid,
                            privatedata: {
                                encoding: 'oic.sec.encoding.raw',
                                data: Buffer.alloc(0),
                            },
                        },
                    ],
                    rowneruuid: options.obtUuid,
                },
            ],
            [DOXM, { owned: true }],
        ];
        for (const [href, body] of steps) {
            const code = await pinConn.coap.post(href, body);
            if (code === null) {
                throw new OcfOnboardError(`ownership step ${href} got no response`);
            }
        }
        ownerPsk = pinConn.ownerPsk;
    } finally {
        pinConn.session.close();
    }

    await sleep(OWNER_SESSION_SETTLE_MS);

    const ownerConn = await openSecure(ip, securePort, uuid16(options.obtUuid), ownerPsk);
    try {
        await ownerConn.coap.post(ACL, {
            aclist: {
                aces: [
                    {
                        subjectuuid: options.obtUuid,
                        resources: [{ href: '*' }],
                        permission: PERM_CRUDN,
                    },
                ],
            },
            rowneruuid: options.obtUuid,
        });
        await ownerConn.coap.post(PSTAT, { tm: 0 });
        await ownerConn.coap.post(PSTAT, { cm: 0 });
        await ownerConn.coap.post(CRED, {
            creds: [
                {
                    credtype: 8,
                    subjectuuid: deviceUuid,
                    credusage: 'trust_ca',
                    optionaldata: {
                        encoding: 'oic.sec.encoding.der',
                        data: options.caDer,
                        revstat: false,
                    },
                },
            ],
            rowneruuid: options.obtUuid,
        });

        const acl = await ownerConn.coap.get(ACL);
        const existing =
            acl && typeof acl === 'object' && (acl as Record<string, unknown>).aclist
                ? ((acl as { aclist?: { aces?: Array<Record<string, unknown>> } }).aclist?.aces ?? [])
                : [];
        const aces = existing.filter((ace) => ace.subjectuuid !== options.cloudUuid);
        aces.push({
            subjectuuid: options.cloudUuid,
            resources: [...CLOUD_TARGETS.map((href) => ({ href })), { href: '*' }],
            permission: PERM_CRUDN,
        });
        await ownerConn.coap.post(ACL, { aclist: { aces }, rowneruuid: options.obtUuid }, 'if=oic.if.baseline');

        const conf = {
            apn: 'samstream',
            cis: options.cis,
            at: options.accessToken,
            'x.com.samsung.clientid': 'samstream',
            'x.com.samsung.uid': 'samstream',
            'x.com.samsung.refreshtoken': options.accessToken,
            'x.com.samsung.iatt': 1,
        };
        let stored = false;
        for (let attempt = 0; attempt < 3; attempt++) {
            const sessionId = `samstream${String(Math.floor(Date.now() / 100) % 1000000).padStart(6, '0')}`;
            await ownerConn.coap.post(PROVISIONING, { [`${PROV_PREFIX}sessionid`]: sessionId }, 'if=oic.if.a');
            await ownerConn.coap.post(
                PROVISIONING,
                { [`${PROV_PREFIX}tncagreed`]: true, [`${PROV_PREFIX}sessionid`]: sessionId },
                'if=oic.if.a',
            );
            await ownerConn.coap.post(CLOUD_CONF, conf);
            await sleep(1000);
            const current = await ownerConn.coap.get(CLOUD_CONF);
            if (current && typeof current === 'object' && (current as Record<string, unknown>).cis === options.cis) {
                stored = true;
                break;
            }
        }
        if (!stored) {
            throw new OcfOnboardError('the TV did not store the cloud address (cis); retry after re-provisioning');
        }
    } finally {
        ownerConn.session.close();
    }

    return {
        deviceUuid,
        obtUuid: options.obtUuid,
        ownerPskHex: ownerPsk.toString('hex'),
        securePort,
    };
}

/** Release the TV back to SmartThings (`POST /oic/sec/pstat {cm:1}`). */
export async function releaseTv(
    ip: string,
    obtUuid: string,
    ownerPskHex: string,
    securePort?: number,
): Promise<void> {
    let port = securePort;
    let session: DtlsPskClient;
    let coap: SecureCoap;
    try {
        if (!port) {
            port = (await discover(ip)).securePort;
        }
        const opened = await openSecure(ip, port, uuid16(obtUuid), Buffer.from(ownerPskHex, 'hex'));
        session = opened.session;
        coap = opened.coap;
    } catch (err) {
        const doxm = await plainRequest(ip, DOXM, GET);
        const body = doxm && doxm.payload.length > 0 ? cbor.loads(doxm.payload) : null;
        if (body && typeof body === 'object' && (body as Record<string, unknown>).owned === false) {
            return;
        }
        throw new OcfOnboardError(`could not release ${ip}: ${String(err)}`);
    }
    try {
        await coap.post(PSTAT, { cm: 1 });
    } finally {
        session.close();
    }
}

/** Detect the LAN IP that routes to `tvIp` (falls back to first non-internal IPv4). */
export async function detectLocalIp(tvIp?: string): Promise<string | null> {
    if (tvIp) {
        const sock = dgram.createSocket('udp4');
        try {
            const routed = await new Promise<string | null>((resolve) => {
                sock.once('error', () => resolve(null));
                sock.connect(PLAIN_PORT, tvIp, () => {
                    try {
                        resolve(sock.address().address || null);
                    } catch {
                        resolve(null);
                    }
                });
            });
            if (routed) {
                return routed;
            }
        } finally {
            try {
                sock.close();
            } catch {
                // ignore
            }
        }
    }
    const nets = os.networkInterfaces();
    for (const ifaces of Object.values(nets)) {
        if (!ifaces) {
            continue;
        }
        for (const iface of ifaces) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return null;
}
