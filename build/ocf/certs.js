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
exports.caCertDer = caCertDer;
exports.generateIdentity = generateIdentity;
exports.issueServerCertificate = issueServerCertificate;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_net_1 = __importDefault(require("node:net"));
const x509 = __importStar(require("@peculiar/x509"));
x509.cryptoProvider.set(node_crypto_1.default.webcrypto);
const CA_NAME = 'Samstream Local Cloud CA';
const TEN_YEARS_MS = 3650 * 24 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
function pemToDer(pem) {
    const b64 = pem
        .replace(/-----BEGIN [^-]+-----/g, '')
        .replace(/-----END [^-]+-----/g, '')
        .replace(/\s+/g, '');
    return Buffer.from(b64, 'base64');
}
function derToPem(der, label) {
    const b64 = Buffer.from(der instanceof ArrayBuffer ? new Uint8Array(der) : der).toString('base64');
    const lines = b64.match(/.{1,64}/g) ?? [];
    return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}
function caCertDer(identity) {
    return pemToDer(identity.caCertPem);
}
/** Generate a new ECDSA P-256 CA and cloud UUID. */
async function generateIdentity(cloudUuid) {
    const uuid = cloudUuid || node_crypto_1.default.randomUUID();
    const keys = await node_crypto_1.default.webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const now = Date.now();
    const cert = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: node_crypto_1.default.randomBytes(16).toString('hex'),
        name: `CN=${CA_NAME}`,
        notBefore: new Date(now - ONE_DAY_MS),
        notAfter: new Date(now + TEN_YEARS_MS),
        signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
        keys,
        extensions: [
            new x509.BasicConstraintsExtension(true, 0, true),
            await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
            new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
        ],
    });
    const pkcs8 = await node_crypto_1.default.webcrypto.subtle.exportKey('pkcs8', keys.privateKey);
    return {
        cloudUuid: uuid,
        caCertPem: cert.toString('pem') + '\n',
        caKeyPem: derToPem(pkcs8, 'PRIVATE KEY'),
    };
}
/** Issue a server certificate (chain PEM + key PEM) with CN = cloudUuid and SAN = host. */
async function issueServerCertificate(identity, host) {
    const caCert = new x509.X509Certificate(identity.caCertPem);
    const caPrivateKey = await node_crypto_1.default.webcrypto.subtle.importKey('pkcs8', new Uint8Array(pemToDer(identity.caKeyPem)), { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
    const leafKeys = await node_crypto_1.default.webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const sanValue = node_net_1.default.isIP(host) !== 0 ? { type: 'ip', value: host } : { type: 'dns', value: host };
    const now = Date.now();
    const cert = await x509.X509CertificateGenerator.create({
        serialNumber: node_crypto_1.default.randomBytes(16).toString('hex'),
        subject: `CN=${identity.cloudUuid}`,
        issuer: caCert.subject,
        notBefore: new Date(now - ONE_DAY_MS),
        notAfter: new Date(now + TEN_YEARS_MS),
        signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
        publicKey: leafKeys.publicKey,
        signingKey: caPrivateKey,
        extensions: [
            new x509.SubjectAlternativeNameExtension([sanValue]),
            await x509.AuthorityKeyIdentifierExtension.create(caCert),
            await x509.SubjectKeyIdentifierExtension.create(leafKeys.publicKey),
            new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
        ],
    });
    const pkcs8 = await node_crypto_1.default.webcrypto.subtle.exportKey('pkcs8', leafKeys.privateKey);
    return {
        chainPem: `${cert.toString('pem')}\n${identity.caCertPem}`,
        keyPem: derToPem(pkcs8, 'PRIVATE KEY'),
    };
}
