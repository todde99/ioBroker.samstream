import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import * as utils from '@iobroker/adapter-core';
import { caCertDer, type CloudIdentity, generateIdentity, issueServerCertificate } from './ocf/certs.js';
import { type CloudDevice, OcfCloud } from './ocf/cloud.js';
import { detectLocalIp, onboardTv, releaseTv, triggerPin } from './ocf/onboard.js';
import {
    generateCertKeyPem,
    newSignInState,
    parseCallbackBody,
    requestCertificates,
    type SamsungAccount,
    signInUrl,
    startSignInCallbackServer,
} from './sdb/samsung-cert.js';
import { generateSdbKey, NOTIFIER_APP_ID, SAMSTREAM_APP_ID, SdbClient } from './sdb/sdb.js';
import { type SigningIdentity, signPackage, stampNotifierKey, stampWebAppSettings } from './sdb/signing.js';
import { DEFAULT_CLIENT_NAME, KNOWN_APPS } from './tv/constants.js';
import { checkNotifierAlive, NOTIFIER_PORT, postNativeNotification } from './tv/notifier.js';
import { SamsungTV } from './tv/samsung-tv.js';
import { DEFAULT_WOL_TARGET } from './tv/wol.js';

interface SamstreamConfig {
    host: string;
    mac: string;
    wolTarget: string;
    clientName: string;
    token: string;
    pollInterval: number;
    ocfEnabled: boolean;
    ocfPort: number;
    ocfLocalIp: string;
    ocfPin: string;
    ocfCloudUuid: string;
    ocfCaCertPem: string;
    ocfCaKeyPem: string;
    ocfAccessToken: string;
    ocfDeviceUuid: string;
    ocfObtUuid: string;
    ocfOwnerPskHex: string;
    ocfSecurePort: number;
    notifierSecret: string;
    notifierPort: number;
    sdbKeyPem: string;
    sdbDuid: string;
    certKeyPem: string;
    authorChainJson: string;
    distributorChainJson: string;
    deviceProfileBase64: string;
    samsungAccountJson: string;
    sdbCallbackBody: string;
}

const ENCRYPTED_NATIVE_KEYS = new Set<keyof SamstreamConfig>([
    'token',
    'ocfCaKeyPem',
    'ocfAccessToken',
    'ocfOwnerPskHex',
    'notifierSecret',
    'sdbKeyPem',
    'certKeyPem',
    'samsungAccountJson',
    'sdbCallbackBody',
]);

class SamstreamAdapter extends utils.Adapter {
    private tv: SamsungTV | null = null;
    private ocfCloud: OcfCloud | null = null;
    private ocfDevice: CloudDevice | null = null;
    private pollTimer: ioBroker.Interval | undefined;
    private isPolling = false;
    private signInServer: http.Server | null = null;
    private signInState: string | null = null;

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({
            ...options,
            name: 'samstream',
        });
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    private get cfg(): SamstreamConfig {
        return this.config as unknown as SamstreamConfig;
    }

    private async onReady(): Promise<void> {
        await this.ensureObjects();
        this.subscribeStates('control.*');
        this.subscribeStates('notify.*');

        if (!this.cfg.host) {
            this.log.warn('No TV host configured. Please configure the TV IP in the adapter settings.');
            await this.setState('info.connection', false, true);
            await this.setState('info.ocfConnected', false, true);
            return;
        }

        this.tv = new SamsungTV(this.cfg.host, {
            token: this.cfg.token || undefined,
            name: this.cfg.clientName || DEFAULT_CLIENT_NAME,
            onToken: (newToken) => {
                void this.saveNativeConfig({ token: newToken });
            },
        });

        if (this.cfg.ocfEnabled) {
            await this.startOcfCloud();
        } else {
            await this.setState('info.ocfConnected', false, true);
        }

        const intervalMs = Math.max(5, this.cfg.pollInterval || 15) * 1000;
        await this.poll();
        this.pollTimer = this.setInterval(() => {
            void this.poll();
        }, intervalMs);
    }

    private async saveNativeConfig(patch: Partial<SamstreamConfig>): Promise<void> {
        Object.assign(this.config, patch);
        const toPersist: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(patch)) {
            if (ENCRYPTED_NATIVE_KEYS.has(k as keyof SamstreamConfig) && typeof v === 'string' && v.length > 0) {
                toPersist[k] = this.encrypt(v);
            } else {
                toPersist[k] = v;
            }
        }
        try {
            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, {
                native: toPersist,
            });
        } catch (err) {
            this.log.warn(`Failed to persist adapter config: ${String(err)}`);
        }
    }

    private async ensureOcfIdentity(): Promise<{ identity: CloudIdentity; accessToken: string; localIp: string; cis: string }> {
        let identity: CloudIdentity;
        if (this.cfg.ocfCloudUuid && this.cfg.ocfCaCertPem && this.cfg.ocfCaKeyPem) {
            identity = {
                cloudUuid: this.cfg.ocfCloudUuid,
                caCertPem: this.cfg.ocfCaCertPem,
                caKeyPem: this.cfg.ocfCaKeyPem,
            };
        } else {
            identity = await generateIdentity();
            await this.saveNativeConfig({
                ocfCloudUuid: identity.cloudUuid,
                ocfCaCertPem: identity.caCertPem,
                ocfCaKeyPem: identity.caKeyPem,
            });
        }

        let accessToken = this.cfg.ocfAccessToken;
        if (!accessToken) {
            accessToken = crypto.randomBytes(24).toString('hex');
            await this.saveNativeConfig({ ocfAccessToken: accessToken });
        }

        const localIp = this.cfg.ocfLocalIp || (await detectLocalIp(this.cfg.host)) || '127.0.0.1';
        const port = this.cfg.ocfPort || 5684;
        const cis = `coaps+tcp://${localIp}:${port}`;
        return { identity, accessToken, localIp, cis };
    }

    private async startOcfCloud(): Promise<void> {
        try {
            const { identity, accessToken, localIp, cis } = await this.ensureOcfIdentity();
            const port = this.cfg.ocfPort || 5684;
            const { chainPem, keyPem } = await issueServerCertificate(identity, localIp);

            this.ocfCloud = new OcfCloud({
                chainPem,
                keyPem,
                cloudUuid: identity.cloudUuid,
                caDer: caCertDer(identity),
                cis,
                listener: (device) => {
                    void this.handleOcfUpdate(device);
                },
            });

            this.ocfDevice = this.ocfCloud.allow('tv', accessToken, this.cfg.ocfDeviceUuid || null);
            await this.ocfCloud.start(port);
            this.log.info(`Local OCF cloud listening on ${cis}`);
        } catch (err) {
            this.log.error(`Failed to start local OCF cloud: ${String(err)}`);
        }
    }

    private async handleOcfUpdate(device: CloudDevice): Promise<void> {
        await this.setState('info.ocfConnected', device.connected, true);
        if (device.connected) {
            await this.setState('info.connection', true, true);
        }
        if (device.deviceId && device.deviceId !== this.cfg.ocfDeviceUuid) {
            await this.saveNativeConfig({ ocfDeviceUuid: device.deviceId });
        }

        const s = device.state;
        if (s.power !== null) {
            await this.setState('control.power', s.power, true);
        }
        if (s.volume !== null) {
            await this.setState('control.volume', s.volume, true);
        }
        if (s.muted !== null) {
            await this.setState('control.mute', s.muted, true);
        }
        if (s.inputSource !== null) {
            await this.setState('control.source', s.inputSource, true);
        }
        if (s.pictureMode !== null) {
            await this.setState('control.pictureMode', s.pictureMode, true);
        }
        if (s.soundMode !== null) {
            await this.setState('control.soundMode', s.soundMode, true);
        }
        if (s.soundOutput !== null) {
            await this.setState('control.soundOutput', s.soundOutput, true);
        }
        if (s.contentInput !== null) {
            await this.setState('status.contentInput', s.contentInput, true);
        }
        if (s.contentTitle !== null) {
            await this.setState('status.contentTitle', s.contentTitle, true);
        }
        if (s.appId !== null) {
            await this.setState('status.appId', s.appId, true);
        } else if (s.contentInput !== null && s.contentInput !== 'webapp') {
            await this.setState('status.appId', '', true);
        }
        if (s.channelNumber !== null) {
            await this.setState('status.channelNumber', s.channelNumber, true);
        }
        if (s.channelName !== null) {
            await this.setState('status.channelName', s.channelName, true);
        }
        if (s.illuminance !== null) {
            await this.setState('status.illuminance', s.illuminance, true);
        }
        if (s.energySaving !== null) {
            await this.setState('status.energySaving', s.energySaving, true);
        }
        if (s.motion !== null) {
            await this.setState('status.motion', s.motion, true);
        }
        if (s.remoteBattery !== null) {
            await this.setState('status.remoteBattery', s.remoteBattery, true);
        }
        if (s.wifiDbm !== null || s.wifiRssi !== null) {
            await this.setState('status.wifiRssi', s.wifiDbm ?? s.wifiRssi ?? 0, true);
        }
        if (s.inputSources.length > 0) {
            await this.setState('status.sourcesJson', JSON.stringify(s.inputSources), true);
        }
    }

    private async poll(): Promise<void> {
        if (!this.tv || this.isPolling) {
            return;
        }
        this.isPolling = true;
        try {
            const info = await this.tv.deviceInfo();
            await this.setState('info.connection', true, true);
            await this.setState('info.name', info.name, true);
            if (info.modelName) {
                await this.setState('info.modelName', info.modelName, true);
            }
            if (info.modelCode) {
                await this.setState('info.modelCode', info.modelCode, true);
            }
            if (info.firmware) {
                await this.setState('info.firmware', info.firmware, true);
            }
            if (info.mac) {
                await this.setState('info.mac', info.mac, true);
                if (!this.cfg.mac) {
                    await this.saveNativeConfig({ mac: info.mac });
                }
            }
            if (info.os) {
                await this.setState('info.os', info.os, true);
            }
            await this.setState('info.frameTv', info.frameTv, true);

            const ocfActive = this.ocfDevice?.connected ?? false;
            if (this.cfg.notifierSecret) {
                const alive = await checkNotifierAlive(this.cfg.host, this.cfg.notifierPort || NOTIFIER_PORT);
                await this.setState('info.notifierAlive', alive, true);
            }
            if (!ocfActive) {
                if (info.powerOn !== null) {
                    await this.setState('control.power', info.powerOn, true);
                }
                if (info.powerOn !== false) {
                    try {
                        const [vol, muted] = await Promise.all([
                            this.tv.rendering.getVolume(),
                            this.tv.rendering.getMute(),
                        ]);
                        await this.setState('control.volume', vol, true);
                        await this.setState('control.mute', muted, true);
                    } catch {
                        // UPnP may be unavailable in standby
                    }
                    try {
                        const fg = await this.tv.foregroundApp(Object.keys(KNOWN_APPS), { budgetMs: 3000 });
                        await this.setState('status.appId', fg?.appId ?? '', true);
                        await this.setState('status.appName', fg?.name ?? '', true);
                    } catch {
                        // ignore transient REST errors
                    }
                }
            }
        } catch {
            const ocfActive = this.ocfDevice?.connected ?? false;
            await this.setState('info.connection', ocfActive, true);
            if (!ocfActive) {
                await this.setState('control.power', false, true);
            }
        } finally {
            this.isPolling = false;
        }
    }

    private async onStateChange(id: string, state: ioBroker.State | null | undefined): Promise<void> {
        if (!state || state.ack || !this.tv) {
            return;
        }
        const shortId = id.replace(`${this.namespace}.`, '');
        const ocf = this.ocfDevice?.connected ? this.ocfDevice : null;
        try {
            switch (shortId) {
                case 'control.power': {
                    const on = Boolean(state.val);
                    if (ocf) {
                        await ocf.setPower(on);
                    } else if (on) {
                        await this.tv.powerOn(this.cfg.mac || undefined, this.cfg.wolTarget || DEFAULT_WOL_TARGET);
                    } else {
                        await this.tv.powerOff();
                    }
                    break;
                }
                case 'control.volume': {
                    const vol = Number(state.val);
                    if (ocf) {
                        await ocf.setVolume(vol);
                    } else {
                        await this.tv.rendering.setVolume(vol);
                    }
                    break;
                }
                case 'control.mute': {
                    const muted = Boolean(state.val);
                    if (ocf) {
                        await ocf.setMute(muted);
                    } else {
                        await this.tv.rendering.setMute(muted);
                    }
                    break;
                }
                case 'control.key': {
                    const key = String(state.val).trim();
                    if (key) {
                        if (ocf) {
                            await ocf.sendKey(key);
                        } else {
                            await this.tv.sendKeys([key]);
                        }
                    }
                    break;
                }
                case 'control.text': {
                    const text = String(state.val);
                    if (text) {
                        await this.tv.sendText(text, true);
                    }
                    break;
                }
                case 'control.launchApp': {
                    const raw = String(state.val).trim();
                    if (raw) {
                        const matched = Object.entries(KNOWN_APPS).find(
                            ([appId, name]) => appId === raw || name.toLowerCase() === raw.toLowerCase(),
                        );
                        const targetId = matched ? matched[0] : raw;
                        await this.tv.launchApp(targetId);
                    }
                    break;
                }
                case 'control.closeApp': {
                    const appId = String(state.val).trim();
                    if (appId) {
                        await this.tv.closeApp(appId);
                    }
                    break;
                }
                case 'control.source': {
                    const src = String(state.val).trim();
                    if (src) {
                        if (ocf && !src.startsWith('s/source.layer.')) {
                            await ocf.selectInput(src);
                        } else {
                            await this.tv.launchSource(src);
                        }
                    }
                    break;
                }
                case 'control.pictureMode': {
                    const mode = String(state.val).trim();
                    if (!ocf) {
                        this.log.warn('control.pictureMode requires an active local OCF connection.');
                        return;
                    }
                    if (mode) {
                        await ocf.setPictureMode(mode);
                    }
                    break;
                }
                case 'control.soundMode': {
                    const mode = String(state.val).trim();
                    if (!ocf) {
                        this.log.warn('control.soundMode requires an active local OCF connection.');
                        return;
                    }
                    if (mode) {
                        await ocf.setSoundMode(mode);
                    }
                    break;
                }
                case 'control.soundOutput': {
                    const output = String(state.val).trim();
                    if (!ocf) {
                        this.log.warn('control.soundOutput requires an active local OCF connection.');
                        return;
                    }
                    if (output) {
                        await ocf.setSoundOutput(output);
                    }
                    break;
                }
                case 'control.wakeOnLan': {
                    if (this.cfg.mac) {
                        await this.tv.wakeOnLan(this.cfg.mac, this.cfg.wolTarget || DEFAULT_WOL_TARGET);
                    } else {
                        this.log.warn('Wake-on-LAN triggered, but no MAC address configured');
                    }
                    break;
                }
                case 'notify.message': {
                    const msgText = String(state.val ?? '').trim();
                    if (msgText) {
                        await this.sendNotificationFromStates(msgText);
                    }
                    break;
                }
                case 'notify.send': {
                    await this.sendNotificationFromStates();
                    break;
                }
                case 'notify.title':
                case 'notify.icon':
                case 'notify.image':
                    break;
            }
            await this.setState(shortId, state.val, true);
        } catch (err) {
            this.log.error(`Failed to execute ${shortId}: ${String(err)}`);
        }
    }

    private async sendNotificationFromStates(overrideMessage?: string): Promise<void> {
        const [titleSt, msgSt, iconSt, imageSt] = await Promise.all([
            this.getStateAsync('notify.title'),
            this.getStateAsync('notify.message'),
            this.getStateAsync('notify.icon'),
            this.getStateAsync('notify.image'),
        ]);
        const title = String(titleSt?.val ?? 'ioBroker');
        const message = overrideMessage ?? String(msgSt?.val ?? '').trim();
        const icon = String(iconSt?.val ?? '');
        const image = String(imageSt?.val ?? '');
        if (!message) {
            this.log.warn('Cannot send TV notification: notify.message is empty.');
            return;
        }
        const res = await postNativeNotification(
            this.cfg.host,
            this.cfg.notifierSecret,
            title,
            message,
            { icon, image, port: this.cfg.notifierPort || NOTIFIER_PORT },
        );
        if (!res.ok) {
            this.log.warn(res.error ?? 'Failed to send TV notification');
        }
    }

    private async onMessage(obj: ioBroker.Message): Promise<void> {
        if (!obj) {
            return;
        }
        const reply = (payload: Record<string, unknown>): void => {
            if (obj.callback) {
                this.sendTo(obj.from, obj.command, payload, obj.callback);
            }
        };
        const msg = (obj.message && typeof obj.message === 'object' ? obj.message : {}) as Record<string, unknown>;
        const host = String(msg.host || this.cfg.host || '').trim();
        try {
            if (obj.command === 'pair') {
                if (!host) {
                    reply({ error: 'Bitte zuerst die TV IP-Adresse eingeben.' });
                    return;
                }
                const pairTv = new SamsungTV(host, {
                    name: String(msg.clientName || this.cfg.clientName || DEFAULT_CLIENT_NAME),
                });
                const token = await pairTv.pair();
                if (token) {
                    await this.saveNativeConfig({ token });
                }
                reply({ result: token ? `Gekoppelt! Token gespeichert.` : 'Verbunden (TV benötigt kein Token).' });
                return;
            }

            if (obj.command === 'ocfTriggerPin') {
                if (!host) {
                    reply({ error: 'Bitte zuerst die TV IP-Adresse eingeben.' });
                    return;
                }
                await triggerPin(host);
                reply({ result: 'PIN sollte jetzt auf dem TV angezeigt werden. Bitte eingeben und Onboard klicken.' });
                return;
            }

            if (obj.command === 'ocfOnboard') {
                const pin = String(msg.pin || this.cfg.ocfPin || '').trim();
                if (!host || !pin) {
                    reply({ error: 'TV IP-Adresse und PIN sind erforderlich.' });
                    return;
                }
                if (!this.ocfCloud) {
                    await this.startOcfCloud();
                }
                const { identity, accessToken, cis } = await this.ensureOcfIdentity();
                const obtUuid = this.cfg.ocfObtUuid || crypto.randomUUID();
                const res = await onboardTv(host, pin, {
                    obtUuid,
                    caDer: caCertDer(identity),
                    cloudUuid: identity.cloudUuid,
                    cis,
                    accessToken,
                });
                await this.saveNativeConfig({
                    ocfDeviceUuid: res.deviceUuid,
                    ocfObtUuid: res.obtUuid,
                    ocfOwnerPskHex: res.ownerPskHex,
                    ocfSecurePort: res.securePort,
                    ocfPin: '',
                });
                if (this.ocfCloud) {
                    this.ocfDevice = this.ocfCloud.allow('tv', accessToken, res.deviceUuid);
                }
                reply({ result: `OCF-Onboarding erfolgreich! TV (${res.deviceUuid}) verbindet sich nun lokal mit ${cis}.` });
                return;
            }

            if (obj.command === 'ocfRelease') {
                if (!host || !this.cfg.ocfObtUuid || !this.cfg.ocfOwnerPskHex) {
                    reply({ error: 'Keine gespeicherten OCF-Owner-Credentials vorhanden.' });
                    return;
                }
                await releaseTv(host, this.cfg.ocfObtUuid, this.cfg.ocfOwnerPskHex, this.cfg.ocfSecurePort || undefined);
                await this.saveNativeConfig({
                    ocfOwnerPskHex: '',
                    ocfDeviceUuid: '',
                });
                reply({ result: 'TV wurde wieder für SmartThings freigegeben.' });
                return;
            }

            if (obj.command === 'send' || obj.command === 'sendNotification' || obj.command === 'testNotification') {
                const secret = String(msg.notifierSecret || this.cfg.notifierSecret || '').trim();
                const port = Number(msg.notifierPort || this.cfg.notifierPort || NOTIFIER_PORT);
                const title = String(msg.title || 'ioBroker');
                const content = String(
                    msg.message ||
                        msg.text ||
                        (obj.command === 'testNotification' ? 'Test-Benachrichtigung von ioBroker!' : ''),
                ).trim();
                const icon = String(msg.icon || '');
                const image = String(msg.image || '');
                if (!host || !secret || !content) {
                    reply({ error: 'TV IP-Adresse, Notifier-Secret und Nachrichtentext sind erforderlich.' });
                    return;
                }
                const res = await postNativeNotification(host, secret, title, content, { icon, image, port });
                if (res.ok) {
                    reply({ result: 'Benachrichtigung an TV gesendet!' });
                } else {
                    reply({ error: res.error ?? 'Senden fehlgeschlagen.' });
                }
                return;
            }

            if (obj.command === 'sdbStartSignIn') {
                if (this.signInServer) {
                    this.signInServer.close();
                    this.signInServer = null;
                }
                const state = newSignInState();
                this.signInState = state;
                const url = signInUrl(state);
                this.signInServer = startSignInCallbackServer(
                    state,
                    (account) => {
                        this.signInServer = null;
                        void this.saveNativeConfig({ samsungAccountJson: JSON.stringify(account) });
                        this.log.info(`Samsung sign-in succeeded for ${account.email}`);
                    },
                    (err) => {
                        this.log.warn(`Samsung sign-in callback error: ${err.message}`);
                    },
                );
                reply({
                    result: `Login-Server auf Port 4794 gestartet. Bitte im Browser öffnen:\n${url}`,
                });
                return;
            }

            if (obj.command === 'sdbInstallApps') {
                if (!host) {
                    reply({ error: 'Bitte zuerst die TV IP-Adresse eingeben.' });
                    return;
                }
                const resultMsg = await this.installBundledApps(host, String(msg.sdbCallbackBody || this.cfg.sdbCallbackBody || ''));
                reply({ result: resultMsg });
                return;
            }

            if (obj.command === 'sdbUninstallApps') {
                if (!host) {
                    reply({ error: 'Bitte zuerst die TV IP-Adresse eingeben.' });
                    return;
                }
                const sdbKey = await this.ensureSdbKey();
                const sdb = new SdbClient(host, sdbKey);
                await sdb.connect();
                try {
                    await sdb.uninstall(SAMSTREAM_APP_ID);
                    await sdb.uninstall(NOTIFIER_APP_ID);
                } finally {
                    sdb.close();
                }
                reply({ result: 'Samstream-Apps wurden vom TV deinstalliert.' });
                return;
            }

            reply({ error: `Unknown command: ${obj.command}` });
        } catch (err) {
            reply({ error: String(err) });
        }
    }

    private async ensureSdbKey(): Promise<string> {
        if (this.cfg.sdbKeyPem) {
            return this.cfg.sdbKeyPem;
        }
        const keyPem = generateSdbKey();
        await this.saveNativeConfig({ sdbKeyPem: keyPem });
        return keyPem;
    }

    private parseJsonSafe<T>(raw: string | undefined): T | null {
        if (!raw) {
            return null;
        }
        try {
            return JSON.parse(raw) as T;
        } catch {
            return null;
        }
    }

    private async installBundledApps(host: string, callbackBody: string): Promise<string> {
        const pendingPatch: Partial<SamstreamConfig> = {};
        let sdbKey = this.cfg.sdbKeyPem;
        if (!sdbKey) {
            sdbKey = generateSdbKey();
            pendingPatch.sdbKeyPem = sdbKey;
        }

        const sdb = new SdbClient(host, sdbKey);
        await sdb.connect();
        try {
            const duid = await sdb.duid();
            const duidChanged = duid !== this.cfg.sdbDuid;
            if (duidChanged) {
                pendingPatch.sdbDuid = duid;
            }

            let certKeyPem = this.cfg.certKeyPem;
            let authorChain = this.parseJsonSafe<string[]>(this.cfg.authorChainJson);
            let distChain = this.parseJsonSafe<string[]>(this.cfg.distributorChainJson);
            let deviceProfileBase64 = this.cfg.deviceProfileBase64;

            if (!certKeyPem || !authorChain || !distChain || duidChanged) {
                let account: SamsungAccount | null = null;
                if (callbackBody.trim()) {
                    account = parseCallbackBody(callbackBody.trim(), this.signInState ?? undefined);
                    pendingPatch.samsungAccountJson = JSON.stringify(account);
                    pendingPatch.sdbCallbackBody = '';
                } else {
                    account = this.parseJsonSafe<SamsungAccount>(this.cfg.samsungAccountJson);
                }
                if (!account) {
                    throw new Error(
                        'Kein Samsung-Account-Token vorhanden. Bitte zuerst "1. Samsung-Login starten" ausführen oder den Callback-Body einfügen.',
                    );
                }

                if (!certKeyPem) {
                    certKeyPem = generateCertKeyPem();
                    pendingPatch.certKeyPem = certKeyPem;
                }
                const caDir = path.resolve(__dirname, '..', 'assets', 'ca');
                const issued = await requestCertificates(account, certKeyPem, [duid], caDir);
                authorChain = issued.author.chainPem;
                distChain = issued.distributor.chainPem;
                deviceProfileBase64 = issued.deviceProfileBase64;
                pendingPatch.authorChainJson = JSON.stringify(authorChain);
                pendingPatch.distributorChainJson = JSON.stringify(distChain);
                pendingPatch.deviceProfileBase64 = deviceProfileBase64;
            }

            let tvSecret = this.cfg.notifierSecret;
            if (!tvSecret) {
                tvSecret = crypto.randomBytes(24).toString('hex');
                pendingPatch.notifierSecret = tvSecret;
            }

            const author: SigningIdentity = { keyPem: certKeyPem, chainPem: authorChain };
            const distributor: SigningIdentity = { keyPem: certKeyPem, chainPem: distChain };
            const deviceProfile = deviceProfileBase64 ? Buffer.from(deviceProfileBase64, 'base64') : undefined;

            const bundledDir = path.resolve(__dirname, '..', 'assets', 'bundled');
            const wgtRaw = fs.readFileSync(path.join(bundledDir, 'samstream.wgt'));
            const tpkRaw = fs.readFileSync(path.join(bundledDir, 'notifier.tpk'));

            const wgtStamped = stampWebAppSettings(wgtRaw, { tv_secret: tvSecret });
            const wgtSigned = signPackage(wgtStamped, author, distributor);
            await sdb.install(wgtSigned, SAMSTREAM_APP_ID, deviceProfile, '.wgt');

            const tpkStamped = stampNotifierKey(tpkRaw, tvSecret);
            const tpkSigned = signPackage(tpkStamped, author, distributor);
            await sdb.install(tpkSigned, NOTIFIER_APP_ID, deviceProfile, '.tpk');

            if (Object.keys(pendingPatch).length > 0) {
                await this.saveNativeConfig(pendingPatch);
            }

            return `Samstream-WebApp & Notifier erfolgreich auf TV (DUID: ${duid}) installiert! Notifier-Secret wurde automatisch gespeichert.`;
        } finally {
            sdb.close();
        }
    }

    private async onUnload(callback: () => void): Promise<void> {
        try {
            if (this.signInServer) {
                this.signInServer.close();
                this.signInServer = null;
            }
            if (this.pollTimer) {
                this.clearInterval(this.pollTimer);
                this.pollTimer = undefined;
            }
            this.tv?.close();
            await this.ocfCloud?.stop();
        } finally {
            callback();
        }
    }

    private async ensureObjects(): Promise<void> {
        const channels: Array<[string, string]> = [
            ['info', 'Information'],
            ['control', 'Control'],
            ['status', 'Status'],
            ['notify', 'Notifications'],
        ];
        for (const [id, name] of channels) {
            await this.setObjectNotExistsAsync(id, { type: 'channel', common: { name }, native: {} });
        }

        const states: Array<[string, ioBroker.StateCommon]> = [
            ['info.name', { name: 'TV Name', type: 'string', role: 'info.name', read: true, write: false }],
            ['info.modelName', { name: 'Model Name', type: 'string', role: 'text', read: true, write: false }],
            ['info.modelCode', { name: 'Model Code', type: 'string', role: 'text', read: true, write: false }],
            ['info.firmware', { name: 'Firmware', type: 'string', role: 'info.firmware', read: true, write: false }],
            ['info.mac', { name: 'MAC Address', type: 'string', role: 'info.mac', read: true, write: false }],
            ['info.os', { name: 'OS Version', type: 'string', role: 'text', read: true, write: false }],
            ['info.frameTv', { name: 'The Frame TV', type: 'boolean', role: 'indicator', read: true, write: false }],

            ['control.power', { name: 'Power', type: 'boolean', role: 'switch.power', read: true, write: true }],
            ['control.volume', { name: 'Volume', type: 'number', role: 'level.volume', min: 0, max: 100, read: true, write: true }],
            ['control.mute', { name: 'Mute', type: 'boolean', role: 'media.mute', read: true, write: true }],
            ['control.key', { name: 'Send Remote Key', type: 'string', role: 'text', read: true, write: true }],
            ['control.text', { name: 'Send Keyboard Text', type: 'string', role: 'text', read: true, write: true }],
            ['control.launchApp', { name: 'Launch App (ID or Name)', type: 'string', role: 'text', read: true, write: true }],
            ['control.closeApp', { name: 'Close App (ID)', type: 'string', role: 'text', read: true, write: true }],
            ['control.source', { name: 'Input Source', type: 'string', role: 'media.input', read: true, write: true }],
            ['control.pictureMode', { name: 'Picture Mode', type: 'string', role: 'text', read: true, write: true }],
            ['control.soundMode', { name: 'Sound Mode', type: 'string', role: 'text', read: true, write: true }],
            ['control.soundOutput', { name: 'Sound Output', type: 'string', role: 'text', read: true, write: true }],
            ['control.wakeOnLan', { name: 'Wake-on-LAN', type: 'boolean', role: 'button', read: false, write: true }],

            ['status.appId', { name: 'Foreground App ID', type: 'string', role: 'text', read: true, write: false }],
            ['status.appName', { name: 'Foreground App Name', type: 'string', role: 'text', read: true, write: false }],
            ['status.contentInput', { name: 'Content Input Type', type: 'string', role: 'text', read: true, write: false }],
            ['status.contentTitle', { name: 'Content Title', type: 'string', role: 'media.title', read: true, write: false }],
            ['status.channelNumber', { name: 'Channel Number', type: 'string', role: 'text', read: true, write: false }],
            ['status.channelName', { name: 'Channel Name', type: 'string', role: 'media.channel', read: true, write: false }],
            ['status.illuminance', { name: 'Ambient Illuminance (lux)', type: 'number', role: 'value.brightness', unit: 'lx', read: true, write: false }],
            ['status.energySaving', { name: 'Energy Saving Active', type: 'boolean', role: 'indicator', read: true, write: false }],
            ['status.motion', { name: 'Motion Detected', type: 'boolean', role: 'sensor.motion', read: true, write: false }],
            ['status.remoteBattery', { name: 'Remote Battery', type: 'number', role: 'value.battery', unit: '%', read: true, write: false }],
            ['status.wifiRssi', { name: 'Wi-Fi RSSI', type: 'number', role: 'value', unit: 'dBm', read: true, write: false }],
            ['status.sourcesJson', { name: 'Available Sources (JSON)', type: 'string', role: 'json', read: true, write: false }],

            ['notify.title', { name: 'Notification Title', type: 'string', role: 'text', read: true, write: true, def: 'ioBroker' }],
            ['notify.message', { name: 'Notification Message (write to send)', type: 'string', role: 'text', read: true, write: true, def: '' }],
            ['notify.icon', { name: 'Notification Icon (optional)', type: 'string', role: 'text', read: true, write: true, def: '' }],
            ['notify.image', { name: 'Notification Image URL (optional)', type: 'string', role: 'text.url', read: true, write: true, def: '' }],
            ['notify.send', { name: 'Send Notification', type: 'boolean', role: 'button', read: false, write: true }],
        ];

        for (const [id, common] of states) {
            await this.setObjectNotExistsAsync(id, { type: 'state', common, native: {} });
        }
    }
}

if (require.main !== module) {
    module.exports = (options: Partial<utils.AdapterOptions>) => new SamstreamAdapter(options);
} else {
    (() => new SamstreamAdapter())();
}
