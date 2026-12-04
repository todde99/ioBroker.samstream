export const WS_PORT_SECURE = 8002;
export const REST_PORT = 8001;
export const UPNP_PORT = 9197;
export const DIAL_PORT = 8080;

export const DEFAULT_CLIENT_NAME = 'ioBroker Samstream';

export const YOUTUBE_APP_ID = '111299001912';

export const KNOWN_APPS: Readonly<Record<string, string>> = {
    [YOUTUBE_APP_ID]: 'YouTube',
    '3201907018807': 'Netflix',
    '3201910019365': 'Prime Video',
    '3201901017640': 'Disney+',
    '3201606009684': 'Spotify',
    '3201807016597': 'Apple TV',
    '3201908019041': 'Apple Music',
    '3202010022079': 'Browser',
    '3201512006963': 'Plex',
    '3201611010983': 'YouTube Kids',
    '3201601007230': 'HBO Max',
    '3201710014981': 'Paramount+',
    '3201808016802': 'Pluto TV',
    '3201511006428': 'Rakuten TV',
    '3201608010385': 'Deezer',
    '3201702011851': 'Steam Link',
    '11091000000': 'Facebook Watch',
};

export class SamstreamError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SamstreamError';
    }
}

export class SamstreamConnectionError extends SamstreamError {
    constructor(message: string) {
        super(message);
        this.name = 'SamstreamConnectionError';
    }
}

export class SamstreamAuthError extends SamstreamError {
    constructor(message: string) {
        super(message);
        this.name = 'SamstreamAuthError';
    }
}

export class SamstreamTimeoutError extends SamstreamError {
    constructor(message: string) {
        super(message);
        this.name = 'SamstreamTimeoutError';
    }
}

export class OcfError extends SamstreamError {
    constructor(message: string) {
        super(message);
        this.name = 'OcfError';
    }
}

export class OcfNotConnectedError extends OcfError {
    constructor(message: string) {
        super(message);
        this.name = 'OcfNotConnectedError';
    }
}

export class OcfHandshakeError extends OcfError {
    constructor(message: string) {
        super(message);
        this.name = 'OcfHandshakeError';
    }
}

export class OcfOnboardError extends OcfError {
    constructor(message: string) {
        super(message);
        this.name = 'OcfOnboardError';
    }
}

export class OcfTvOwnedError extends OcfOnboardError {
    constructor(message: string) {
        super(message);
        this.name = 'OcfTvOwnedError';
    }
}
