import { SamstreamError } from '../tv/constants.js';
export declare class SigningError extends SamstreamError {
    constructor(message: string);
}
export interface SigningIdentity {
    keyPem: string;
    /** PEM-encoded certificates (leaf first, intermediates after, no root). */
    chainPem: string[];
}
/** Sign a `.wgt` or `.tpk` Tizen archive with author and distributor signatures. */
export declare function signPackage(pkgBytes: Buffer, author: SigningIdentity, distributor: SigningIdentity): Buffer;
/** Stamp `res/shared.key` into `notifier.tpk` before signing. */
export declare function stampNotifierKey(tpkBytes: Buffer, secret: string): Buffer;
/** Stamp `samstream.json` into `samstream.wgt` (used by the web app to know tv_secret). */
export declare function stampWebAppSettings(wgtBytes: Buffer, settings: Record<string, unknown>): Buffer;
