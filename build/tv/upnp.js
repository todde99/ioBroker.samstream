"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RenderingControl = exports.MAX_VOLUME = void 0;
const constants_js_1 = require("./constants.js");
const SERVICE = 'urn:schemas-upnp-org:service:RenderingControl:1';
const CONTROL_PATH = '/upnp/control/RenderingControl1';
exports.MAX_VOLUME = 100;
/** Minimal SOAP client for UPnP RenderingControl on port 9197. */
class RenderingControl {
    url;
    timeoutMs;
    constructor(host, port = constants_js_1.UPNP_PORT, timeoutMs = 5000) {
        this.url = `http://${host}:${port}${CONTROL_PATH}`;
        this.timeoutMs = timeoutMs;
    }
    async getVolume() {
        const val = await this.call('GetVolume', '', 'CurrentVolume');
        return Number.parseInt(val, 10);
    }
    async setVolume(volume) {
        const level = Math.max(0, Math.min(exports.MAX_VOLUME, Math.round(volume)));
        await this.call('SetVolume', `<DesiredVolume>${level}</DesiredVolume>`);
    }
    async getMute() {
        return (await this.call('GetMute', '', 'CurrentMute')) === '1';
    }
    async setMute(mute) {
        await this.call('SetMute', `<DesiredMute>${mute ? 1 : 0}</DesiredMute>`);
    }
    async call(action, args = '', resultTag = '') {
        const body = '<?xml version="1.0" encoding="utf-8"?>' +
            '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
            's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
            `<u:${action} xmlns:u="${SERVICE}"><InstanceID>0</InstanceID>` +
            `<Channel>Master</Channel>${args}</u:${action}></s:Body></s:Envelope>`;
        let response;
        try {
            response = await fetch(this.url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'text/xml; charset="utf-8"',
                    SOAPACTION: `"${SERVICE}#${action}"`,
                },
                body,
                signal: AbortSignal.timeout(this.timeoutMs),
            });
        }
        catch (err) {
            throw new constants_js_1.SamstreamConnectionError(`UPnP ${action} failed: TV unreachable (${String(err)})`);
        }
        const text = await response.text();
        if (response.status !== 200) {
            const fault = /<errorDescription>([^<]*)/.exec(text);
            throw new constants_js_1.SamstreamError(`UPnP ${action} rejected: ${fault ? fault[1] : response.status}`);
        }
        if (!resultTag) {
            return '';
        }
        const match = new RegExp(`<${resultTag}>([^<]*)</${resultTag}>`).exec(text);
        if (!match) {
            throw new constants_js_1.SamstreamError(`UPnP ${action}: no ${resultTag} in response`);
        }
        return match[1];
    }
}
exports.RenderingControl = RenderingControl;
