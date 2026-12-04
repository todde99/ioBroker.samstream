"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STATE_RESOURCES = exports.OCF_RES = void 0;
exports.createInitialOcfState = createInitialOcfState;
exports.applyOcfResource = applyOcfResource;
const TV_PREFIX = 'x.com.samsung.tv.';
exports.OCF_RES = {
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
};
exports.STATE_RESOURCES = [
    exports.OCF_RES.CONTENT_INFO,
    exports.OCF_RES.INPUT_SOURCE,
    exports.OCF_RES.AUDIO,
    exports.OCF_RES.SWITCH,
    exports.OCF_RES.CHANNEL,
    exports.OCF_RES.PICTURE_MODE,
    exports.OCF_RES.SOUND_MODE,
    exports.OCF_RES.MEDIA_OUTPUT,
    exports.OCF_RES.NETWORK,
    exports.OCF_RES.CONNECTION_INFO,
    exports.OCF_RES.LIGHT_SENSOR,
    exports.OCF_RES.SOUND_DETECTION,
    exports.OCF_RES.CAMERA,
    exports.OCF_RES.ENERGY,
    exports.OCF_RES.BATTERY,
    exports.OCF_RES.MOTION,
    exports.OCF_RES.SENSOR_STATES,
    exports.OCF_RES.ORIENTATION,
    exports.OCF_RES.SHOW_MENU,
];
function createInitialOcfState() {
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
function asText(body, key) {
    const val = body[key];
    return typeof val === 'string' && val ? val : null;
}
function asInt(body, key) {
    const val = body[key];
    return typeof val === 'number' && Number.isInteger(val) ? val : null;
}
function asBool(body, key) {
    const val = body[key];
    return typeof val === 'boolean' ? val : null;
}
function parseChoices(items, idKey, nameKey) {
    if (!Array.isArray(items)) {
        return [];
    }
    const out = [];
    for (const item of items) {
        if (item && typeof item === 'object') {
            const rec = item;
            const id = rec[idKey];
            const name = rec[nameKey];
            if (typeof id === 'string' && id) {
                out.push({ id, name: typeof name === 'string' && name ? name : id });
            }
        }
    }
    return out;
}
function parseModes(body) {
    return [
        asText(body, `${TV_PREFIX}currentMode`),
        parseChoices(body[`${TV_PREFIX}supportedModes`], `${TV_PREFIX}id`, `${TV_PREFIX}name`),
    ];
}
function parseContent(body) {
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
function parseOutputType(body) {
    const current = body.curMediaOutput;
    const outputs = body.outputList;
    if (!Array.isArray(outputs) || typeof current !== 'string' || !current) {
        return null;
    }
    for (const item of outputs) {
        if (item && typeof item === 'object' && item.id === current) {
            return asText(item, 'type');
        }
    }
    return null;
}
function parseConnection(body) {
    let info = body['x.com.samsung.devicelog.connectioninfo'];
    if (typeof info === 'string') {
        try {
            info = JSON.parse(info);
        }
        catch {
            info = null;
        }
    }
    if (!info || typeof info !== 'object') {
        return {};
    }
    const rec = info;
    return {
        wifiDbm: asInt(rec, 'ap_rssi'),
        wifiFrequency: asInt(rec, 'ap_freq'),
        wifiProtocol: asText(rec, 'ap_protocol'),
        wifiDisconnects: asInt(rec, 'ap_disconnect_count'),
    };
}
function parseBattery(body) {
    for (const [k, v] of Object.entries(body)) {
        const low = k.toLowerCase();
        if ((low.includes('battery') || low.includes('level')) && typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100) {
            return { remoteBattery: v };
        }
    }
    return {};
}
function parseMotion(body) {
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
const PARSERS = {
    [exports.OCF_RES.CONTENT_INFO]: parseContent,
    [exports.OCF_RES.INPUT_SOURCE]: (b) => {
        const [current, choices] = parseModes(b);
        return { inputSource: current, inputSources: choices };
    },
    [exports.OCF_RES.AUDIO]: (b) => ({ volume: asInt(b, 'volume'), muted: asBool(b, 'mute') }),
    [exports.OCF_RES.SWITCH]: (b) => ({ power: asBool(b, 'value') }),
    [exports.OCF_RES.CHANNEL]: (b) => ({
        channelNumber: asText(b, `${TV_PREFIX}channelNumber`),
        channelName: asText(b, `${TV_PREFIX}channelName`),
    }),
    [exports.OCF_RES.PICTURE_MODE]: (b) => {
        const [current, choices] = parseModes(b);
        return { pictureMode: current, pictureModes: choices };
    },
    [exports.OCF_RES.SOUND_MODE]: (b) => {
        const [current, choices] = parseModes(b);
        return { soundMode: current, soundModes: choices };
    },
    [exports.OCF_RES.MEDIA_OUTPUT]: (b) => ({
        soundOutput: asText(b, 'curMediaOutput'),
        soundOutputs: parseChoices(b.outputList, 'id', 'name'),
        soundOutputType: parseOutputType(b),
    }),
    [exports.OCF_RES.NETWORK]: (b) => ({ wifiRssi: asInt(b, 'rssi'), wifiChannel: asInt(b, 'ch') }),
    [exports.OCF_RES.CONNECTION_INFO]: parseConnection,
    [exports.OCF_RES.LIGHT_SENSOR]: (b) => {
        const lux = b['brightness.lux'];
        return {
            illuminance: typeof lux === 'number' ? lux : null,
            brightnessLevel: asInt(b, 'brightness.level'),
        };
    },
    [exports.OCF_RES.SOUND_DETECTION]: (b) => ({
        soundDetected: asText(b, 'x.com.samsung.vd.soundDetected'),
    }),
    [exports.OCF_RES.ENERGY]: (b) => ({ energySaving: asBool(b, 'energySavingOperation') }),
    [exports.OCF_RES.BATTERY]: parseBattery,
    [exports.OCF_RES.MOTION]: parseMotion,
    [exports.OCF_RES.ORIENTATION]: (b) => ({ orientation: asInt(b, 'orientation') }),
};
function applyOcfResource(state, href, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { next: state, changed: false };
    }
    const parser = PARSERS[href];
    if (!parser) {
        return { next: state, changed: false };
    }
    const patch = parser(body);
    const next = { ...state, ...patch };
    const changed = JSON.stringify(next) !== JSON.stringify(state);
    return { next, changed };
}
