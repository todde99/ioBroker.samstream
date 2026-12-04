import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { SamstreamError } from '../tv/constants.js';

const DSIG_NS = 'http://www.w3.org/2000/09/xmldsig#';
const DSP_NS = 'http://www.w3.org/2009/xmldsig-properties';
const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const C14N_11 = 'http://www.w3.org/2006/12/xml-c14n11';
const RSA_SHA512 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512';
const SHA512 = 'http://www.w3.org/2001/04/xmlenc#sha512';

const AUTHOR_FILE = 'author-signature.xml';
const DISTRIBUTOR_FILE = 'signature1.xml';
const SIGNATURE_FILES_RE = /(^|\/)(author-signature|signature\d+)\.xml$/i;
const NOTIFIER_KEY_FILE = 'res/shared.key';

export class SigningError extends SamstreamError {
    constructor(message: string) {
        super(message);
        this.name = 'SigningError';
    }
}

export interface SigningIdentity {
    keyPem: string;
    /** PEM-encoded certificates (leaf first, intermediates after, no root). */
    chainPem: string[];
}

function pemToDer(pem: string): Buffer {
    const b64 = pem
        .replace(/-----BEGIN [^-]+-----/g, '')
        .replace(/-----END [^-]+-----/g, '')
        .replace(/\s+/g, '');
    return Buffer.from(b64, 'base64');
}

function attrEscape(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/"/g, '&quot;')
        .replace(/\t/g, '&#x9;')
        .replace(/\n/g, '&#xA;')
        .replace(/\r/g, '&#xD;');
}

function uriEncode(name: string): string {
    return name
        .split('/')
        .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()))
        .join('/');
}

function sha512Base64(data: Buffer): string {
    return crypto.createHash('sha512').update(data).digest('base64');
}

function referenceXml(uri: string, digest: string, transform?: string): string {
    const transforms = transform ? `<Transforms><Transform Algorithm="${transform}"></Transform></Transforms>` : '';
    return `<Reference URI="${attrEscape(uri)}">${transforms}<DigestMethod Algorithm="${SHA512}"></DigestMethod><DigestValue>${digest}</DigestValue></Reference>`;
}

function propObject(signatureId: string, role: string): string {
    const prop = (propId: string, element: string, uri?: string): string => {
        const uriAttr = uri ? ` URI="${attrEscape(uri)}"` : '';
        return `<SignatureProperty Id="${propId}" Target="#${signatureId}"><dsp:${element}${uriAttr}></dsp:${element}></SignatureProperty>`;
    };
    return (
        '<Object Id="prop">' +
        `<SignatureProperties xmlns:dsp="${DSP_NS}">` +
        prop('profile', 'Profile', 'http://www.w3.org/ns/widgets-digsig#profile') +
        prop('role', 'Role', `http://www.w3.org/ns/widgets-digsig#role-${role}`) +
        prop('identifier', 'Identifier') +
        '</SignatureProperties></Object>'
    );
}

function signatureXml(
    signatureId: string,
    role: string,
    files: Array<[string, Buffer]>,
    identity: SigningIdentity,
): Buffer {
    const sorted = [...files].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    let references = sorted.map(([name, data]) => referenceXml(uriEncode(name), sha512Base64(data))).join('');
    const prop = propObject(signatureId, role);
    const propCanonical = prop.replace('<Object ', `<Object xmlns="${DSIG_NS}" `);
    references += referenceXml('#prop', sha512Base64(Buffer.from(propCanonical, 'utf-8')), C14N_11);

    const signedInfoBody =
        `<CanonicalizationMethod Algorithm="${EXC_C14N}"></CanonicalizationMethod>` +
        `<SignatureMethod Algorithm="${RSA_SHA512}"></SignatureMethod>` +
        references;
    const signedInfoCanonical = `<SignedInfo xmlns="${DSIG_NS}">${signedInfoBody}</SignedInfo>`;
    const signature = crypto.sign('sha512', Buffer.from(signedInfoCanonical, 'utf-8'), identity.keyPem).toString('base64');

    const certificates = identity.chainPem
        .map((pem) => {
            const b64 = pemToDer(pem).toString('base64');
            const wrapped = (b64.match(/.{1,76}/g) ?? []).join('\n');
            return `<X509Certificate>\n${wrapped}\n</X509Certificate>`;
        })
        .join('');

    return Buffer.from(
        `<Signature xmlns="${DSIG_NS}" Id="${signatureId}">` +
            `<SignedInfo>${signedInfoBody}</SignedInfo>` +
            `<SignatureValue>${signature}</SignatureValue>` +
            `<KeyInfo><X509Data>${certificates}</X509Data></KeyInfo>` +
            prop +
            '</Signature>',
        'utf-8',
    );
}

/** Sign a `.wgt` or `.tpk` Tizen archive with author and distributor signatures. */
export function signPackage(pkgBytes: Buffer, author: SigningIdentity, distributor: SigningIdentity): Buffer {
    let zip: AdmZip;
    try {
        zip = new AdmZip(pkgBytes);
    } catch (err) {
        throw new SigningError(`Not a valid zip/.wgt/.tpk package: ${String(err)}`);
    }

    const files: Array<[string, Buffer]> = [];
    for (const entry of zip.getEntries()) {
        if (!entry.isDirectory && !SIGNATURE_FILES_RE.test(entry.entryName)) {
            files.push([entry.entryName, entry.getData()]);
        }
    }

    const authorXml = signatureXml('AuthorSignature', 'author', files, author);
    const distributorXml = signatureXml(
        'DistributorSignature',
        'distributor',
        [[AUTHOR_FILE, authorXml], ...files],
        distributor,
    );

    const out = new AdmZip();
    out.addFile(AUTHOR_FILE, authorXml);
    out.addFile(DISTRIBUTOR_FILE, distributorXml);
    for (const [name, data] of files) {
        out.addFile(name, data);
    }
    return out.toBuffer();
}

/** Stamp `res/shared.key` into `notifier.tpk` before signing. */
export function stampNotifierKey(tpkBytes: Buffer, secret: string): Buffer {
    const zip = new AdmZip(tpkBytes);
    zip.deleteFile(NOTIFIER_KEY_FILE);
    zip.addFile(NOTIFIER_KEY_FILE, Buffer.from(secret, 'utf-8'));
    return zip.toBuffer();
}

/** Stamp `samstream.json` into `samstream.wgt` (used by the web app to know tv_secret). */
export function stampWebAppSettings(wgtBytes: Buffer, settings: Record<string, unknown>): Buffer {
    const zip = new AdmZip(wgtBytes);
    zip.deleteFile('samstream.json');
    zip.addFile('samstream.json', Buffer.from(JSON.stringify(settings), 'utf-8'));
    return zip.toBuffer();
}
