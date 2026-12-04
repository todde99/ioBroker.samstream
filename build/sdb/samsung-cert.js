"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SamsungCertError = exports.CALLBACK_PORT = void 0;
exports.newSignInState = newSignInState;
exports.signInUrl = signInUrl;
exports.parseCallbackBody = parseCallbackBody;
exports.generateCertKeyPem = generateCertKeyPem;
exports.requestCertificates = requestCertificates;
exports.startSignInCallbackServer = startSignInCallbackServer;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_http_1 = __importDefault(require("node:http"));
const node_path_1 = __importDefault(require("node:path"));
const x509 = __importStar(require("@peculiar/x509"));
const constants_js_1 = require("../tv/constants.js");
x509.cryptoProvider.set(node_crypto_1.default.webcrypto);
const SIGN_IN_GATE = 'https://account.samsung.com/accounts/be1dce529476c1a6d407c4c7578c31bd/signInGate';
const CLIENT_ID = 'v285zxnl3h';
exports.CALLBACK_PORT = 4794;
const CALLBACK_PATH = '/signin/callback';
const CALLBACK_URL = `http://localhost:${exports.CALLBACK_PORT}${CALLBACK_PATH}`;
const AUTHOR_URL = 'https://svdca.samsungqbe.com/apis/v3/authors';
const DISTRIBUTOR_PROFILE_URL = 'https://svdca.samsungqbe.com/apis/v1/distributors';
const DISTRIBUTOR_URL = 'https://svdca.samsungqbe.com/apis/v3/distributors';
const AUTHOR_CA = 'vd_tizen_dev_author_ca.cer';
const DISTRIBUTOR_CA = 'vd_tizen_dev_public2.crt';
class SamsungCertError extends constants_js_1.SamstreamError {
    constructor(message) {
        super(message);
        this.name = 'SamsungCertError';
    }
}
exports.SamsungCertError = SamsungCertError;
function newSignInState() {
    return node_crypto_1.default.randomBytes(24).toString('base64url');
}
function signInUrl(state) {
    return (`${SIGN_IN_GATE}?locale=&clientId=${CLIENT_ID}` +
        `&redirect_uri=${encodeURIComponent(CALLBACK_URL)}` +
        `&state=${encodeURIComponent(state)}&tokenType=TOKEN`);
}
function parseCallbackBody(body, expectedState) {
    let rawJson = body.trim();
    if (!rawJson.startsWith('{')) {
        const params = new URLSearchParams(body);
        rawJson = params.get('code') ?? '';
        const formState = params.get('state');
        if (expectedState && formState && formState !== expectedState) {
            throw new SamsungCertError('Samsung sign-in answer does not belong to this request');
        }
    }
    let payload;
    try {
        payload = JSON.parse(rawJson);
    }
    catch {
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
function generateCertKeyPem() {
    const { privateKey } = node_crypto_1.default.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicExponent: 65537,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    return privateKey;
}
function pemToDer(pem) {
    const b64 = pem
        .replace(/-----BEGIN [^-]+-----/g, '')
        .replace(/-----END [^-]+-----/g, '')
        .replace(/\s+/g, '');
    return Buffer.from(b64, 'base64');
}
async function importRsaKeyPair(privateKeyPem) {
    const priv = await node_crypto_1.default.webcrypto.subtle.importKey('pkcs8', new Uint8Array(pemToDer(privateKeyPem)), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['sign']);
    const pubSpki = node_crypto_1.default.createPublicKey(privateKeyPem).export({ type: 'spki', format: 'der' });
    const pub = await node_crypto_1.default.webcrypto.subtle.importKey('spki', new Uint8Array(pubSpki), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['verify']);
    return { privateKey: priv, publicKey: pub };
}
async function createAuthorCsr(keyPem, name = 'Samstream') {
    const keys = await importRsaKeyPair(keyPem);
    const csr = await x509.Pkcs10CertificateRequestGenerator.create({
        name: `CN=${name}`,
        keys,
        signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    });
    return Buffer.from(csr.toString('pem') + '\n', 'utf-8');
}
async function createDistributorCsr(keyPem, duids, email) {
    const keys = await importRsaKeyPair(keyPem);
    const sanValues = [
        { type: 'url', value: 'URN:tizen:packageid=' },
        ...duids.map((d) => ({ type: 'url', value: `URN:tizen:deviceid=${d}` })),
    ];
    const csr = await x509.Pkcs10CertificateRequestGenerator.create({
        name: `CN=TizenSDK, E=${email}`,
        keys,
        signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        extensions: [new x509.SubjectAlternativeNameExtension(sanValues)],
    });
    return Buffer.from(csr.toString('pem') + '\n', 'utf-8');
}
function derOrPemToPem(data) {
    const text = data.toString('utf-8');
    if (text.includes('-----BEGIN')) {
        return text;
    }
    const b64 = data.toString('base64');
    const lines = b64.match(/.{1,64}/g) ?? [];
    return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
}
function loadSamsungCa(caDir, fileName) {
    const data = node_fs_1.default.readFileSync(node_path_1.default.join(caDir, fileName));
    return derOrPemToPem(data);
}
async function postCsr(url, account, fileName, csrBytes, extra = {}) {
    const form = new FormData();
    form.append('access_token', account.accessToken);
    form.append('user_id', account.userId);
    for (const [k, v] of Object.entries(extra)) {
        form.append(k, v);
    }
    form.append('platform', 'VD');
    form.append('csr', new Blob([new Uint8Array(csrBytes)], { type: 'application/octet-stream' }), fileName);
    let resp;
    try {
        resp = await fetch(url, {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(60_000),
        });
    }
    catch (err) {
        throw new SamsungCertError(`Cannot reach Samsung certificate service: ${String(err)}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (resp.status !== 200) {
        throw new SamsungCertError(`Samsung refused certificate request (${resp.status}): ${buf.toString('utf-8').slice(0, 300)}`);
    }
    return buf;
}
async function requestCertificates(account, keyPem, duids, caDir) {
    const authCsr = await createAuthorCsr(keyPem);
    const authorDer = await postCsr(AUTHOR_URL, account, 'author.csr', authCsr);
    const author = {
        keyPem,
        chainPem: [derOrPemToPem(authorDer), loadSamsungCa(caDir, AUTHOR_CA)],
    };
    const distCsr = await createDistributorCsr(keyPem, duids, account.email);
    const fields = { privilege_level: 'public', developer_type: 'Individual' };
    const profile = await postCsr(DISTRIBUTOR_PROFILE_URL, account, 'distributor.csr', distCsr, fields);
    const distDer = await postCsr(DISTRIBUTOR_URL, account, 'distributor.csr', distCsr, fields);
    const distributor = {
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
function startSignInCallbackServer(expectedState, onSuccess, onError) {
    const server = node_http_1.default.createServer((req, res) => {
        if (req.method === 'POST' && req.url?.startsWith(CALLBACK_PATH)) {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf-8');
                try {
                    const account = parseCallbackBody(body, expectedState);
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    res.end('<html><body><h2>Samsung-Anmeldung erfolgreich!</h2><p>Du kannst dieses Fenster schlie&szlig;en und zu ioBroker zur&uuml;ckkehren.</p></body></html>');
                    server.close();
                    onSuccess(account);
                }
                catch (err) {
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
    server.listen(exports.CALLBACK_PORT, '0.0.0.0');
    return server;
}
