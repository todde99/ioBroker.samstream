export declare const GET = 1;
export declare const POST = 2;
export declare const PUT = 3;
export declare const DELETE = 4;
export declare const CREATED = 65;
export declare const VALID = 67;
export declare const CHANGED = 68;
export declare const CONTENT = 69;
export declare const BAD_REQUEST = 128;
export declare const UNAUTHORIZED = 129;
export declare const NOT_FOUND = 132;
export declare const CSM = 225;
export declare const PING = 226;
export declare const PONG = 227;
export declare const RELEASE = 228;
export declare const ABORT = 229;
export declare const OBSERVE = 6;
export declare const URI_PATH = 11;
export declare const CONTENT_FORMAT = 12;
export declare const URI_QUERY = 15;
export declare const ACCEPT = 17;
export declare const CSM_MAX_MESSAGE_SIZE = 2;
export declare const CBOR_FORMAT = 60;
export declare const MAX_FRAME: number;
export type CoapOption = [number, Buffer];
export declare class CoapError extends Error {
    constructor(message: string);
}
export declare function codeText(code: number): string;
export declare function isRequest(code: number): boolean;
export declare function isSuccess(code: number): boolean;
export interface CoapMessage {
    code: number;
    token: Buffer;
    options: CoapOption[];
    payload: Buffer;
}
export declare function messageValues(msg: CoapMessage, num: number): Buffer[];
export declare function messageHas(msg: CoapMessage, num: number): boolean;
export declare function messagePath(msg: CoapMessage): string;
export declare function uintBytes(value: number): Buffer;
export declare function pathOptions(href: string): CoapOption[];
export declare function encodeBody(options: CoapOption[], payload: Buffer): Buffer;
export declare function encodeMessage(msg: CoapMessage): Buffer;
export declare function parseBody(body: Buffer): [CoapOption[], Buffer];
export declare class FrameReader {
    private buffer;
    private readonly maxFrame;
    constructor(maxFrame?: number);
    feed(data: Buffer): CoapMessage[];
    private header;
    private take;
}
