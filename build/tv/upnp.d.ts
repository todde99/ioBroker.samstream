export declare const MAX_VOLUME = 100;
/** Minimal SOAP client for UPnP RenderingControl on port 9197. */
export declare class RenderingControl {
    private readonly url;
    private readonly timeoutMs;
    constructor(host: string, port?: number, timeoutMs?: number);
    getVolume(): Promise<number>;
    setVolume(volume: number): Promise<void>;
    getMute(): Promise<boolean>;
    setMute(mute: boolean): Promise<void>;
    private call;
}
