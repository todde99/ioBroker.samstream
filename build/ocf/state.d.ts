export declare const OCF_RES: {
    readonly CONTENT_INFO: "/sec/tv/contentinfo";
    readonly INPUT_SOURCE: "/sec/tv/inputsource";
    readonly AUDIO: "/sec/tv/audio";
    readonly SWITCH: "/sec/tv/switch/binary";
    readonly CHANNEL: "/sec/tv/channel";
    readonly PICTURE_MODE: "/sec/tv/mode/picture";
    readonly SOUND_MODE: "/sec/tv/mode/sound";
    readonly MEDIA_OUTPUT: "/sec/tv/mediaOutput";
    readonly NETWORK: "/sec/tv/networkinfo";
    readonly CONNECTION_INFO: "/devicelog/connectioninfo";
    readonly LIGHT_SENSOR: "/light/sensor/brightness/vs/0";
    readonly SOUND_DETECTION: "/sound/detection/vs/0";
    readonly CAMERA: "/sec/tv/camera/status";
    readonly ENERGY: "/capability/custom.energyType/main/0";
    readonly BATTERY: "/sec/tv/batteryinfo";
    readonly VIRTUAL_REMOTE: "/sec/tv/virtualremote";
    readonly LAUNCH_APP: "/sec/tv/launchapp";
    readonly MOTION: "/capability/motion/vs/0";
    readonly SENSOR_STATES: "/sensor/state/vs/0";
    readonly ORIENTATION: "/sec/tv/display/orientation";
    readonly SHOW_MENU: "/sec/tv/showmenu";
    readonly SWITCH_ART: "/sec/tv/switch/art";
    readonly DEVICE_COMMAND: "/devicelog/command";
};
export declare const STATE_RESOURCES: readonly string[];
export interface OcfChoice {
    id: string;
    name: string;
}
export interface OcfTvState {
    power: boolean | null;
    volume: number | null;
    muted: boolean | null;
    inputSource: string | null;
    inputSources: OcfChoice[];
    contentInput: string | null;
    contentTitle: string | null;
    appId: string | null;
    storeAppId: string | null;
    channelNumber: string | null;
    channelName: string | null;
    pictureMode: string | null;
    pictureModes: OcfChoice[];
    soundMode: string | null;
    soundModes: OcfChoice[];
    soundOutput: string | null;
    soundOutputs: OcfChoice[];
    soundOutputType: string | null;
    wifiRssi: number | null;
    wifiChannel: number | null;
    wifiDbm: number | null;
    wifiFrequency: number | null;
    wifiProtocol: string | null;
    wifiDisconnects: number | null;
    illuminance: number | null;
    brightnessLevel: number | null;
    soundDetected: string | null;
    energySaving: boolean | null;
    remoteBattery: number | null;
    motion: boolean | null;
    orientation: number | null;
}
export declare function createInitialOcfState(): OcfTvState;
export declare function applyOcfResource(state: OcfTvState, href: string, body: unknown): {
    next: OcfTvState;
    changed: boolean;
};
