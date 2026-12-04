import { type TvSetting, type TvSource } from './settings.js';
import { RenderingControl } from './upnp.js';
export interface AppStatus {
    appId: string;
    name: string;
    running: boolean;
    visible: boolean;
    version: string | null;
}
export interface DeviceInfo {
    uuid: string;
    name: string;
    modelName: string | null;
    modelCode: string | null;
    year: number | null;
    os: string | null;
    firmware: string | null;
    mac: string | null;
    ip: string | null;
    networkType: string | null;
    powerOn: boolean | null;
    developerMode: boolean;
    developerIp: string | null;
    tokenAuth: boolean;
    resolution: string | null;
    frameTv: boolean;
}
/** Client for one Samsung Tizen TV (REST, WebSocket remote, UPnP, Settings, WoL). */
export declare class SamsungTV {
    readonly host: string;
    readonly rendering: RenderingControl;
    private _token?;
    private readonly name;
    private readonly timeoutMs;
    private readonly onToken?;
    private remoteWs;
    private remoteQueue;
    private settingsQueue;
    private activeRest;
    private restWaiters;
    private runningApps;
    private sweptAt;
    private sweepSlow;
    private sweeping;
    constructor(host: string, options?: {
        token?: string;
        name?: string;
        timeoutMs?: number;
        onToken?: (token: string) => void;
    });
    get token(): string | undefined;
    private keepToken;
    private withRestSlot;
    private restRequest;
    deviceInfo(): Promise<DeviceInfo>;
    isOn(): Promise<boolean>;
    appStatus(appId: string): Promise<AppStatus | null>;
    installedApps(appIds: Iterable<string>): Promise<AppStatus[]>;
    foregroundApp(appIds: Iterable<string>, options?: {
        first?: Iterable<string>;
        budgetMs?: number;
    }): Promise<AppStatus | null>;
    launchApp(appId: string, metaTag?: string): Promise<void>;
    closeApp(appId: string): Promise<void>;
    private remoteUrl;
    private openRemote;
    pair(acceptWithinMs?: number): Promise<string | undefined>;
    sendKeys(keys: string[], options?: {
        repeats?: number;
        delayMs?: number;
        holdMs?: number;
    }): Promise<void>;
    sendText(text: string, done?: boolean): Promise<void>;
    movePointer(dx: number, dy: number): Promise<void>;
    scroll(direction: 'up' | 'down', steps?: number): Promise<void>;
    click(button?: 'left' | 'right'): Promise<void>;
    private sendRawCommands;
    private dropRemote;
    powerOff(full?: boolean): Promise<void>;
    powerOn(mac?: string, wolTarget?: string): Promise<void>;
    wakeOnLan(mac: string, wolTarget?: string): Promise<void>;
    private settingsChannel;
    private runSettings;
    readSettings(): Promise<Record<string, TvSetting>>;
    readSources(): Promise<TvSource[]>;
    launchSource(sourceId: string): Promise<void>;
    close(): void;
}
