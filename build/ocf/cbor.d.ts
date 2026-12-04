export declare class CborError extends Error {
    constructor(message: string);
}
/** Encode a JS value into CBOR bytes. */
export declare function dumps(value: unknown): Buffer;
/** Decode one CBOR value (trailing bytes ignored). */
export declare function loads(data: Buffer | Uint8Array): unknown;
