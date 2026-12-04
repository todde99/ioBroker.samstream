import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import * as x509 from '@peculiar/x509';
import { SamstreamError } from '../tv/constants.js';
import type { SigningIdentity } from './signing.js';

x509.cryptoProvider.set(crypto.webcrypto as unknown as Parameters<typeof x509.cryptoProvider.set>[0]);

const SIGN_IN_GATE = 'https://account.samsung.com/accounts/be1dce529476c1a6d407c4c7578c31bd/signInGate';
const CLIENT_ID = 'v285zxnl3h';
export const CALLBACK_PORT = 4794;
const CALLBACK_PATH = '/signin/callback';
const CALLBACK_URL = `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`;

const AUTHOR_URL = 'https://svdca.samsungqbe.com/apis/v3/authors';
const DISTRIBUTOR_PROFILE_URL = 'https://svdca.samsungqbe.com/apis/v1/distributors';
const DISTRIBUTOR_URL = 'https://svdca.samsungqbe.com/apis/v3/distributors';

const AUTHOR_CA = 'vd_tizen_dev_author_ca.cer';
const DISTRIBUTOR_CA = 'vd_tizen_dev_public2.crt';

export class SamsungCertError extends SamstreamError {
    constructor(message: string) {
        super(message);
        this.name = 'SamsungCertError';
    }
}

export interface SamsungAccount {
    accessToken: string;
    userId: string;
    email: string;
}

export interface IssuedCertificates {
    author: SigningIdentity;
    distributor: SigningIdentity;
    duids: string[];
    deviceProfileBase64: string;
}

export function newSignInState(): string {
    return crypto.randomBytes(24).toString('base64url');
}

export function signInUrl(state: string): string {
    return (
        `${SIGN_IN_GATE}?locale=&clientId=${CLIENT_ID}` +
        `&redirect_uri=${encodeURIComponent(CALLBACK_URL)}` +
        `&state=${encodeURIComponent(state)}&tokenType=TOKEN`
    );
}

export function parseCallbackBody(body: string, expectedState?: string): SamsungAccount {
    let rawJson = body.trim();
    if (!rawJson.startsWith('{')) {
        const params = new URLSearchParams(body);
        rawJson = params.get('code') ?? '';
        const formState = params.get('state');
        if (expectedState && formState && formState !== expectedState) {
            throw new SamsungCertError('Samsung sign-in answer does not belong to this request');
        }
    }
    let payload: Record<string, unknown>;
    try {
        payload = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
        throw new SamsungCertError('Samsung sign-in sent no valid account JSON');
    }
    if (!payload || typeof payload !== 'object') {
        throw new SamsungCertError('Samsung sign-in sent no account data');
    }
    if (expectedState && typeof payload.state === 'string' && payload.state !== expectedState) {
        throw new SamsungCertError('Samsung sign-in state mismatch');
    }
    const accessToken = String(payload.access_token ?? '');
    const userId = String(payload.userId ?? '');
    const email = String(payload.inputEmailID ?? '');
    if (!accessToken || !userId) {
        throw new SamsungCertError('Samsung sign-in did not return an access_token / userId');
    }
    if (!email) {
        throw new SamsungCertError('The Samsung account has no email address (inputEmailID)');
    }
    return { accessToken, userId, email };
}

export function generateCertKeyPem(): string {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicExponent: 65537,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    return privateKey;
}

function pemToDer(pem: string): Buffer {
    const b64 = pem
        .replace(/-----BEGIN [^-]+-----/g, '')
        .replace(/-----END [^-]+-----/g, '')
        .replace(/\s+/g, '');
    return Buffer.from(b64, 'base64');
}

async function importRsaKeyPair(privateKeyPem: string): Promise<CryptoKeyPair> {
    const priv = await crypto.webcrypto.subtle.importKey(
        'pkcs8',
        new Uint8Array(pemToDer(privateKeyPem)),
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        true,
        ['sign'],
    );
    const pubSpki = crypto.createPublicKey(privateKeyPem).export({ type: 'spki', format: 'der' });
    const pub = await crypto.webcrypto.subtle.importKey(
        'spki',
        new Uint8Array(pubSpki),
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        true,
        ['verify'],
    );
    return { privateKey: priv, publicKey: pub };
}

async function createAuthorCsr(keyPem: string, name = 'Samstream'): Promise<Buffer> {
    const keys = await importRsaKeyPair(keyPem);
    const csr = await x509.Pkcs10CertificateRequestGenerator.create({
        name: `CN=${name}`,
        keys,
        signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    });
    return Buffer.from(csr.toString('pem') + '\n', 'utf-8');
}

async function createDistributorCsr(keyPem: string, duids: string[], email: string): Promise<Buffer> {
    const keys = await importRsaKeyPair(keyPem);
    const sanValues: Array<{ type: 'url'; value: string }> = [
        { type: 'url', value: 'URN:tizen:packageid=' },
        ...duids.map((d) => ({ type: 'url' as const, value: `URN:tizen:deviceid=${d}` })),
    ];
    const csr = await x509.Pkcs10CertificateRequestGenerator.create({
        name: `CN=TizenSDK, E=${email}`,
        keys,
        signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        extensions: [new x509.SubjectAlternativeNameExtension(sanValues)],
    });
    return Buffer.from(csr.toString('pem') + '\n', 'utf-8');
}

function derOrPemToPem(data: Buffer): string {
    const text = data.toString('utf-8');
    if (text.includes('-----BEGIN')) {
        return text;
    }
    const b64 = data.toString('base64');
    const lines = b64.match(/.{1,64}/g) ?? [];
    return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
}

function loadSamsungCa(caDir: string, fileName: string): string {
    const data = fs.readFileSync(path.join(caDir, fileName));
    return derOrPemToPem(data);
}

async function postCsr(
    url: string,
    account: SamsungAccount,
    fileName: string,
    csrBytes: Buffer,
    extra: Record<string, string> = {},
): Promise<Buffer> {
    const form = new FormData();
    form.append('access_token', account.accessToken);
    form.append('user_id', account.userId);
    for (const [k, v] of Object.entries(extra)) {
        form.append(k, v);
    }
    form.append('platform', 'VD');
    form.append('csr', new Blob([new Uint8Array(csrBytes)], { type: 'application/octet-stream' }), fileName);

    let resp: Response;
    try {
        resp = await fetch(url, {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(60_000),
        });
    } catch (err) {
        throw new SamsungCertError(`Cannot reach Samsung certificate service: ${String(err)}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (resp.status !== 200) {
        throw new SamsungCertError(`Samsung refused certificate request (${resp.status}): ${buf.toString('utf-8').slice(0, 300)}`);
    }
    return buf;
}

export async function requestCertificates(
    account: SamsungAccount,
    keyPem: string,
    duids: string[],
    caDir: string,
): Promise<IssuedCertificates> {
    const authCsr = await createAuthorCsr(keyPem);
    const authorDer = await postCsr(AUTHOR_URL, account, 'author.csr', authCsr);
    const author: SigningIdentity = {
        keyPem,
        chainPem: [derOrPemToPem(authorDer), loadSamsungCa(caDir, AUTHOR_CA)],
    };

    const distCsr = await createDistributorCsr(keyPem, duids, account.email);
    const fields = { privilege_level: 'public', developer_type: 'Individual' };
    const profile = await postCsr(DISTRIBUTOR_PROFILE_URL, account, 'distributor.csr', distCsr, fields);
    const distDer = await postCsr(DISTRIBUTOR_URL, account, 'distributor.csr', distCsr, fields);
    const distributor: SigningIdentity = {
        keyPem,
        chainPem: [derOrPemToPem(distDer), loadSamsungCa(caDir, DISTRIBUTOR_CA)],
    };

    return {
        author,
        distributor,
        duids,
        deviceProfileBase64: profile.toString('base64'),
    };
}

/** Temporary localhost:4794 server to catch Samsung SignInGate POST callback. */
export function startSignInCallbackServer(
    expectedState: string,
    onSuccess: (account: SamsungAccount) => void,
    onError: (err: Error) => void,
): http.Server {
    const server = http.createServer((req, res) => {
        if (req.method === 'POST' && req.url?.startsWith(CALLBACK_PATH)) {
            const chunks: Buffer[] = [];
            req.on('data', (c: Buffer) => chunks.push(c));
            req.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf-8');
                try {
                    const account = parseCallbackBody(body, expectedState);
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    res.end('<html><body><h2>Samsung-Anmeldung erfolgreich!</h2><p>Du kannst dieses Fenster schlie&szlig;en und zu ioBroker zur&uuml;ckkehren.</p></body></html>');
                    server.close();
                    onSuccess(account);
                } catch (err) {
                    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end(String(err));
                    onError(err instanceof Error ? err : new Error(String(err)));
                }
            });
            return;
        }
        res.writeHead(404);
        res.end();
    });
    server.on('error', (err) => {
        onError(err);
    });
    server.listen(CALLBACK_PORT, '0.0.0.0');
    return server;
}
