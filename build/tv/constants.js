"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OcfTvOwnedError = exports.OcfOnboardError = exports.OcfHandshakeError = exports.OcfNotConnectedError = exports.OcfError = exports.SamstreamTimeoutError = exports.SamstreamAuthError = exports.SamstreamConnectionError = exports.SamstreamError = exports.KNOWN_APPS = exports.YOUTUBE_APP_ID = exports.DEFAULT_CLIENT_NAME = exports.DIAL_PORT = exports.UPNP_PORT = exports.REST_PORT = exports.WS_PORT_SECURE = void 0;
exports.WS_PORT_SECURE = 8002;
exports.REST_PORT = 8001;
exports.UPNP_PORT = 9197;
exports.DIAL_PORT = 8080;
exports.DEFAULT_CLIENT_NAME = 'ioBroker Samstream';
exports.YOUTUBE_APP_ID = '111299001912';
exports.KNOWN_APPS = {
    [exports.YOUTUBE_APP_ID]: 'YouTube',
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
class SamstreamError extends Error {
    constructor(message) {
        super(message);
        this.name = 'SamstreamError';
    }
}
exports.SamstreamError = SamstreamError;
class SamstreamConnectionError extends SamstreamError {
    constructor(message) {
        super(message);
        this.name = 'SamstreamConnectionError';
    }
}
exports.SamstreamConnectionError = SamstreamConnectionError;
class SamstreamAuthError extends SamstreamError {
    constructor(message) {
        super(message);
        this.name = 'SamstreamAuthError';
    }
}
exports.SamstreamAuthError = SamstreamAuthError;
class SamstreamTimeoutError extends SamstreamError {
    constructor(message) {
        super(message);
        this.name = 'SamstreamTimeoutError';
    }
}
exports.SamstreamTimeoutError = SamstreamTimeoutError;
class OcfError extends SamstreamError {
    constructor(message) {
        super(message);
        this.name = 'OcfError';
    }
}
exports.OcfError = OcfError;
class OcfNotConnectedError extends OcfError {
    constructor(message) {
        super(message);
        this.name = 'OcfNotConnectedError';
    }
}
exports.OcfNotConnectedError = OcfNotConnectedError;
class OcfHandshakeError extends OcfError {
    constructor(message) {
        super(message);
        this.name = 'OcfHandshakeError';
    }
}
exports.OcfHandshakeError = OcfHandshakeError;
class OcfOnboardError extends OcfError {
    constructor(message) {
        super(message);
        this.name = 'OcfOnboardError';
    }
}
exports.OcfOnboardError = OcfOnboardError;
class OcfTvOwnedError extends OcfOnboardError {
    constructor(message) {
        super(message);
        this.name = 'OcfTvOwnedError';
    }
}
exports.OcfTvOwnedError = OcfTvOwnedError;
