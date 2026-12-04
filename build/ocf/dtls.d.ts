export declare function prf(secret: Buffer, label: Buffer, seed: Buffer, length: number): Buffer;
export declare function deriveOwnerPsk(masterSecret: Buffer, clientRandom: Buffer, serverRandom: Buffer, obtUuid: Buffer, serverUuid: Buffer): Buffer;
declare class DtlsTimeoutError extends Error {
}
/** Async DTLS 1.2 ECDHE-PSK (0xC037) client over UDP. */
export declare class DtlsPskClient {
    private readonly ip;
    private port;
    private readonly identity;
    private readonly psk;
    private readonly obtUuid;
    private readonly serverUuid;
    private sock;
    private datagramQueue;
    private waiters;
    private records;
    private clientRandom;
    private serverRandom;
    private serverPoint;
    private masterSecret;
    private handshakeSeq;
    private transcript;
    private flight;
    private sendEpoch;
    private sendSeq;
    private clientMac;
    private serverMac;
    private clientKey;
    private serverKey;
    constructor(ip: string, port: number, identity: Buffer, psk: Buffer, options?: {
        obtUuid?: Buffer;
        serverUuid?: Buffer;
    });
    connect(): Promise<void>;
    close(): void;
    handshake(): Promise<Buffer>;
    private exchangeHello;
    private sendSecondHello;
    private readServerFlight;
    private drainServerHello;
    private consumeHello;
    private extractServerEcdhPoint;
    private finish;
    private awaitServerFinished;
    private clientHello;
    private extensions;
    private handshakeMsg;
    private framedHandshake;
    private verifyData;
    private deriveKeys;
    private record;
    private computeMac;
    private encrypt;
    private decrypt;
    private sendRaw;
    private nextDatagram;
    private nextRecord;
    private awaitHandshake;
    private handshakeMessages;
    send(datagram: Buffer): Promise<void>;
    recv(timeoutMs?: number): Promise<Buffer>;
}
export { DtlsTimeoutError };
