import { SamstreamConnectionError, SamstreamError } from '../tv/constants.js';
export declare const SDB_PORT = 26101;
export declare const SAMSTREAM_APP_ID = "SmStrm0001.Samstream";
export declare const NOTIFIER_APP_ID = "org.samstream.notifier";
export declare class SdbError extends SamstreamError {
    constructor(message: string);
}
export declare class SdbConnectionError extends SamstreamConnectionError {
    constructor(message: string);
}
export interface InstallResult {
    appId: string;
    lines: string[];
}
export declare function generateSdbKey(): string;
/** Pure-Node.js async client for Samsung's Smart Development Bridge (TCP 26101). */
export declare class SdbClient {
    private readonly host;
    private readonly port;
    private readonly keyPem;
    private readonly timeoutMs;
    private socket;
    private rxBuffer;
    private maxData;
    private streams;
    private nextId;
    private handshakeWaiter;
    private handshakeDone;
    constructor(host: string, keyPem: string, port?: number, timeoutMs?: number);
    connect(): Promise<void>;
    close(): void;
    private connectOnce;
    private drainFrames;
    private nextHandshakeFrame;
    private sendFrame;
    private openStream;
    private closeStream;
    private writeStream;
    private syncSend;
    shell(command: string): Promise<string>;
    capability(): Promise<Record<string, string>>;
    duid(): Promise<string>;
    push(data: Buffer, remotePath: string): Promise<void>;
    install(pkgBytes: Buffer, appId: string, deviceProfile?: Buffer, ext?: '.wgt' | '.tpk'): Promise<InstallResult>;
    uninstall(appId: string): Promise<string>;
}
