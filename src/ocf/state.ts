const TV_PREFIX = 'x.com.samsung.tv.';

export const OCF_RES = {
    CONTENT_INFO: '/sec/tv/contentinfo',
    INPUT_SOURCE: '/sec/tv/inputsource',
    AUDIO: '/sec/tv/audio',
    SWITCH: '/sec/tv/switch/binary',
    CHANNEL: '/sec/tv/channel',
    PICTURE_MODE: '/sec/tv/mode/picture',
    SOUND_MODE: '/sec/tv/mode/sound',
    MEDIA_OUTPUT: '/sec/tv/mediaOutput',
    NETWORK: '/sec/tv/networkinfo',
    CONNECTION_INFO: '/devicelog/connectioninfo',
    LIGHT_SENSOR: '/light/sensor/brightness/vs/0',
    SOUND_DETECTION: '/sound/detection/vs/0',
    CAMERA: '/sec/tv/camera/status',
    ENERGY: '/capability/custom.energyType/main/0',
    BATTERY: '/sec/tv/batteryinfo',
    VIRTUAL_REMOTE: '/sec/tv/virtualremote',
    LAUNCH_APP: '/sec/tv/launchapp',
    MOTION: '/capability/motion/vs/0',
    SENSOR_STATES: '/sensor/state/vs/0',
    ORIENTATION: '/sec/tv/display/orientation',
    SHOW_MENU: '/sec/tv/showmenu',
    SWITCH_ART: '/sec/tv/switch/art',
    DEVICE_COMMAND: '/devicelog/command',
} as const;

export const STATE_RESOURCES: readonly string[] = [
    OCF_RES.CONTENT_INFO,
    OCF_RES.INPUT_SOURCE,
    OCF_RES.AUDIO,
    OCF_RES.SWITCH,
    OCF_RES.CHANNEL,
    OCF_RES.PICTURE_MODE,
    OCF_RES.SOUND_MODE,
    OCF_RES.MEDIA_OUTPUT,
    OCF_RES.NETWORK,
    OCF_RES.CONNECTION_INFO,
    OCF_RES.LIGHT_SENSOR,
    OCF_RES.SOUND_DETECTION,
    OCF_RES.CAMERA,
    OCF_RES.ENERGY,
    OCF_RES.BATTERY,
    OCF_RES.MOTION,
    OCF_RES.SENSOR_STATES,
    OCF_RES.ORIENTATION,
    OCF_RES.SHOW_MENU,
];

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

export function createInitialOcfState(): OcfTvState {
    return {
        power: null,
        volume: null,
        muted: null,
        inputSource: null,
        inputSources: [],
        contentInput: null,
        contentTitle: null,
        appId: null,
        storeAppId: null,
        channelNumber: null,
        channelName: null,
        pictureMode: null,
        pictureModes: [],
        soundMode: null,
        soundModes: [],
        soundOutput: null,
        soundOutputs: [],
        soundOutputType: null,
        wifiRssi: null,
        wifiChannel: null,
        wifiDbm: null,
        wifiFrequency: null,
        wifiProtocol: null,
        wifiDisconnects: null,
        illuminance: null,
        brightnessLevel: null,
        soundDetected: null,
        energySaving: null,
        remoteBattery: null,
        motion: null,
        orientation: null,
    };
}

const ICON_ID_RE = /\/apps_icon\/all\/([0-9]+)\//;
const MOTION_ON = new Set(['active', 'detected', 'motion', 'true', 'on']);
const MOTION_OFF = new Set(['inactive', 'notdetected', 'nomotion', 'false', 'off', 'nomovement']);

function asText(body: Record<string, unknown>, key: string): string | null {
    const val = body[key];
    return typeof val === 'string' && val ? val : null;
}

function asInt(body: Record<string, unknown>, key: string): number | null {
    const val = body[key];
    return typeof val === 'number' && Number.isInteger(val) ? val : null;
}

function asBool(body: Record<string, unknown>, key: string): boolean | null {
    const val = body[key];
    return typeof val === 'boolean' ? val : null;
}

function parseChoices(items: unknown, idKey: string, nameKey: string): OcfChoice[] {
    if (!Array.isArray(items)) {
        return [];
    }
    const out: OcfChoice[] = [];
    for (const item of items) {
        if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            const id = rec[idKey];
            const name = rec[nameKey];
            if (typeof id === 'string' && id) {
                out.push({ id, name: typeof name === 'string' && name ? name : id });
            }
        }
    }
    return out;
}

function parseModes(body: Record<string, unknown>): [string | null, OcfChoice[]] {
    return [
        asText(body, `${TV_PREFIX}currentMode`),
        parseChoices(body[`${TV_PREFIX}supportedModes`], `${TV_PREFIX}id`, `${TV_PREFIX}name`),
    ];
}

function parseContent(body: Record<string, unknown>): Partial<OcfTvState> {
    const contentInput = asText(body, `${TV_PREFIX}input`);
    const subtitle = asText(body, `${TV_PREFIX}subtitle`);
    const thumb = asText(body, `${TV_PREFIX}thumbnailpath`) ?? '';
    const iconMatch = ICON_ID_RE.exec(thumb);
    return {
        contentInput,
        contentTitle: asText(body, `${TV_PREFIX}title`),
        appId: contentInput === 'webapp' ? subtitle : null,
        storeAppId: contentInput === 'webapp' && iconMatch ? iconMatch[1] : null,
    };
}

function parseOutputType(body: Record<string, unknown>): string | null {
    const current = body.curMediaOutput;
    const outputs = body.outputList;
    if (!Array.isArray(outputs) || typeof current !== 'string' || !current) {
        return null;
    }
    for (const item of outputs) {
        if (item && typeof item === 'object' && (item as Record<string, unknown>).id === current) {
            return asText(item as Record<string, unknown>, 'type');
        }
    }
    return null;
}

function parseConnection(body: Record<string, unknown>): Partial<OcfTvState> {
    let info = body['x.com.samsung.devicelog.connectioninfo'];
    if (typeof info === 'string') {
        try {
            info = JSON.parse(info);
        } catch {
            info = null;
        }
    }
    if (!info || typeof info !== 'object') {
        return {};
    }
    const rec = info as Record<string, unknown>;
    return {
        wifiDbm: asInt(rec, 'ap_rssi'),
        wifiFrequency: asInt(rec, 'ap_freq'),
        wifiProtocol: asText(rec, 'ap_protocol'),
        wifiDisconnects: asInt(rec, 'ap_disconnect_count'),
    };
}

function parseBattery(body: Record<string, unknown>): Partial<OcfTvState> {
    for (const [k, v] of Object.entries(body)) {
        const low = k.toLowerCase();
        if ((low.includes('battery') || low.includes('level')) && typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100) {
            return { remoteBattery: v };
        }
    }
    return {};
}

function parseMotion(body: Record<string, unknown>): Partial<OcfTvState> {
    for (const [k, v] of Object.entries(body)) {
        if (!k.toLowerCase().includes('motion')) {
            continue;
        }
        if (typeof v === 'boolean') {
            return { motion: v };
        }
        if (typeof v === 'string') {
            const w = v.replace(/[\s_]/g, '').toLowerCase();
            if (MOTION_ON.has(w)) {
                return { motion: true };
            }
            if (MOTION_OFF.has(w)) {
                return { motion: false };
            }
        }
    }
    return {};
}

const PARSERS: Record<string, (b: Record<string, unknown>) => Partial<OcfTvState>> = {
    [OCF_RES.CONTENT_INFO]: parseContent,
    [OCF_RES.INPUT_SOURCE]: (b) => {
        const [current, choices] = parseModes(b);
        return { inputSource: current, inputSources: choices };
    },
    [OCF_RES.AUDIO]: (b) => ({ volume: asInt(b, 'volume'), muted: asBool(b, 'mute') }),
    [OCF_RES.SWITCH]: (b) => ({ power: asBool(b, 'value') }),
    [OCF_RES.CHANNEL]: (b) => ({
        channelNumber: asText(b, `${TV_PREFIX}channelNumber`),
        channelName: asText(b, `${TV_PREFIX}channelName`),
    }),
    [OCF_RES.PICTURE_MODE]: (b) => {
        const [current, choices] = parseModes(b);
        return { pictureMode: current, pictureModes: choices };
    },
    [OCF_RES.SOUND_MODE]: (b) => {
        const [current, choices] = parseModes(b);
        return { soundMode: current, soundModes: choices };
    },
    [OCF_RES.MEDIA_OUTPUT]: (b) => ({
        soundOutput: asText(b, 'curMediaOutput'),
        soundOutputs: parseChoices(b.outputList, 'id', 'name'),
        soundOutputType: parseOutputType(b),
    }),
    [OCF_RES.NETWORK]: (b) => ({ wifiRssi: asInt(b, 'rssi'), wifiChannel: asInt(b, 'ch') }),
    [OCF_RES.CONNECTION_INFO]: parseConnection,
    [OCF_RES.LIGHT_SENSOR]: (b) => {
        const lux = b['brightness.lux'];
        return {
            illuminance: typeof lux === 'number' ? lux : null,
            brightnessLevel: asInt(b, 'brightness.level'),
        };
    },
    [OCF_RES.SOUND_DETECTION]: (b) => ({
        soundDetected: asText(b, 'x.com.samsung.vd.soundDetected'),
    }),
    [OCF_RES.ENERGY]: (b) => ({ energySaving: asBool(b, 'energySavingOperation') }),
    [OCF_RES.BATTERY]: parseBattery,
    [OCF_RES.MOTION]: parseMotion,
    [OCF_RES.ORIENTATION]: (b) => ({ orientation: asInt(b, 'orientation') }),
};

export function applyOcfResource(state: OcfTvState, href: string, body: unknown): { next: OcfTvState; changed: boolean } {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { next: state, changed: false };
    }
    const parser = PARSERS[href];
    if (!parser) {
        return { next: state, changed: false };
    }
    const patch = parser(body as Record<string, unknown>);
    const next = { ...state, ...patch };
    const changed = JSON.stringify(next) !== JSON.stringify(state);
    return { next, changed };
}
