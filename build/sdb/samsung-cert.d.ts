import http from 'node:http';
import { SamstreamError } from '../tv/constants.js';
import type { SigningIdentity } from './signing.js';
export declare const CALLBACK_PORT = 4794;
export declare class SamsungCertError extends SamstreamError {
    constructor(message: string);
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
export declare function newSignInState(): string;
export declare function signInUrl(state: string): string;
export declare function parseCallbackBody(body: string, expectedState?: string): SamsungAccount;
export declare function generateCertKeyPem(): string;
export declare function requestCertificates(account: SamsungAccount, keyPem: string, duids: string[], caDir: string): Promise<IssuedCertificates>;
/** Temporary localhost:4794 server to catch Samsung SignInGate POST callback. */
export declare function startSignInCallbackServer(expectedState: string, onSuccess: (account: SamsungAccount) => void, onError: (err: Error) => void): http.Server;
