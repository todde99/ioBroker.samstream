"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FrameReader = exports.CoapError = exports.MAX_FRAME = exports.CBOR_FORMAT = exports.CSM_MAX_MESSAGE_SIZE = exports.ACCEPT = exports.URI_QUERY = exports.CONTENT_FORMAT = exports.URI_PATH = exports.OBSERVE = exports.ABORT = exports.RELEASE = exports.PONG = exports.PING = exports.CSM = exports.NOT_FOUND = exports.UNAUTHORIZED = exports.BAD_REQUEST = exports.CONTENT = exports.CHANGED = exports.VALID = exports.CREATED = exports.DELETE = exports.PUT = exports.POST = exports.GET = void 0;
exports.codeText = codeText;
exports.isRequest = isRequest;
exports.isSuccess = isSuccess;
exports.messageValues = messageValues;
exports.messageHas = messageHas;
exports.messagePath = messagePath;
exports.uintBytes = uintBytes;
exports.pathOptions = pathOptions;
exports.encodeBody = encodeBody;
exports.encodeMessage = encodeMessage;
exports.parseBody = parseBody;
exports.GET = 0x01;
exports.POST = 0x02;
exports.PUT = 0x03;
exports.DELETE = 0x04;
exports.CREATED = 0x41;
exports.VALID = 0x43;
exports.CHANGED = 0x44;
exports.CONTENT = 0x45;
exports.BAD_REQUEST = 0x80;
exports.UNAUTHORIZED = 0x81;
exports.NOT_FOUND = 0x84;
exports.CSM = 0xe1;
exports.PING = 0xe2;
exports.PONG = 0xe3;
exports.RELEASE = 0xe4;
exports.ABORT = 0xe5;
exports.OBSERVE = 6;
exports.URI_PATH = 11;
exports.CONTENT_FORMAT = 12;
exports.URI_QUERY = 15;
exports.ACCEPT = 17;
exports.CSM_MAX_MESSAGE_SIZE = 2;
exports.CBOR_FORMAT = 60;
exports.MAX_FRAME = 1 << 20;
const MAX_TOKEN = 8;
const EXT1 = 13;
const EXT2 = 14;
const EXT4 = 15;
const BASE1 = 13;
const BASE2 = 269;
const BASE4 = 65805;
const PAYLOAD_MARKER = 0xff;
class CoapError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CoapError';
    }
}
exports.CoapError = CoapError;
function codeText(code) {
    return `${code >> 5}.${String(code & 0x1f).padStart(2, '0')}`;
}
function isRequest(code) {
    return code > 0 && code < 0x20;
}
function isSuccess(code) {
    return code >> 5 === 2;
}
function messageValues(msg, num) {
    return msg.options.filter(([n]) => n === num).map(([, v]) => v);
}
function messageHas(msg, num) {
    return msg.options.some(([n]) => n === num);
}
function messagePath(msg) {
    return '/' + messageValues(msg, exports.URI_PATH).map((s) => s.toString('utf-8')).join('/');
}
function uintBytes(value) {
    if (value === 0) {
        return Buffer.alloc(0);
    }
    const bytes = [];
    let v = value;
    while (v > 0) {
        bytes.unshift(v & 0xff);
        v >>>= 8;
    }
    return Buffer.from(bytes);
}
function pathOptions(href) {
    const qIdx = href.indexOf('?');
    const path = qIdx >= 0 ? href.slice(0, qIdx) : href;
    const query = qIdx >= 0 ? href.slice(qIdx + 1) : '';
    const out = [];
    for (const seg of path.split('/')) {
        if (seg) {
            out.push([exports.URI_PATH, Buffer.from(seg, 'utf-8')]);
        }
    }
    for (const item of query.split('&')) {
        if (item) {
            out.push([exports.URI_QUERY, Buffer.from(item, 'utf-8')]);
        }
    }
    return out;
}
function encodeNibble(value) {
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
function encodeBody(options, payload) {
    const sorted = [...options].sort((a, b) => a[0] - b[0]);
    const parts = [];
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
function encodeMessage(msg) {
    if (msg.token.length > MAX_TOKEN) {
        throw new CoapError('token longer than 8 bytes');
    }
    const body = encodeBody(msg.options, msg.payload);
    const size = body.length;
    const tkl = msg.token.length;
    let head;
    if (size < BASE1) {
        head = Buffer.from([(size << 4) | tkl]);
    }
    else if (size < BASE2) {
        head = Buffer.from([(EXT1 << 4) | tkl, size - BASE1]);
    }
    else if (size < BASE4) {
        head = Buffer.allocUnsafe(3);
        head[0] = (EXT2 << 4) | tkl;
        head.writeUInt16BE(size - BASE2, 1);
    }
    else {
        head = Buffer.allocUnsafe(5);
        head[0] = (EXT4 << 4) | tkl;
        head.writeUInt32BE(size - BASE4, 1);
    }
    return Buffer.concat([head, Buffer.from([msg.code]), msg.token, body]);
}
function readOptionField(body, pos, nibble) {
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
function parseBody(body) {
    const options = [];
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
class FrameReader {
    buffer = Buffer.alloc(0);
    maxFrame;
    constructor(maxFrame = exports.MAX_FRAME) {
        this.maxFrame = maxFrame;
    }
    feed(data) {
        this.buffer = this.buffer.length === 0 ? Buffer.from(data) : Buffer.concat([this.buffer, data]);
        const out = [];
        let msg = this.take();
        while (msg !== null) {
            out.push(msg);
            msg = this.take();
        }
        return out;
    }
    header() {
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
    take() {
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
exports.FrameReader = FrameReader;
