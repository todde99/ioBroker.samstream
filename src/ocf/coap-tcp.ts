export const GET = 0x01;
export const POST = 0x02;
export const PUT = 0x03;
export const DELETE = 0x04;

export const CREATED = 0x41;
export const VALID = 0x43;
export const CHANGED = 0x44;
export const CONTENT = 0x45;

export const BAD_REQUEST = 0x80;
export const UNAUTHORIZED = 0x81;
export const NOT_FOUND = 0x84;

export const CSM = 0xe1;
export const PING = 0xe2;
export const PONG = 0xe3;
export const RELEASE = 0xe4;
export const ABORT = 0xe5;

export const OBSERVE = 6;
export const URI_PATH = 11;
export const CONTENT_FORMAT = 12;
export const URI_QUERY = 15;
export const ACCEPT = 17;
export const CSM_MAX_MESSAGE_SIZE = 2;
export const CBOR_FORMAT = 60;

export const MAX_FRAME = 1 << 20;
const MAX_TOKEN = 8;
const EXT1 = 13;
const EXT2 = 14;
const EXT4 = 15;
const BASE1 = 13;
const BASE2 = 269;
const BASE4 = 65805;
const PAYLOAD_MARKER = 0xff;

export type CoapOption = [number, Buffer];

export class CoapError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CoapError';
    }
}

export function codeText(code: number): string {
    return `${code >> 5}.${String(code & 0x1f).padStart(2, '0')}`;
}

export function isRequest(code: number): boolean {
    return code > 0 && code < 0x20;
}

export function isSuccess(code: number): boolean {
    return code >> 5 === 2;
}

export interface CoapMessage {
    code: number;
    token: Buffer;
    options: CoapOption[];
    payload: Buffer;
}

export function messageValues(msg: CoapMessage, num: number): Buffer[] {
    return msg.options.filter(([n]) => n === num).map(([, v]) => v);
}

export function messageHas(msg: CoapMessage, num: number): boolean {
    return msg.options.some(([n]) => n === num);
}

export function messagePath(msg: CoapMessage): string {
    return '/' + messageValues(msg, URI_PATH).map((s) => s.toString('utf-8')).join('/');
}

export function uintBytes(value: number): Buffer {
    if (value === 0) {
        return Buffer.alloc(0);
    }
    const bytes: number[] = [];
    let v = value;
    while (v > 0) {
        bytes.unshift(v & 0xff);
        v >>>= 8;
    }
    return Buffer.from(bytes);
}

export function pathOptions(href: string): CoapOption[] {
    const qIdx = href.indexOf('?');
    const path = qIdx >= 0 ? href.slice(0, qIdx) : href;
    const query = qIdx >= 0 ? href.slice(qIdx + 1) : '';
    const out: CoapOption[] = [];
    for (const seg of path.split('/')) {
        if (seg) {
            out.push([URI_PATH, Buffer.from(seg, 'utf-8')]);
        }
    }
    for (const item of query.split('&')) {
        if (item) {
            out.push([URI_QUERY, Buffer.from(item, 'utf-8')]);
        }
    }
    return out;
}

function encodeNibble(value: number): [number, Buffer] {
    if (value < BASE1) {
        return [value, Buffer.alloc(0)];
    }
    if (value < BASE2) {
        return [EXT1, Buffer.from([value - BASE1])];
    }
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(value - BASE2, 0);
    return [EXT2, b];
}

export function encodeBody(options: CoapOption[], payload: Buffer): Buffer {
    const sorted = [...options].sort((a, b) => a[0] - b[0]);
    const parts: Buffer[] = [];
    let last = 0;
    for (const [num, val] of sorted) {
        const [delta, deltaExt] = encodeNibble(num - last);
        const [len, lenExt] = encodeNibble(val.length);
        parts.push(Buffer.from([(delta << 4) | len]), deltaExt, lenExt, val);
        last = num;
    }
    if (payload.length > 0) {
        parts.push(Buffer.from([PAYLOAD_MARKER]), payload);
    }
    return Buffer.concat(parts);
}

export function encodeMessage(msg: CoapMessage): Buffer {
    if (msg.token.length > MAX_TOKEN) {
        throw new CoapError('token longer than 8 bytes');
    }
    const body = encodeBody(msg.options, msg.payload);
    const size = body.length;
    const tkl = msg.token.length;
    let head: Buffer;
    if (size < BASE1) {
        head = Buffer.from([(size << 4) | tkl]);
    } else if (size < BASE2) {
        head = Buffer.from([(EXT1 << 4) | tkl, size - BASE1]);
    } else if (size < BASE4) {
        head = Buffer.allocUnsafe(3);
        head[0] = (EXT2 << 4) | tkl;
        head.writeUInt16BE(size - BASE2, 1);
    } else {
        head = Buffer.allocUnsafe(5);
        head[0] = (EXT4 << 4) | tkl;
        head.writeUInt32BE(size - BASE4, 1);
    }
    return Buffer.concat([head, Buffer.from([msg.code]), msg.token, body]);
}

function readOptionField(body: Buffer, pos: number, nibble: number): [number, number] {
    if (nibble < EXT1) {
        return [nibble, pos];
    }
    if (nibble === EXT1) {
        if (pos >= body.length) {
            throw new CoapError('truncated option');
        }
        return [body[pos] + BASE1, pos + 1];
    }
    if (nibble === EXT2) {
        if (pos + 2 > body.length) {
            throw new CoapError('truncated option');
        }
        return [body.readUInt16BE(pos) + BASE2, pos + 2];
    }
    throw new CoapError('reserved option nibble 15');
}

export function parseBody(body: Buffer): [CoapOption[], Buffer] {
    const options: CoapOption[] = [];
    let pos = 0;
    let num = 0;
    while (pos < body.length) {
        if (body[pos] === PAYLOAD_MARKER) {
            return [options, body.subarray(pos + 1)];
        }
        const deltaNibble = body[pos] >> 4;
        const lenNibble = body[pos] & 0x0f;
        const [delta, p1] = readOptionField(body, pos + 1, deltaNibble);
        const [len, p2] = readOptionField(body, p1, lenNibble);
        if (p2 + len > body.length) {
            throw new CoapError('option runs past the frame');
        }
        num += delta;
        options.push([num, Buffer.from(body.subarray(p2, p2 + len))]);
        pos = p2 + len;
    }
    return [options, Buffer.alloc(0)];
}

export class FrameReader {
    private buffer: Buffer = Buffer.alloc(0);
    private readonly maxFrame: number;

    constructor(maxFrame: number = MAX_FRAME) {
        this.maxFrame = maxFrame;
    }

    feed(data: Buffer): CoapMessage[] {
        this.buffer = this.buffer.length === 0 ? Buffer.from(data) : Buffer.concat([this.buffer, data]);
        const out: CoapMessage[] = [];
        let msg = this.take();
        while (msg !== null) {
            out.push(msg);
            msg = this.take();
        }
        return out;
    }

    private header(): [number, number] | null {
        const buf = this.buffer;
        const nibble = buf[0] >> 4;
        if (nibble < EXT1) {
            return [1, nibble];
        }
        if (nibble === EXT1) {
            return buf.length < 2 ? null : [2, buf[1] + BASE1];
        }
        if (nibble === EXT2) {
            return buf.length < 3 ? null : [3, buf.readUInt16BE(1) + BASE2];
        }
        return buf.length < 5 ? null : [5, buf.readUInt32BE(1) + BASE4];
    }

    private take(): CoapMessage | null {
        const buf = this.buffer;
        if (buf.length === 0) {
            return null;
        }
        const hdr = this.header();
        if (!hdr) {
            return null;
        }
        const [head, size] = hdr;
        const tkl = buf[0] & 0x0f;
        if (tkl > MAX_TOKEN) {
            throw new CoapError('token length over 8');
        }
        const total = head + 1 + tkl + size;
        if (total > this.maxFrame) {
            throw new CoapError(`frame of ${total} bytes is over the limit`);
        }
        if (buf.length < total) {
            return null;
        }
        const code = buf[head];
        const token = Buffer.from(buf.subarray(head + 1, head + 1 + tkl));
        const [options, payload] = parseBody(buf.subarray(head + 1 + tkl, total));
        this.buffer = Buffer.from(buf.subarray(total));
        return { code, token, options, payload };
    }
}
