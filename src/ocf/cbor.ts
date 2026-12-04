const UINT = 0;
const NINT = 1;
const BYTES = 2;
const TEXT = 3;
const ARRAY = 4;
const MAP = 5;
const SIMPLE = 7;

const INDEFINITE = 31;
const BREAK = 0xff;
const FALSE = 20;
const TRUE = 21;
const NULL = 22;
const UNDEFINED = 23;
const HALF = 25;
const SINGLE = 26;
const DOUBLE = 27;

const ONE_BYTE = 24;
const TWO_BYTES = 25;
const FOUR_BYTES = 26;
const EIGHT_BYTES = 27;
const TINY = 24;
const U8 = 0x100;
const U16 = 0x10000;
const U32 = 0x100000000;
const MAX_DEPTH = 32;

export class CborError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CborError';
    }
}

function head(major: number, value: number): Buffer {
    if (value < TINY) {
        return Buffer.from([(major << 5) | value]);
    }
    if (value < U8) {
        return Buffer.from([(major << 5) | ONE_BYTE, value]);
    }
    if (value < U16) {
        const b = Buffer.allocUnsafe(3);
        b[0] = (major << 5) | TWO_BYTES;
        b.writeUInt16BE(value, 1);
        return b;
    }
    if (value < U32) {
        const b = Buffer.allocUnsafe(5);
        b[0] = (major << 5) | FOUR_BYTES;
        b.writeUInt32BE(value, 1);
        return b;
    }
    const b = Buffer.allocUnsafe(9);
    b[0] = (major << 5) | EIGHT_BYTES;
    b.writeBigUInt64BE(BigInt(value), 1);
    return b;
}

/** Encode a JS value into CBOR bytes. */
export function dumps(value: unknown): Buffer {
    if (value === true) {
        return Buffer.from([0xf5]);
    }
    if (value === false) {
        return Buffer.from([0xf4]);
    }
    if (value === null || value === undefined) {
        return Buffer.from([0xf6]);
    }
    if (typeof value === 'number') {
        if (Number.isInteger(value)) {
            return value >= 0 ? head(UINT, value) : head(NINT, -1 - value);
        }
        const b = Buffer.allocUnsafe(9);
        b[0] = 0xfb;
        b.writeDoubleBE(value, 1);
        return b;
    }
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
        return Buffer.concat([head(BYTES, buf.length), buf]);
    }
    if (typeof value === 'string') {
        const raw = Buffer.from(value, 'utf-8');
        return Buffer.concat([head(TEXT, raw.length), raw]);
    }
    if (Array.isArray(value)) {
        const parts: Buffer[] = [head(ARRAY, value.length)];
        for (const item of value) {
            parts.push(dumps(item));
        }
        return Buffer.concat(parts);
    }
    if (typeof value === 'object') {
        const entries = Object.entries(value as Record<string, unknown>);
        const parts: Buffer[] = [head(MAP, entries.length)];
        for (const [k, v] of entries) {
            parts.push(dumps(k), dumps(v));
        }
        return Buffer.concat(parts);
    }
    throw new CborError(`cannot encode ${typeof value} as CBOR`);
}

/** Decode one CBOR value (trailing bytes ignored). */
export function loads(data: Buffer | Uint8Array): unknown {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    try {
        const [value] = decodeAt(buf, 0, 0);
        return value;
    } catch (err) {
        if (err instanceof CborError) {
            throw err;
        }
        throw new CborError(`truncated or malformed CBOR: ${String(err)}`);
    }
}

function readArgument(data: Buffer, pos: number, info: number): [number, number] {
    if (info < TINY) {
        return [info, pos];
    }
    if (info === ONE_BYTE) {
        if (pos + 1 > data.length) {
            throw new CborError('truncated uint8');
        }
        return [data[pos], pos + 1];
    }
    if (info === TWO_BYTES) {
        if (pos + 2 > data.length) {
            throw new CborError('truncated uint16');
        }
        return [data.readUInt16BE(pos), pos + 2];
    }
    if (info === FOUR_BYTES) {
        if (pos + 4 > data.length) {
            throw new CborError('truncated uint32');
        }
        return [data.readUInt32BE(pos), pos + 4];
    }
    if (info === EIGHT_BYTES) {
        if (pos + 8 > data.length) {
            throw new CborError('truncated uint64');
        }
        return [Number(data.readBigUInt64BE(pos)), pos + 8];
    }
    throw new CborError(`unsupported CBOR additional info ${info}`);
}

function decodeHalf(h: number): number {
    const s = (h & 0x8000) >> 15;
    const e = (h & 0x7c00) >> 10;
    const f = h & 0x03ff;
    if (e === 0) {
        return (s ? -1 : 1) * Math.pow(2, -14) * (f / Math.pow(2, 10));
    }
    if (e === 0x1f) {
        return f ? Number.NaN : (s ? -1 : 1) * Number.POSITIVE_INFINITY;
    }
    return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / Math.pow(2, 10));
}

function decodeSimple(data: Buffer, pos: number, info: number): [unknown, number] {
    if (info === FALSE) {
        return [false, pos];
    }
    if (info === TRUE) {
        return [true, pos];
    }
    if (info === NULL || info === UNDEFINED) {
        return [null, pos];
    }
    if (info === HALF) {
        if (pos + 2 > data.length) {
            throw new CborError('truncated float16');
        }
        return [decodeHalf(data.readUInt16BE(pos)), pos + 2];
    }
    if (info === SINGLE) {
        if (pos + 4 > data.length) {
            throw new CborError('truncated float32');
        }
        return [data.readFloatBE(pos), pos + 4];
    }
    if (info === DOUBLE) {
        if (pos + 8 > data.length) {
            throw new CborError('truncated float64');
        }
        return [data.readDoubleBE(pos), pos + 8];
    }
    throw new CborError(`unsupported CBOR simple value ${info}`);
}

function decodeIndefinite(data: Buffer, pos: number, major: number, depth: number): [unknown, number] {
    if (major === ARRAY) {
        const items: unknown[] = [];
        while (data[pos] !== BREAK) {
            if (pos >= data.length) {
                throw new CborError('unterminated indefinite array');
            }
            const [item, nextPos] = decodeAt(data, pos, depth + 1);
            items.push(item);
            pos = nextPos;
        }
        return [items, pos + 1];
    }
    if (major === MAP) {
        const mapping: Record<string, unknown> = {};
        while (data[pos] !== BREAK) {
            if (pos >= data.length) {
                throw new CborError('unterminated indefinite map');
            }
            const [key, p1] = decodeAt(data, pos, depth + 1);
            const [val, p2] = decodeAt(data, p1, depth + 1);
            mapping[String(key)] = val;
            pos = p2;
        }
        return [mapping, pos + 1];
    }
    if (major === BYTES || major === TEXT) {
        const chunks: Buffer[] = [];
        while (data[pos] !== BREAK) {
            if (pos >= data.length) {
                throw new CborError('unterminated indefinite string/bytes');
            }
            const [chunk, nextPos] = decodeAt(data, pos, depth + 1);
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf-8'));
            pos = nextPos;
        }
        const joined = Buffer.concat(chunks);
        return [major === TEXT ? joined.toString('utf-8') : joined, pos + 1];
    }
    throw new CborError(`indefinite length not allowed for major type ${major}`);
}

function decodeAt(data: Buffer, pos: number, depth: number): [unknown, number] {
    if (depth > MAX_DEPTH) {
        throw new CborError('CBOR nested too deeply');
    }
    if (pos >= data.length) {
        throw new CborError('unexpected end of CBOR');
    }
    const initial = data[pos];
    const major = initial >> 5;
    const info = initial & 0x1f;
    pos += 1;

    if (major === SIMPLE) {
        return decodeSimple(data, pos, info);
    }
    if (info === INDEFINITE) {
        return decodeIndefinite(data, pos, major, depth);
    }

    const [value, nextPos] = readArgument(data, pos, info);
    pos = nextPos;

    if (major === UINT) {
        return [value, pos];
    }
    if (major === NINT) {
        return [-1 - value, pos];
    }
    if (major === BYTES || major === TEXT) {
        if (pos + value > data.length) {
            throw new CborError('truncated bytes/text');
        }
        const raw = data.subarray(pos, pos + value);
        return [major === TEXT ? raw.toString('utf-8') : Buffer.from(raw), pos + value];
    }
    if (major === ARRAY) {
        const items: unknown[] = [];
        for (let i = 0; i < value; i++) {
            const [item, p] = decodeAt(data, pos, depth + 1);
            items.push(item);
            pos = p;
        }
        return [items, pos];
    }
    if (major === MAP) {
        const mapping: Record<string, unknown> = {};
        for (let i = 0; i < value; i++) {
            const [key, p1] = decodeAt(data, pos, depth + 1);
            const [val, p2] = decodeAt(data, p1, depth + 1);
            mapping[String(key)] = val;
            pos = p2;
        }
        return [mapping, pos];
    }
    // Tag (major 6)
    return decodeAt(data, pos, depth + 1);
}
