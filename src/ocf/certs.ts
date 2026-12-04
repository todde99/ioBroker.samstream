import crypto from 'node:crypto';
import net from 'node:net';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(crypto.webcrypto as unknown as Parameters<typeof x509.cryptoProvider.set>[0]);

const CA_NAME = 'Samstream Local Cloud CA';
const TEN_YEARS_MS = 3650 * 24 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export interface CloudIdentity {
    cloudUuid: string;
    caCertPem: string;
    caKeyPem: string;
}

export interface ServerCredentials {
    chainPem: string;
    keyPem: string;
}

function pemToDer(pem: string): Buffer {
    const b64 = pem
        .replace(/-----BEGIN [^-]+-----/g, '')
        .replace(/-----END [^-]+-----/g, '')
        .replace(/\s+/g, '');
    return Buffer.from(b64, 'base64');
}

function derToPem(der: ArrayBuffer | Uint8Array, label: string): string {
    const b64 = Buffer.from(der instanceof ArrayBuffer ? new Uint8Array(der) : der).toString('base64');
    const lines = b64.match(/.{1,64}/g) ?? [];
    return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

export function caCertDer(identity: CloudIdentity): Buffer {
    return pemToDer(identity.caCertPem);
}

/** Generate a new ECDSA P-256 CA and cloud UUID. */
export async function generateIdentity(cloudUuid?: string): Promise<CloudIdentity> {
    const uuid = cloudUuid || crypto.randomUUID();
    const keys = await crypto.webcrypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
    );
    const now = Date.now();
    const cert = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: crypto.randomBytes(16).toString('hex'),
        name: `CN=${CA_NAME}`,
        notBefore: new Date(now - ONE_DAY_MS),
        notAfter: new Date(now + TEN_YEARS_MS),
        signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
        keys,
        extensions: [
            new x509.BasicConstraintsExtension(true, 0, true),
            await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
            new x509.KeyUsagesExtension(
                x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
                true,
            ),
        ],
    });

    const pkcs8 = await crypto.webcrypto.subtle.exportKey('pkcs8', keys.privateKey);
    return {
        cloudUuid: uuid,
        caCertPem: cert.toString('pem') + '\n',
        caKeyPem: derToPem(pkcs8, 'PRIVATE KEY'),
    };
}

/** Issue a server certificate (chain PEM + key PEM) with CN = cloudUuid and SAN = host. */
export async function issueServerCertificate(
    identity: CloudIdentity,
    host: string,
): Promise<ServerCredentials> {
    const caCert = new x509.X509Certificate(identity.caCertPem);
    const caPrivateKey = await crypto.webcrypto.subtle.importKey(
        'pkcs8',
        new Uint8Array(pemToDer(identity.caKeyPem)),
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign'],
    );

    const leafKeys = await crypto.webcrypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
    );

    const sanValue = net.isIP(host) !== 0 ? { type: 'ip' as const, value: host } : { type: 'dns' as const, value: host };
    const now = Date.now();
    const cert = await x509.X509CertificateGenerator.create({
        serialNumber: crypto.randomBytes(16).toString('hex'),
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

    const pkcs8 = await crypto.webcrypto.subtle.exportKey('pkcs8', leafKeys.privateKey);
    return {
        chainPem: `${cert.toString('pem')}\n${identity.caCertPem}`,
        keyPem: derToPem(pkcs8, 'PRIVATE KEY'),
    };
}
