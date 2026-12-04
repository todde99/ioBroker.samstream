export declare const WS_PORT_SECURE = 8002;
export declare const REST_PORT = 8001;
export declare const UPNP_PORT = 9197;
export declare const DIAL_PORT = 8080;
export declare const DEFAULT_CLIENT_NAME = "ioBroker Samstream";
export declare const YOUTUBE_APP_ID = "111299001912";
export declare const KNOWN_APPS: Readonly<Record<string, string>>;
export declare class SamstreamError extends Error {
    constructor(message: string);
}
export declare class SamstreamConnectionError extends SamstreamError {
    constructor(message: string);
}
export declare class SamstreamAuthError extends SamstreamError {
    constructor(message: string);
}
export declare class SamstreamTimeoutError extends SamstreamError {
    constructor(message: string);
}
export declare class OcfError extends SamstreamError {
    constructor(message: string);
}
export declare class OcfNotConnectedError extends OcfError {
    constructor(message: string);
}
export declare class OcfHandshakeError extends OcfError {
    constructor(message: string);
}
export declare class OcfOnboardError extends OcfError {
    constructor(message: string);
}
export declare class OcfTvOwnedError extends OcfOnboardError {
    constructor(message: string);
}
