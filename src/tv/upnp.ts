import { SamstreamConnectionError, SamstreamError, UPNP_PORT } from './constants.js';

const SERVICE = 'urn:schemas-upnp-org:service:RenderingControl:1';
const CONTROL_PATH = '/upnp/control/RenderingControl1';
export const MAX_VOLUME = 100;

/** Minimal SOAP client for UPnP RenderingControl on port 9197. */
export class RenderingControl {
    private readonly url: string;
    private readonly timeoutMs: number;

    constructor(host: string, port: number = UPNP_PORT, timeoutMs = 5000) {
        this.url = `http://${host}:${port}${CONTROL_PATH}`;
        this.timeoutMs = timeoutMs;
    }

    async getVolume(): Promise<number> {
        const val = await this.call('GetVolume', '', 'CurrentVolume');
        return Number.parseInt(val, 10);
    }

    async setVolume(volume: number): Promise<void> {
        const level = Math.max(0, Math.min(MAX_VOLUME, Math.round(volume)));
        await this.call('SetVolume', `<DesiredVolume>${level}</DesiredVolume>`);
    }

    async getMute(): Promise<boolean> {
        return (await this.call('GetMute', '', 'CurrentMute')) === '1';
    }

    async setMute(mute: boolean): Promise<void> {
        await this.call('SetMute', `<DesiredMute>${mute ? 1 : 0}</DesiredMute>`);
    }

    private async call(action: string, args = '', resultTag = ''): Promise<string> {
        const body =
            '<?xml version="1.0" encoding="utf-8"?>' +
            '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
            's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
            `<u:${action} xmlns:u="${SERVICE}"><InstanceID>0</InstanceID>` +
            `<Channel>Master</Channel>${args}</u:${action}></s:Body></s:Envelope>`;

        let response: Response;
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
        } catch (err) {
            throw new SamstreamConnectionError(`UPnP ${action} failed: TV unreachable (${String(err)})`);
        }

        const text = await response.text();
        if (response.status !== 200) {
            const fault = /<errorDescription>([^<]*)/.exec(text);
            throw new SamstreamError(`UPnP ${action} rejected: ${fault ? fault[1] : response.status}`);
        }
        if (!resultTag) {
            return '';
        }
        const match = new RegExp(`<${resultTag}>([^<]*)</${resultTag}>`).exec(text);
        if (!match) {
            throw new SamstreamError(`UPnP ${action}: no ${resultTag} in response`);
        }
        return match[1];
    }
}
